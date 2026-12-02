/*
 * Stripe Checkout: "bezahlt" nur bei payment_status=paid, verzögerte Zahlarten, Abo-Verlängerung per invoice.paid
 * Wozu:      checkout.session.completed heißt NICHT "Geld ist da". Bei SEPA-Lastschrift, Sofortüberweisung u. ä.
 *            kommt completed mit payment_status 'unpaid'; das Geld (oder der Fehlschlag) folgt Tage später als
 *            checkout.session.async_payment_succeeded bzw. _failed. Wer bei completed freischaltet, verschenkt
 *            Ware bei jeder geplatzten Lastschrift. Bei Abos kommt die Verlängerung nicht als Checkout, sondern
 *            als invoice.paid jeden Monat.
 * Ablauf:    1. toEvent(): Stripe-Event → neutrales Event. completed UND async_payment_succeeded führen nur bei
 *               payment_status === 'paid' zu "paid"; async_payment_failed → "failed"; expired → "expired"
 *               (Bestellung freigeben, Bestand zurück). Alles andere → null (200 antworten, ignorieren).
 *            2. Freischalten per INSERT … ON CONFLICT (checkout_session_id) DO NOTHING RETURNING: completed und
 *               async_payment_succeeded derselben Session oder eine erneute Zustellung legen nichts doppelt an.
 *            3. invoice.paid: expires_at = GREATEST(expires_at, neues Periodenende). Eine verspätete oder doppelte
 *               Rechnung verkürzt nie; ein vom Cron schon abgelaufenes Abo wird wieder aktiv, ein gekündigtes nicht.
 *            4. async_payment_failed beim Abo: das Stripe-Abo kündigen, sonst läuft es ohne Zahlung weiter.
 * Herkunft:  myWebLib: packages/payment/src/stripe.ts (parseWebhook),
 *            skeletons/s4-community/backend/src/modules/core/payment/payment.service.ts (handleWebhook,
 *            activateCheckout, invoice.paid, periodEnd)
 * Braucht:   Node 22 für die Demo (Events als einfache Objekte, kein stripe-Paket). Im Projekt: stripe-node,
 *            Signaturprüfung mit Raw-Body (siehe stripe-webhook-neutrale-events), PostgreSQL.
 * Starten:   node stripe-checkout-bezahlt-und-abo.ts
 * Geprüft:   teilweise: am 2026-12-02 toEvent() mit `node stripe-checkout-bezahlt-und-abo.ts` (Node 22.23) und
 *            tsc --noEmit --strict. Die SQL-Statements nur gelesen.
 *
 * Hinweise:
 * - Das Periodenende steht seit API-Version 2025-03 an den Abo-POSITIONEN (items.data[].current_period_end),
 *   nicht mehr am Abo. Darum periodEnd() als Maximum über die Positionen.
 * - Die Subscription-ID an der Rechnung liegt je nach API-Version an invoice.subscription oder unter
 *   invoice.parent.subscription_details.subscription. invoiceSubscriptionId() liest beide.
 */
import assert from 'node:assert/strict';

export type CheckoutEvent =
    | { type: 'paid'; orderId: string; sessionId: string; amountCents: number; currency: string; subscriptionId: string | null }
    | { type: 'failed'; orderId: string; sessionId: string; subscriptionId: string | null }
    | { type: 'expired'; orderId: string; sessionId: string }
    | { type: 'renewed'; subscriptionId: string };

type StripeLike = { type: string; data: { object: Record<string, any> } };

const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : (v as { id?: string } | null)?.id ?? null);

export function invoiceSubscriptionId(inv: Record<string, any>): string | null {
    return idOf(inv.subscription) ?? idOf(inv.parent?.subscription_details?.subscription);
}

export function toEvent(e: StripeLike): CheckoutEvent | null {
    const o = e.data.object;
    if (e.type === 'invoice.paid') {
        const subscriptionId = invoiceSubscriptionId(o);
        // Die ERSTE Rechnung eines Abos (billing_reason 'subscription_create') deckt der Checkout schon ab;
        // dank GREATEST schadet sie aber auch nicht.
        return subscriptionId ? { type: 'renewed', subscriptionId } : null;
    }
    const orderId: string | undefined = o.metadata?.orderId;
    if (!orderId) return null;   // nicht von uns (andere App am selben Stripe-Konto)
    const base = { orderId, sessionId: String(o.id) };
    switch (e.type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded':
            // completed + unpaid = Lastschrift unterwegs. Nichts tun; das Geld kommt als async_payment_succeeded.
            if (o.payment_status !== 'paid') return null;
            return { type: 'paid', ...base, amountCents: o.amount_total ?? 0, currency: o.currency ?? '', subscriptionId: idOf(o.subscription) };
        case 'checkout.session.async_payment_failed':
            return { type: 'failed', ...base, subscriptionId: idOf(o.subscription) };
        case 'checkout.session.expired':
            return { type: 'expired', ...base };
        default:
            return null;
    }
}

/** Freischalten: je Checkout-Session genau eine Zeile. Leeres RETURNING = schon erledigt, keine zweite Mail. */
export const ACTIVATE_SQL = `
    INSERT INTO subscriptions (user_id, plan, status, provider_subscription_id, checkout_session_id, started_at, expires_at)
    VALUES ($1, $2, 'active', $3, $4, now(), $5)
    ON CONFLICT (checkout_session_id) DO NOTHING
    RETURNING id`;
// Dazu: CREATE UNIQUE INDEX uq_sub_checkout_session ON subscriptions (checkout_session_id);

/** Verlängern: nie verkürzen, abgelaufen → wieder aktiv, gekündigt bleibt gekündigt. */
export const RENEW_SQL = `
    UPDATE subscriptions
       SET expires_at = GREATEST(expires_at, $2),
           status = CASE WHEN status = 'expired' THEN 'active' ELSE status END
     WHERE provider_subscription_id = $1 AND plan <> 'lifetime'`;

/** Periodenende aus den Positionen (API ≥ 2025-03). stripe.subscriptions.retrieve(id) liefert das Objekt. */
export function periodEnd(sub: { items: { data: { current_period_end: number }[] } }): Date | null {
    const ends = sub.items.data.map((i) => i.current_period_end);
    return ends.length ? new Date(Math.max(...ends) * 1000) : null;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const session = (over: Record<string, any>) => ({ id: 'cs_1', metadata: { orderId: 'o1' }, amount_total: 1990, currency: 'eur', ...over });
    const ev = (type: string, object: Record<string, any>) => toEvent({ type, data: { object } });

    // Karte: completed + paid → sofort bezahlt.
    assert.equal(ev('checkout.session.completed', session({ payment_status: 'paid' }))?.type, 'paid');
    // Lastschrift: completed + unpaid → nichts. Erst async_payment_succeeded schaltet frei.
    assert.equal(ev('checkout.session.completed', session({ payment_status: 'unpaid' })), null);
    assert.deepEqual(ev('checkout.session.async_payment_succeeded', session({ payment_status: 'paid', subscription: { id: 'sub_9' } })),
        { type: 'paid', orderId: 'o1', sessionId: 'cs_1', amountCents: 1990, currency: 'eur', subscriptionId: 'sub_9' });
    // Geplatzt und abgelaufen sind eigene Events.
    assert.equal(ev('checkout.session.async_payment_failed', session({ payment_status: 'unpaid', subscription: 'sub_9' }))?.type, 'failed');
    assert.equal(ev('checkout.session.expired', session({ payment_status: 'unpaid' }))?.type, 'expired');
    // Fremde Session ohne orderId, unbekannte Typen → ignorieren.
    assert.equal(ev('checkout.session.completed', { id: 'cs_x', payment_status: 'paid' }), null);
    assert.equal(ev('charge.updated', session({})), null);
    // invoice.paid in alter und neuer API-Form.
    assert.deepEqual(ev('invoice.paid', { subscription: 'sub_9' }), { type: 'renewed', subscriptionId: 'sub_9' });
    assert.deepEqual(ev('invoice.paid', { parent: { subscription_details: { subscription: 'sub_9' } } }), { type: 'renewed', subscriptionId: 'sub_9' });
    assert.equal(ev('invoice.paid', {}), null, 'Einzelrechnung ohne Abo');
    // Periodenende = spätestes Positionsende.
    assert.equal(periodEnd({ items: { data: [{ current_period_end: 1_800_000_000 }, { current_period_end: 1_700_000_000 }] } })?.getTime(), 1_800_000_000_000);
    console.log('ok: bezahlt nur bei paid, Lastschrift über async_*, Verlängerung über invoice.paid');
}

/*
 * Idempotency-Keys aus dem Fachzustand ableiten
 *
 * Wozu:      Ein Aufruf beim Zahlungsanbieter kann gelingen, ohne dass wir es erfahren (Timeout, Absturz vor dem
 *            Commit). Dann wird er wiederholt, von Hand oder automatisch. Damit die Wiederholung kein zweites
 *            Mal Geld bewegt, bekommt jeder Aufruf einen Schlüssel, den der Anbieter sich merkt: gleicher
 *            Schlüssel = "das ist derselbe Auftrag, gib mir das alte Ergebnis". Der Schlüssel muss deshalb aus
 *            dem berechnet werden, was den Auftrag fachlich ausmacht, und bei der Wiederholung gleich herauskommen.
 * Ablauf:    1. Einmalige Aktionen: Schlüssel = Aktion + Bestell-ID (`shop-approve-<id>`, `shop-reject-<id>`,
 *               `shop-expire-<id>`). Eine Bestellung wird genau einmal angenommen.
 *            2. Wiederholbare Aktionen (Teil-Erstattung): Schlüssel enthält zusätzlich den Stand VORHER:
 *               `shop-refund-<id>-<refunded_cents>-<amount>`.
 *               - Wiederholung nach Absturz: Stand vorher unverändert -> gleicher Schlüssel -> keine zweite Erstattung.
 *               - Zweite, echte Erstattung: der Stand hat sich geändert -> neuer Schlüssel -> geht durch.
 *            3. Der Schlüssel ist ein Pflichtparameter der Gateway-Schnittstelle. Der Aufrufer (Fachlogik) bildet
 *               ihn, die Stripe-Anbindung reicht ihn nur durch.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-orders-admin.service.ts (approve, reject),
 *            shop-refund.service.ts (refund), shop-follow-up.service.ts (expireHeld),
 *            backend/src/modules/core/payment/payment-gateway.provider.ts
 * Braucht:   nichts (Node 22). Im Original stripe: `stripe.refunds.create(params, { idempotencyKey })`.
 * Starten:   node idempotency-keys-fuer-zahlungsaufrufe.ts
 * Geprüft:   ja, am 2026-11-15 mit node idempotency-keys-fuer-zahlungsaufrufe.ts und tsc --noEmit --strict
 *            (der Anbieter ist eine Attrappe, die Stripes Verhalten bei Idempotency-Keys nachbildet)
 *
 * Was NICHT in den Schlüssel gehört: Zufallswerte, Zeitstempel, Request-IDs, Versuchszähler. Alles, was bei der
 * Wiederholung anders ausfällt, macht aus der Wiederholung einen neuen Auftrag.
 * Was Stripe mit dem Schlüssel tut (Stand der Doku, die Attrappe unten bildet das nach):
 *   - gleicher Schlüssel + gleiche Parameter: das gespeicherte erste Ergebnis kommt zurück, nichts passiert erneut;
 *   - gleicher Schlüssel + andere Parameter: Fehler (idempotency_error);
 *   - Schlüssel werden nach mindestens 24 Stunden vergessen. Für spätere Wiederholungen schützt nur der eigene
 *     Zustand (Status-Prüfung unter Zeilensperre), der Schlüssel ist das Netz für die Minuten nach einem Absturz.
 */

import assert from "node:assert/strict";

// ---- Schnittstelle zur Zahlung: der Schlüssel ist Teil des Vertrags, kein Stripe-Detail ----
export interface PaymentGateway {
  capture(paymentId: string, idempotencyKey: string): Promise<void>;
  cancel(paymentId: string, idempotencyKey: string): Promise<void>;
  refund(paymentId: string, amountCents: number, idempotencyKey: string): Promise<{ refundId: string }>;
}
// Stripe-Fassung (sinngemäß):
//   capture: stripe.paymentIntents.capture(id, {}, { idempotencyKey })
//   cancel:  stripe.paymentIntents.cancel(id, {}, { idempotencyKey })
//   refund:  stripe.refunds.create({ payment_intent: id, amount }, { idempotencyKey })

// ---- Schlüssel an EINER Stelle bilden, damit Format und Präfix nicht auseinanderlaufen ----
// Präfix pro Anwendung/Modul: Schlüssel gelten kontoweit, zwei Module dürfen sich nicht in die Quere kommen.
export const keys = {
  approve: (orderId: string) => `shop-approve-${orderId}`,
  // reject (Mensch lehnt ab) und expire (Frist läuft ab) rufen beide cancel() auf, mit verschiedenen
  // Schlüsseln. Das ist unschädlich: cancel ist beim Anbieter ohnehin nur einmal möglich. Der Schlüssel
  // sagt hier vor allem im Log des Anbieters, WARUM storniert wurde.
  reject: (orderId: string) => `shop-reject-${orderId}`,
  expire: (orderId: string) => `shop-expire-${orderId}`,
  // Stand vorher + Betrag. Nur der Betrag reicht nicht: zweimal 5 € erstatten ist ein legitimer Fall.
  // Nur der Stand reicht auch nicht sauber: zwei verschiedene Beträge vom selben Stand aus wären beim
  // Anbieter "gleicher Schlüssel, andere Parameter" und damit ein Fehler statt einer klaren Antwort.
  refund: (orderId: string, refundedCentsBefore: number, amountCents: number) =>
    `shop-refund-${orderId}-${refundedCentsBefore}-${amountCents}`,
};

type Order = { id: string; paymentId: string; totalCents: number; refundedCents: number };

/**
 * Teil-Erstattung. Reihenfolge: Stand lesen -> Schlüssel aus dem Stand -> Anbieter -> Stand speichern.
 * `save` steht für das UPDATE am Ende der Transaktion; im echten Code liegt alles unter `SELECT … FOR UPDATE`,
 * damit zwei gleichzeitige Erstattungen nicht denselben Stand lesen.
 */
export async function refundOrder(gateway: PaymentGateway, order: Order, amountCents: number, save: (o: Order) => Promise<void>) {
  if (amountCents <= 0 || amountCents > order.totalCents - order.refundedCents) throw new Error("Betrag nicht offen");
  const key = keys.refund(order.id, order.refundedCents, amountCents);
  const { refundId } = await gateway.refund(order.paymentId, amountCents, key);
  // Stürzt der Prozess HIER ab, ist erstattet, aber nicht gespeichert. Der nächste Versuch liest denselben
  // Stand, bildet denselben Schlüssel und bekommt dieselbe refundId zurück, ohne zweite Erstattung.
  await save({ ...order, refundedCents: order.refundedCents + amountCents });
  return refundId;
}

// ---------------------------------------------------------------- Demo
// Attrappe mit dem Verhalten des Anbieters: merkt sich pro Schlüssel Parameter und Ergebnis.
class FakeProvider implements PaymentGateway {
  refundedTotal = 0;
  captures = 0;
  private readonly seen = new Map<string, { params: string; result: unknown }>();

  private once<T>(key: string, params: unknown, run: () => T): T {
    const fingerprint = JSON.stringify(params);
    const hit = this.seen.get(key);
    if (hit) {
      if (hit.params !== fingerprint) throw new Error("idempotency_error: Schlüssel mit anderen Parametern benutzt");
      return hit.result as T; // nichts wird erneut ausgeführt
    }
    const result = run();
    this.seen.set(key, { params: fingerprint, result });
    return result;
  }
  async capture(paymentId: string, key: string) { this.once(key, { paymentId }, () => { this.captures++; }); }
  async cancel(paymentId: string, key: string) { this.once(key, { paymentId }, () => undefined); }
  async refund(paymentId: string, amountCents: number, key: string) {
    return this.once(key, { paymentId, amountCents }, () => {
      this.refundedTotal += amountCents;
      return { refundId: `re_${this.refundedTotal}` };
    });
  }
}

async function demo(): Promise<void> {
  const provider = new FakeProvider();
  let stored: Order = { id: "o1", paymentId: "pi_1", totalCents: 5000, refundedCents: 0 };
  const save = async (o: Order) => { stored = o; };
  const crash = async () => { throw new Error("Prozess stirbt vor dem Commit"); };

  // 1. Erstattung über 500 gelingt beim Anbieter, aber unser Speichern scheitert.
  await assert.rejects(refundOrder(provider, stored, 500, crash));
  assert.equal(provider.refundedTotal, 500);
  assert.equal(stored.refundedCents, 0, "bei uns ist nichts verbucht");

  // 2. Wiederholung: gleicher Stand -> gleicher Schlüssel -> gleiche Refund-ID, kein zweites Geld.
  const first = await refundOrder(provider, stored, 500, save);
  assert.equal(provider.refundedTotal, 500);
  assert.equal(first, "re_500");
  assert.equal(stored.refundedCents, 500);

  // 3. Zweite, echte Erstattung über denselben Betrag: der Stand ist jetzt 500 -> neuer Schlüssel -> geht durch.
  const second = await refundOrder(provider, stored, 500, save);
  assert.equal(provider.refundedTotal, 1000);
  assert.notEqual(second, first);

  // Gegenprobe A: Schlüssel OHNE Stand vorher blockiert die zweite legitime Erstattung (still, ohne Fehler!).
  const a = new FakeProvider();
  const badKey = (orderId: string, amount: number) => `shop-refund-${orderId}-${amount}`;
  await a.refund("pi_1", 500, badKey("o1", 500));
  await a.refund("pi_1", 500, badKey("o1", 500)); // der Kunde bekommt die zweiten 5 € nie
  assert.equal(a.refundedTotal, 500);

  // Gegenprobe B: Schlüssel mit Zufall oder Zeit schützt gar nicht.
  const b = new FakeProvider();
  await b.refund("pi_1", 500, `shop-refund-o1-${Math.random()}`);
  await b.refund("pi_1", 500, `shop-refund-o1-${Math.random()}`); // "Wiederholung" erstattet doppelt
  assert.equal(b.refundedTotal, 1000);

  // Einmalige Aktion: doppelt geklickt, einmal abgebucht.
  await provider.capture("pi_1", keys.approve("o1"));
  await provider.capture("pi_1", keys.approve("o1"));
  assert.equal(provider.captures, 1);
  assert.equal(keys.refund("o1", 500, 250), "shop-refund-o1-500-250");
  assert.notEqual(keys.reject("o1"), keys.expire("o1"));
  console.log("ok: Wiederholung erstattet nicht doppelt, zweite Teil-Erstattung geht durch, Gegenproben zeigen die Fehler");
}

if (process.argv[1]?.endsWith("idempotency-keys-fuer-zahlungsaufrufe.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

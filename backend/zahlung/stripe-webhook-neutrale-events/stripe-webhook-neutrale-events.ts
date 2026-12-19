/*
 * Stripe-Webhook mit Raw-Body in neutrale Zahlungs-Events übersetzen
 *
 * Wozu:      Der Webhook ist die einzige Stelle, die Stripes Eventformat kennen soll. Er prüft die Signatur und
 *            übersetzt das Event in eine kleine, eigene Union (`authorized`, `canceled`, `checkout_expired`,
 *            `refunded`, `dispute_opened`, `dispute_closed`). Fachmodule (Shop, Abo, …) melden sich für ihre
 *            Art (`metadata.kind`) an und sehen nie ein Stripe-Objekt. Anbieterwechsel oder Testattrappe
 *            betreffen dann nur diese eine Datei.
 * Ablauf:    1. Body ROH (als Bytes) lesen und die Signatur darüber prüfen. Falsch -> 400. Body über 1 MB -> 413 (vor der Prüfung), andere Methode als POST -> 405. Passt `livemode`
 *               des Events nicht zum Schlüssel (Testevent an Live-Shop oder umgekehrt) -> ebenfalls 400.
 *            2. `toPaymentEvent(lookups, event)`: reine Übersetzung. Was fehlt (Metadaten an Charges und
 *               Disputes), über ein schmales `StripeLookups`-Interface nachschlagen. Unbekannter Typ -> null.
 *            3. Empfänger über `metadata.kind` suchen und aufrufen.
 *            4. Antwort: 200 bei Erfolg UND bei "geht uns nichts an". Wirft der Empfänger -> 500, Stripe stellt
 *               später erneut zu (deshalb müssen Empfänger Duplikate vertragen).
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/payment/payment-events.ts, payment-webhook.controller.ts,
 *            backend/src/main.ts (rawBody: true), payment-events.spec.ts;
 *            YourBrand: backend/src/modules/core/payment/payment-events.ts, payment.controller.ts, payment.service.ts
 * Braucht:   nichts für die Demo (Node 22, node:http, node:crypto). Im Original: stripe, NestJS, @nestjs/throttler.
 * Starten:   node stripe-webhook-neutrale-events.ts
 * Geprüft:   ja, am 2026-11-22 mit node stripe-webhook-neutrale-events.ts und tsc --noEmit --strict
 *            (Signaturprüfung hier von Hand nach Stripes dokumentiertem Schema; `stripe.webhooks.constructEvent`
 *            und die NestJS-Stellen aus den Kommentaren sind nicht ausgeführt)
 *
 * In NestJS:
 *   const app = await NestFactory.create(AppModule, { rawBody: true });   // sonst gibt es req.rawBody nicht
 *   @Post('webhook') @HttpCode(200) @SkipThrottle()
 *   async handleWebhook(@Headers('stripe-signature') sig: string, @Req() req: RawBodyRequest<Request>) {
 *     let event;
 *     try { event = stripe.webhooks.constructEvent(req.rawBody, sig, process.env.STRIPE_WEBHOOK_SECRET); }
 *     catch (err) { throw new BadRequestException(`Webhook-Fehler: ${err.message}`); }
 *     if (event.livemode !== isLiveKey(process.env.STRIPE_SECRET_KEY)) throw new BadRequestException('livemode');
 *     …
 *   }
 *   - Ohne Raw-Body scheitert die Prüfung IMMER: der JSON-Parser hat den Body schon geparst, und neu
 *     serialisiert ist er nicht mehr bytegleich (Leerzeichen, Reihenfolge, Zahlenformat).
 *   - @HttpCode(200): POST liefert in NestJS sonst 201. @SkipThrottle(): Stripe schickt Events in Schüben
 *     von wenigen IPs; ein 429 gilt als Fehlschlag und wird neu zugestellt.
 *   - Im Stripe-Dashboard genau die Eventtypen abonnieren, die der switch unten kennt.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import assert from "node:assert/strict";

// ---------------------------------------------------------------- neutrale Events
type Base = { paymentIntentId: string | null; metadata: Record<string, string> };
export type PaymentEvent =
  // Betrag reserviert (manual capture), mit dem, was Risiko-Regeln und Rechnung brauchen
  // currency: der Empfänger vergleicht Betrag UND Währung mit der Bestellung (4200 JPY sind keine 42 €).
  | (Base & { type: "authorized"; amountCents: number; currency: string; risk: { level: string | null }; billing: { name: string | null; email: string | null } })
  // Reservierung aufgehoben (von uns oder von Stripe nach Ablauf)
  | (Base & { type: "canceled" })
  // Kasse nie abgeschlossen
  | (Base & { type: "checkout_expired" })
  // ALLE Erstattungen der Zahlung, auch selbst ausgelöste (der Empfänger erkennt sie an der ID)
  | (Base & { type: "refunded"; refunds: { id: string; amountCents: number }[] })
  | (Base & { type: "dispute_opened"; disputeId: string; amountCents: number; reason: string })
  | (Base & { type: "dispute_closed"; disputeId: string; status: string });

// Stripe-Objekte sind hier bewusst lose typisiert: die Übersetzung liest nur einzelne Felder und sichert
// jedes mit `?.`/`??` ab. Die Typen des Stripe-SDK bleiben draußen, damit Tests kein SDK brauchen.
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Nur das, was die Übersetzung von Stripe braucht. `stripe` selbst erfüllt das Interface. */
export interface StripeLookups {
  charges: { retrieve(id: string): Promise<Obj> };
  paymentIntents: { retrieve(id: string): Promise<Obj> };
  refunds: { list(params: { payment_intent: string; limit: number }): Promise<{ data: Obj[] }> };
}

/**
 * Stripe-Event -> { kind, event } für das Modul aus metadata.kind.
 * null = kein Modul-Event (unbekannter Typ oder keine `kind`-Metadaten, z. B. Zahlungen eines anderen Systems).
 */
export async function toPaymentEvent(
  stripe: StripeLookups,
  event: { type: string; data: { object: Obj } },
): Promise<{ kind: string; event: PaymentEvent } | null> {
  const obj = event.data.object;
  // `payment_intent` ist je nach Event und `expand` eine ID oder das ganze Objekt.
  const piId = (v: unknown): string | null => (typeof v === "string" ? v : (v as { id?: string } | null)?.id ?? null);
  const metadataOfIntent = async (id: string | null): Promise<Record<string, string>> =>
    id ? ((await stripe.paymentIntents.retrieve(id)).metadata ?? {}) : {};
  let metadata: Record<string, string>;
  let out: PaymentEvent;

  switch (event.type) {
    // "Geld ist reserviert" bei capture_method manual. NICHT payment_intent.succeeded: das kommt erst beim Abbuchen.
    case "payment_intent.amount_capturable_updated": {
      metadata = obj.metadata ?? {};
      if (!metadata.kind) return null; // früh raus, bevor ein Lookup Zeit kostet
      const chargeId = piId(obj.latest_charge);
      const charge = chargeId ? await stripe.charges.retrieve(chargeId) : null;
      out = {
        type: "authorized", paymentIntentId: obj.id, metadata,
        amountCents: obj.amount_capturable ?? obj.amount,
        currency: String(obj.currency ?? "").toLowerCase(),
        risk: { level: charge?.outcome?.risk_level ?? null },
        billing: { name: charge?.billing_details?.name ?? null, email: charge?.billing_details?.email ?? null },
      };
      break;
    }
    case "payment_intent.canceled":
      metadata = obj.metadata ?? {};
      out = { type: "canceled", paymentIntentId: obj.id, metadata };
      break;
    case "checkout.session.expired":
      // Hier zählen die Metadaten der SESSION (beim Anlegen an beiden Stellen setzen).
      metadata = obj.metadata ?? {};
      out = { type: "checkout_expired", paymentIntentId: piId(obj.payment_intent), metadata };
      break;
    // Charges und Disputes tragen die Metadaten des PaymentIntent nicht verlässlich: nachschlagen.
    case "charge.refunded": {
      const pi = piId(obj.payment_intent);
      metadata = await metadataOfIntent(pi);
      if (!metadata.kind || !pi) return null;
      const refunds = await stripe.refunds.list({ payment_intent: pi, limit: 100 });
      out = {
        type: "refunded", paymentIntentId: pi, metadata,
        // Fehlgeschlagene und abgebrochene Erstattungen sind kein geflossenes Geld.
        refunds: refunds.data.filter((r) => r.status === "succeeded" || r.status === "pending").map((r) => ({ id: r.id, amountCents: r.amount })),
      };
      break;
    }
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const pi = piId(obj.payment_intent);
      metadata = await metadataOfIntent(pi);
      out = event.type === "charge.dispute.created"
        ? { type: "dispute_opened", paymentIntentId: pi, metadata, disputeId: obj.id, amountCents: obj.amount, reason: obj.reason ?? "unknown" }
        : { type: "dispute_closed", paymentIntentId: pi, metadata, disputeId: obj.id, status: obj.status ?? "unknown" };
      break;
    }
    default:
      return null;
  }
  return metadata.kind ? { kind: metadata.kind, event: out } : null;
}

// ---------------------------------------------------------------- Verteiler
export type PaymentEventHandler = (event: PaymentEvent) => Promise<void>;

export class PaymentEventBus {
  private readonly handlers = new Map<string, PaymentEventHandler>();
  /** Ein Modul meldet sich für seine Art an (z. B. beim Start: bus.handle('shop', e => …)). */
  handle(kind: string, handler: PaymentEventHandler): void {
    if (this.handlers.has(kind)) throw new Error(`${kind} ist schon angemeldet`);
    this.handlers.set(kind, handler);
  }
  /** false = niemand zuständig. Fehler des Empfängers werden NICHT gefangen: sie sollen zum 500 werden. */
  async dispatch(kind: string, event: PaymentEvent): Promise<boolean> {
    const handler = this.handlers.get(kind);
    if (!handler) return false;
    await handler(event);
    return true;
  }
}

// ---------------------------------------------------------------- Signatur
// Stripes Schema (das tut `stripe.webhooks.constructEvent`; im echten Code das SDK benutzen):
//   Header  Stripe-Signature: t=<unix-sekunden>,v1=<hex>[,v1=<hex> …]
//   v1 = HMAC-SHA256(secret, "<t>.<roher body>")
export function verifySignature(rawBody: Buffer, header: string | undefined, secret: string, toleranceSec = 300, nowSec = Date.now() / 1000): boolean {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("=") as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const candidates = parts.filter(([k]) => k === "v1").map(([, v]) => v); // mehrere während einer Secret-Rotation
  if (!t || !candidates.length) return false;
  // Zeitfenster: ein mitgeschnittener, gültig signierter Request lässt sich sonst beliebig später wieder einspielen.
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  return candidates.some((c) => {
    const given = Buffer.from(c, "hex");
    // timingSafeEqual: ein normaler Vergleich verrät über die Laufzeit, wie viele Zeichen schon stimmen.
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export function sign(rawBody: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

// ---------------------------------------------------------------- Webhook-Route
/** Aus dem API-Schlüssel ableiten, nicht aus einer eigenen Variable: dann können sie nicht auseinanderlaufen. */
export const isLiveKey = (apiKey: string) => apiKey.startsWith("sk_live_") || apiKey.startsWith("rk_live_");

/** Stripe-Events sind wenige KB groß; 1 MB ist großzügig und begrenzt den Speicher vor der Signaturprüfung. */
export const MAX_BODY_BYTES = 1024 * 1024;

export function webhookServer(secret: string, lookups: StripeLookups, bus: PaymentEventBus, livemode: boolean) {
  return createServer(async (req, res) => {
    const reply = (status: number, body: object) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method !== "POST") return reply(405, { message: "Nur POST" });
    // Roh einsammeln, nichts parsen, bevor die Signatur stimmt. Die Signatur lässt sich erst über den
    // ganzen Body prüfen, also VORHER begrenzen: sonst kann jeder Unbekannte beliebig viel Speicher belegen.
    const declared = Number(req.headers["content-length"] ?? 0);
    const tooBig = () => {
      res.once("finish", () => req.destroy()); // Rest des Bodys nicht weiter lesen
      return res.writeHead(413, { "content-type": "application/json", connection: "close" }).end(JSON.stringify({ message: "Webhook-Fehler: Body zu groß" }));
    };
    if (declared > MAX_BODY_BYTES) return tooBig();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) return tooBig(); // auch bei chunked-Body ohne Content-Length
      chunks.push(chunk as Buffer);
    }
    const rawBody = Buffer.concat(chunks);
    if (!verifySignature(rawBody, req.headers["stripe-signature"] as string | undefined, secret)) {
      return reply(400, { message: "Webhook-Fehler: Signatur ungültig" });
    }
    try {
      const event = JSON.parse(rawBody.toString("utf8"));
      // Testzahlungen (Karte 4242…) dürfen im Live-Shop keine Bestellung freischalten. Passiert, wenn das
      // Webhook-Secret des Testmodus in Produktion steht. 400 statt 200, damit es im Dashboard auffällt.
      if (event.livemode !== livemode) return reply(400, { message: "Webhook-Fehler: livemode passt nicht zum Schlüssel" });
      const forModule = await toPaymentEvent(lookups, event);
      // "Kennen wir nicht" ist ein Erfolg. Ein Fehlercode würde Stripe zum Wiederholen bringen und den
      // Endpunkt nach Tagen voller Fehlschläge abschalten.
      if (!forModule) return reply(200, { received: true, ignored: event.type });
      const handled = await bus.dispatch(forModule.kind, forModule.event);
      return reply(200, { received: true, ...(handled ? {} : { ignored: forModule.kind }) });
    } catch (err) {
      // Empfänger (oder ein Lookup) ist gescheitert: 500 = "bitte später noch einmal zustellen".
      console.error("Webhook:", (err as Error).message);
      return reply(500, { message: "Internal server error" });
    }
  });
}

// ---------------------------------------------------------------- Demo
async function demo(): Promise<void> {
  // Attrappe statt Stripe: genau die drei Lookups.
  const lookups: StripeLookups = {
    charges: { retrieve: async () => ({ outcome: { risk_level: "normal" }, billing_details: { name: "Erika Muster", email: "erika@example.com" } }) },
    paymentIntents: { retrieve: async (id) => ({ id, metadata: id === "pi_shop" ? { kind: "shop", orderId: "o1" } : {} }) },
    refunds: { list: async () => ({ data: [{ id: "re_1", amount: 500, status: "succeeded" }, { id: "re_2", amount: 100, status: "failed" }] }) },
  };
  const ev = (type: string, object: Obj, livemode = false) => ({ type, livemode, data: { object } });

  // --- reine Übersetzung
  const auth = await toPaymentEvent(lookups, ev("payment_intent.amount_capturable_updated",
    { id: "pi_shop", amount: 4200, amount_capturable: 4200, currency: "EUR", latest_charge: "ch_1", metadata: { kind: "shop", orderId: "o1" } }));
  assert.equal(auth?.kind, "shop");
  assert.deepEqual(auth?.event, {
    type: "authorized", paymentIntentId: "pi_shop", metadata: { kind: "shop", orderId: "o1" }, amountCents: 4200, currency: "eur",
    risk: { level: "normal" }, billing: { name: "Erika Muster", email: "erika@example.com" },
  });
  // Charge ohne eigene Metadaten, payment_intent einmal als ID und einmal als Objekt.
  for (const payment_intent of ["pi_shop", { id: "pi_shop" }]) {
    const refunded = await toPaymentEvent(lookups, ev("charge.refunded", { id: "ch_1", payment_intent, metadata: {} }));
    assert.deepEqual(refunded?.event, { type: "refunded", paymentIntentId: "pi_shop", metadata: { kind: "shop", orderId: "o1" }, refunds: [{ id: "re_1", amountCents: 500 }] });
  }
  const dispute = await toPaymentEvent(lookups, ev("charge.dispute.created", { id: "dp_1", payment_intent: "pi_shop", amount: 4200 }));
  assert.deepEqual(dispute?.event, { type: "dispute_opened", paymentIntentId: "pi_shop", metadata: { kind: "shop", orderId: "o1" }, disputeId: "dp_1", amountCents: 4200, reason: "unknown" });
  assert.equal(await toPaymentEvent(lookups, ev("invoice.paid", {})), null, "unbekannter Typ");
  assert.equal(await toPaymentEvent(lookups, ev("charge.refunded", { payment_intent: "pi_other" })), null, "Zahlung ohne kind");
  assert.equal(await toPaymentEvent(lookups, ev("payment_intent.canceled", { id: "pi_x", metadata: {} })), null);

  // --- Signatur
  const secret = "whsec_test_placeholder";
  const body = JSON.stringify(ev("payment_intent.canceled", { id: "pi_shop", metadata: { kind: "shop", orderId: "o1" } }));
  const header = sign(body, secret);
  assert(verifySignature(Buffer.from(body), header, secret));
  // Geparst und neu serialisiert (hier: eingerückt) ist nicht mehr derselbe Body.
  assert(!verifySignature(Buffer.from(JSON.stringify(JSON.parse(body), null, 2)), header, secret), "darum Raw-Body");
  assert(!verifySignature(Buffer.from(body), header, "whsec_wrong"));
  assert(!verifySignature(Buffer.from(body), sign(body, secret, 1_000_000), secret), "zu alt");
  assert(!verifySignature(Buffer.from(body), undefined, secret));

  // --- ganze Route
  const bus = new PaymentEventBus();
  const received: PaymentEvent[] = [];
  let failOnce = true;
  bus.handle("shop", async (e) => {
    if (failOnce) { failOnce = false; throw new Error("DB gerade nicht erreichbar"); }
    received.push(e);
  });
  assert.equal(isLiveKey("sk_test_123"), false);
  const server = webhookServer(secret, lookups, bus, isLiveKey("sk_test_placeholder"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const post = async (raw: string, sig = sign(raw, secret)) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/payment/webhook`, { method: "POST", body: raw, headers: { "stripe-signature": sig } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  // Zu großer Body: 413, bevor irgendetwas geprüft wird (mit Content-Length und als chunked-Strom).
  const big = await fetch(`http://127.0.0.1:${addr.port}/payment/webhook`, { method: "POST", body: "x".repeat(MAX_BODY_BYTES + 1) });
  assert.equal(big.status, 413);
  const streamed = await fetch(`http://127.0.0.1:${addr.port}/payment/webhook`, {
    method: "POST", duplex: "half", headers: { "stripe-signature": "t=1,v1=00" },
    body: new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(100_000)); c.close(); } }),
  } as RequestInit).catch(() => null);
  assert.ok(streamed === null || streamed.status === 413, "chunked: 413 oder Verbindung beendet");
  assert.equal((await fetch(`http://127.0.0.1:${addr.port}/payment/webhook`)).status, 405, "GET abgelehnt");
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal((await post(body, "t=1,v1=00")).status, 400);
    const live = JSON.stringify(ev("payment_intent.canceled", { id: "pi_shop", metadata: { kind: "shop", orderId: "o1" } }, true));
    assert.equal((await post(live)).status, 400, "Live-Event an Test-Schlüssel");
    assert.equal((await post(body)).status, 500, "Empfänger wirft -> Stripe stellt erneut zu");
    assert.deepEqual(await post(body), { status: 200, body: { received: true } }); // die erneute Zustellung
    assert.deepEqual(received.map((e) => e.type), ["canceled"]);
    assert.deepEqual(await post(JSON.stringify(ev("invoice.paid", {}))), { status: 200, body: { received: true, ignored: "invoice.paid" } });
    const other = JSON.stringify(ev("payment_intent.canceled", { id: "pi_9", metadata: { kind: "subscription" } }));
    assert.deepEqual(await post(other), { status: 200, body: { received: true, ignored: "subscription" } });
  } finally {
    console.error = quiet;
    server.close();
    server.closeAllConnections();
  }
  console.log("ok: Übersetzung, Signatur nur über den rohen Body, 400/500/200 und Verteilung nach metadata.kind");
}

if (process.argv[1]?.endsWith("stripe-webhook-neutrale-events.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

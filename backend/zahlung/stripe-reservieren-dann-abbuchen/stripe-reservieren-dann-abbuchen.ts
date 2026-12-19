/*
 * Zahlung erst reservieren (manual capture), bei Annahme abbuchen
 *
 * Wozu:      Eine Bestellung ist zunächst nur ein Angebot des Kunden. Der Verkäufer will prüfen dürfen (Risiko,
 *            Bestand, Einzelstück schon weg), bevor Geld fließt, und beim Ablehnen nichts erstatten müssen.
 *            Deshalb wird der Betrag auf der Karte nur reserviert. Abgebucht wird erst bei der Annahme; Ablehnen
 *            oder Fristablauf gibt die Reservierung frei, ohne dass je Geld geflossen ist (keine Gebühren, keine
 *            Erstattung auf dem Kontoauszug).
 * Ablauf:    1. Checkout: Warenkorb gegen die Preise aus der DB prüfen (reine Funktion), Bestellung als `pending`
 *               speichern, DANN die Checkout-Session mit `capture_method: 'manual'` und
 *               `metadata { kind, orderId }` öffnen. Scheitert das: Bestellung `cancelled`, Fehler ins Protokoll, 503.
 *            2. Webhook "reserviert" (`payment_intent.amount_capturable_updated`): über `metadata.orderId` zuordnen,
 *               reservierten Betrag und Währung mit der Bestellung vergleichen. Unauffällig -> `authorized`,
 *               auffällig -> `held`.
 *            3. Annahme (System bei `authorized`, Mensch bei `held`): Bestand sperren und abziehen (alles oder
 *               nichts), DANN `capture`, dann Status `approved`. Bestand fehlt -> `held` (out_of_stock), kein capture.
 *               Scheitert das capture, wird der Bestand zurückgebucht.
 *            4. Ablehnen oder Frist abgelaufen: `cancel`, dann Status `rejected` bzw. `expired`.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/payment/payment-gateway.provider.ts,
 *            backend/src/modules/core/shop/shop-checkout.service.ts, shop-intake.service.ts,
 *            shop-orders-admin.service.ts (decide), backend/migrations/007_shop.sql (Ablauf im Kopf);
 *            YourBrand: backend/src/modules/core/payment/payment-gateway.provider.ts (gleicher Aufbau)
 * Braucht:   nichts für die Demo (Node 22; Zahlungsanbieter und Bestell-Tabelle als Attrappen im Speicher).
 *            Im Original: stripe, PostgreSQL, NestJS.
 * Starten:   node stripe-reservieren-dann-abbuchen.ts
 * Geprüft:   ja, am 2026-11-22 mit node stripe-reservieren-dann-abbuchen.ts und tsc --noEmit --strict
 *            (kein echter Stripe-Aufruf; die Stripe-Parameter unten stehen nur im Kommentar)
 *
 *   pending ──reserviert──> authorized ──capture──> approved
 *      │                        │ auffällig
 *      │                        v
 *      │                      held ──capture──> approved
 *      │                        └───cancel───> rejected | expired
 *      └─ Session scheitert / Kasse abgebrochen ─> cancelled
 *
 * Die Stripe-Seite (sinngemäß):
 *   stripe.checkout.sessions.create({
 *     mode: 'payment',
 *     line_items: lines.map(l => ({ quantity: l.quantity,
 *       price_data: { currency: 'eur', unit_amount: l.unitAmountCents, product_data: { name: l.name } } })),
 *     payment_intent_data: { capture_method: 'manual', metadata },   // <- nur reservieren
 *     metadata,                                                     // <- dieselben Metadaten noch einmal
 *     return_url,
 *   })
 *   Metadaten an BEIDEN Stellen: Session-Events (`checkout.session.expired`) tragen nur die der Session,
 *   PaymentIntent-Events (`amount_capturable_updated`, `canceled`) nur die aus `payment_intent_data`.
 *   Stripe kopiert sie nicht von selbst. Fehlen sie an einer Stelle, lässt sich das Event keiner Bestellung zuordnen.
 *   Abbuchen: stripe.paymentIntents.capture(id, {}, { idempotencyKey })
 *   Freigeben: stripe.paymentIntents.cancel(id, {}, { idempotencyKey })
 *
 * Fallstricke:
 *   - Eine Karten-Reservierung hält nur einige Tage (bei Stripe in der Regel 7). Danach verfällt sie von selbst
 *     und Stripe schickt `payment_intent.canceled`. Deshalb die Entscheidungsfrist (`decide_by`) deutlich kürzer.
 *   - Nicht jede Zahlungsart kann reservieren. Im Checkout nur solche anbieten, die es können (Karten).
 *   - Der Client schickt nur Produkt-IDs und Mengen. Preise, Titel und Versand kommen aus der DB.
 *   - Die Bestandsprüfung im Checkout ist nur ein Vorab-Blick: zwischen Checkout und Annahme kauft ein anderer
 *     Kunde das Einzelstück. Verbindlich ist erst takeStock() vor dem capture (SQL siehe
 *     db/sperren-nebenlaeufigkeit/bestand-abziehen-mit-cte-und-sperre, hier mit "zu wenig -> nichts abziehen").
 */

import assert from "node:assert/strict";

// ---------------------------------------------------------------- Warenkorb (reine Funktion)
export type Product = { id: string; title: string; priceCents: number; available: number | null }; // null = unbegrenzt
export type CartItem = { productId: string; quantity: number };
export type Line = { name: string; unitAmountCents: number; quantity: number };

export class CartError extends Error {}

/** Prüft den Warenkorb gegen die Produkte AUS DER DB. Ohne DB und Stripe testbar. */
export function validateCart(items: CartItem[], products: Product[]): Line[] {
  if (!items.length) throw new CartError("Warenkorb ist leer");
  const byId = new Map(products.map((p) => [p.id, p]));
  const seen = new Set<string>();
  return items.map((item) => {
    const product = byId.get(item.productId);
    if (!product) throw new CartError("Artikel gibt es nicht mehr");
    // Dasselbe Produkt in zwei Zeilen würde die Bestandsprüfung je Zeile unterlaufen.
    if (seen.has(item.productId)) throw new CartError("Artikel doppelt im Warenkorb");
    seen.add(item.productId);
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new CartError("Ungültige Menge");
    if (product.available !== null && item.quantity > product.available) throw new CartError(`„${product.title}“ ist nicht mehr genug da`);
    return { name: product.title, unitAmountCents: product.priceCents, quantity: item.quantity };
  });
}

// ---------------------------------------------------------------- Nahtstellen
export type Metadata = { kind: string; orderId: string };
export interface PaymentGateway {
  createReservedCheckout(input: { lines: Line[]; metadata: Metadata; returnUrl: string }): Promise<{ sessionId: string; clientSecret: string }>;
  capture(paymentId: string, idempotencyKey: string): Promise<void>;
  cancel(paymentId: string, idempotencyKey: string): Promise<void>;
}

export type Status = "pending" | "authorized" | "held" | "approved" | "rejected" | "expired" | "cancelled";
export type Order = {
  id: string; status: Status; totalCents: number; currency: string; items: CartItem[]; paymentId: string | null; holdReasons: string[];
};

/** Steht für die Tabelle. `transition` ist das bewachte UPDATE: `… SET status = $to WHERE id = $1 AND status = $from`. */
export interface Orders {
  insert(totalCents: number, currency: string, items: CartItem[]): Promise<Order>;
  get(id: string): Promise<Order | undefined>;
  /** true, wenn genau eine Zeile geändert wurde. false = jemand anderes war schneller. */
  transition(id: string, from: Status, to: Status, patch?: Partial<Order>): Promise<boolean>;
  logEvent(orderId: string, type: string, data?: object): Promise<void>;
  /** In EINER Transaktion: Bestandszeilen der Positionen `FOR UPDATE` sperren; reicht es überall, abziehen und
   *  `stock_taken = true` an der Bestellung setzen, sonst nichts ändern. false = zu wenig da. Idempotent pro
   *  Bestellung (ist stock_taken schon true: true ohne zweites Abziehen). */
  takeStock(orderId: string): Promise<boolean>;
  /** Gegenstück, falls das capture danach scheitert: zurückbuchen und stock_taken = false. */
  releaseStock(orderId: string): Promise<void>;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
export class OutOfStock extends HttpError {
  constructor() { super(409, "Nicht mehr genug Bestand"); }
}

// ---------------------------------------------------------------- 1. Checkout
export async function checkout(deps: { orders: Orders; gateway: PaymentGateway }, items: CartItem[], products: Product[]) {
  const lines = validateCart(items, products);
  const totalCents = lines.reduce((sum, l) => sum + l.unitAmountCents * l.quantity, 0);

  // Erst speichern, dann Stripe. Umgekehrt gäbe es bei einem Absturz dazwischen eine bezahlbare Session ohne
  // Bestellung: der Kunde zahlt, der Webhook findet nichts. So herum bleibt schlimmstenfalls eine
  // `pending`-Bestellung ohne Session liegen, die niemand bezahlen kann.
  const order = await deps.orders.insert(totalCents, "eur", items);
  await deps.orders.logEvent(order.id, "created", { total_cents: totalCents });

  let session;
  try {
    session = await deps.gateway.createReservedCheckout({
      lines,
      metadata: { kind: "shop", orderId: order.id }, // kind = welches Modul die Webhook-Events bekommt
      returnUrl: `https://example.com/orders/${order.id}`,
    });
  } catch (err) {
    // Nicht löschen: die Bestellung bleibt als `cancelled` mit Grund im Protokoll nachvollziehbar.
    await deps.orders.transition(order.id, "pending", "cancelled");
    await deps.orders.logEvent(order.id, "stripe_error", { message: (err as Error).message });
    // 503 statt 500: "gerade nicht möglich, später nochmal", und kein Stripe-Text an den Kunden.
    throw new HttpError(503, "Bezahlung gerade nicht möglich");
  }
  return { orderId: order.id, clientSecret: session.clientSecret };
}

// ---------------------------------------------------------------- 2. Webhook: Betrag ist reserviert
export async function onAuthorized(
  deps: { orders: Orders; gateway: PaymentGateway },
  event: { paymentId: string; amountCents: number; currency: string; metadata: Partial<Metadata> },
  riskReasons: string[] = [], // Ergebnis der eigenen Risiko-Regeln (hier von außen hereingereicht)
): Promise<void> {
  const order = event.metadata.orderId ? await deps.orders.get(event.metadata.orderId) : undefined;
  if (!order) return; // unbekannt: warnen, nicht werfen (sonst stellt Stripe tagelang neu zu)

  const reasons = [...riskReasons];
  // Reserviert ist nicht dasselbe wie bestellt (Session manipuliert, Preisänderung, Fehler im eigenen Code).
  // Nie automatisch annehmen, wenn der Betrag nicht stimmt: ein Mensch schaut hin.
  if (event.amountCents !== order.totalCents || event.currency.toLowerCase() !== order.currency) reasons.push("amount_mismatch");

  const to: Status = reasons.length ? "held" : "authorized";
  // Bewachter Übergang nur aus `pending`: die zweite Zustellung desselben Events ändert nichts.
  const moved = await deps.orders.transition(order.id, "pending", to, { paymentId: event.paymentId, holdReasons: reasons });
  if (!moved) return;
  await deps.orders.logEvent(order.id, to, { reasons });

  if (to === "authorized") {
    try {
      await decide(deps, order.id, "approved", "authorized"); // unauffällig: das System nimmt an
    } catch (err) {
      // Bestand fehlt oder Abbuchen gescheitert: nicht im Webhook explodieren, sondern einem Menschen vorlegen.
      const reason = err instanceof OutOfStock ? "out_of_stock" : "capture_failed";
      if (await deps.orders.transition(order.id, "authorized", "held", { holdReasons: [reason] })) {
        await deps.orders.logEvent(order.id, "held", { reasons: [reason] });
      }
    }
  }
}

// ---------------------------------------------------------------- 3./4. Annehmen, ablehnen, verfallen
export async function decide(
  deps: { orders: Orders; gateway: PaymentGateway },
  orderId: string,
  decision: "approved" | "rejected" | "expired",
  from: "held" | "authorized" = "held",
): Promise<void> {
  const order = await deps.orders.get(orderId);
  if (!order) throw new HttpError(404, "Bestellung nicht gefunden");
  if (order.status !== from) throw new HttpError(409, "Bestellung ist schon entschieden");
  if (!order.paymentId && decision === "approved") throw new HttpError(409, "Keine Zahlung reserviert");

  // Bestand VOR dem Geld: erst sicher haben, was verkauft wird, dann abbuchen. Andersherum bucht der zweite
  // Käufer des Einzelstücks ab und bekommt danach eine Erstattung.
  if (decision === "approved" && !(await deps.orders.takeStock(orderId))) {
    await deps.orders.logEvent(orderId, "out_of_stock");
    throw new OutOfStock();
  }
  if (order.paymentId) {
    try {
      // Fester Schlüssel pro Bestellung und Aktion: ein Doppelklick oder eine Wiederholung nach Absturz
      // bucht nicht zweimal ab (siehe Eintrag idempotency-keys-fuer-zahlungsaufrufe).
      if (decision === "approved") await deps.gateway.capture(order.paymentId, `shop-approve-${orderId}`);
      else await deps.gateway.cancel(order.paymentId, `shop-${decision === "rejected" ? "reject" : "expire"}-${orderId}`);
    } catch (err) {
      if (decision === "approved") await deps.orders.releaseStock(orderId);
      await deps.orders.logEvent(orderId, "stripe_error", { action: decision, message: (err as Error).message });
      throw new HttpError(502, "Zahlungsanbieter: Fehler, Status unverändert");
    }
  }
  // Geld zuerst, Status danach, und der Status nur per bewachtem UPDATE. Verliert dieser Aufruf das Rennen
  // (zwei Admins), hat der Anbieter dank Idempotency-Key trotzdem nur einmal gebucht.
  // Strenger (so in YourBrand): `SELECT … FOR UPDATE` schon vor dem Anbieter-Aufruf und die Sperre bis hierher
  // halten. Dann wartet der zweite Admin, statt nach dem Anbieter-Aufruf einen 409 zu bekommen.
  if (!(await deps.orders.transition(orderId, from, decision))) throw new HttpError(409, "Gerade schon entschieden");
  await deps.orders.logEvent(orderId, decision);
}

// ---------------------------------------------------------------- Demo
function fakes(stock = new Map<string, number>([["p1", 1], ["p2", 99]])) {
  const table = new Map<string, Order>();
  const events: { orderId: string; type: string }[] = [];
  const taken = new Set<string>(); // = Spalte stock_taken
  const orders: Orders = {
    async insert(totalCents, currency, items) {
      const order: Order = { id: `o${table.size + 1}`, status: "pending", totalCents, currency, items, paymentId: null, holdReasons: [] };
      table.set(order.id, order);
      return { ...order };
    },
    async get(id) { const o = table.get(id); return o && { ...o }; },
    async transition(id, from, to, patch = {}) {
      const o = table.get(id);
      if (!o || o.status !== from) return false;
      Object.assign(o, patch, { status: to });
      return true;
    },
    async logEvent(orderId, type) { events.push({ orderId, type }); },
    async takeStock(id) {
      if (taken.has(id)) return true;
      const items = table.get(id)!.items;
      if (items.some((i) => (stock.get(i.productId) ?? 0) < i.quantity)) return false; // alles oder nichts
      for (const i of items) stock.set(i.productId, stock.get(i.productId)! - i.quantity);
      taken.add(id);
      return true;
    },
    async releaseStock(id) {
      if (!taken.delete(id)) return;
      for (const i of table.get(id)!.items) stock.set(i.productId, stock.get(i.productId)! + i.quantity);
    },
  };
  const calls: string[] = [];
  const state = { failNext: false };
  const boom = () => { if (state.failNext) { state.failNext = false; throw new Error("card network down"); } };
  const gateway: PaymentGateway = {
    async createReservedCheckout({ metadata }) { boom(); calls.push(`session ${metadata.kind}/${metadata.orderId}`); return { sessionId: "cs_1", clientSecret: "secret" }; },
    async capture(id, key) { boom(); calls.push(`capture ${id} ${key}`); },
    async cancel(id, key) { boom(); calls.push(`cancel ${id} ${key}`); },
  };
  return { deps: { orders, gateway }, table, events, calls, state, stock };
}

async function demo(): Promise<void> {
  const products: Product[] = [
    { id: "p1", title: "Mütze", priceCents: 2500, available: 1 },
    { id: "p2", title: "Schal", priceCents: 4000, available: null },
  ];
  assert.throws(() => validateCart([{ productId: "p1", quantity: 2 }], products), /nicht mehr genug/);
  assert.throws(() => validateCart([{ productId: "nope", quantity: 1 }], products), CartError);
  assert.throws(() => validateCart([{ productId: "p2", quantity: 1 }, { productId: "p2", quantity: 1 }], products), /doppelt/);

  // A) Unauffällig: reserviert -> vom System angenommen -> abgebucht.
  const a = fakes();
  const { orderId } = await checkout(a.deps, [{ productId: "p1", quantity: 1 }, { productId: "p2", quantity: 2 }], products);
  assert.equal(a.table.get(orderId)!.totalCents, 10500, "Summe aus DB-Preisen");
  assert.equal(a.table.get(orderId)!.status, "pending");
  const authorized = { paymentId: "pi_1", amountCents: 10500, currency: "eur", metadata: { kind: "shop", orderId } };
  await onAuthorized(a.deps, authorized);
  assert.equal(a.table.get(orderId)!.status, "approved");
  await onAuthorized(a.deps, authorized); // doppelte Zustellung
  assert.deepEqual(a.calls, [`session shop/${orderId}`, `capture pi_1 shop-approve-${orderId}`], "genau ein capture");
  assert.equal(a.stock.get("p1"), 0, "Bestand einmal abgezogen");

  // B) Betrag stimmt nicht: angehalten, ein Mensch lehnt ab, Reservierung wird freigegeben, kein capture.
  const b = fakes();
  const ob = (await checkout(b.deps, [{ productId: "p2", quantity: 1 }], products)).orderId;
  await onAuthorized(b.deps, { paymentId: "pi_2", amountCents: 100, currency: "eur", metadata: { kind: "shop", orderId: ob } });
  assert.deepEqual([b.table.get(ob)!.status, b.table.get(ob)!.holdReasons], ["held", ["amount_mismatch"]]);
  await decide(b.deps, ob, "rejected");
  assert.equal(b.table.get(ob)!.status, "rejected");
  assert.equal(b.calls.at(-1), `cancel pi_2 shop-reject-${ob}`);
  await assert.rejects(decide(b.deps, ob, "approved"), (e) => e instanceof HttpError && e.status === 409);

  // C) Session lässt sich nicht öffnen: Bestellung bleibt als cancelled mit Fehler im Protokoll, Client bekommt 503.
  const c = fakes();
  c.state.failNext = true;
  await assert.rejects(checkout(c.deps, [{ productId: "p2", quantity: 1 }], products), (e) => e instanceof HttpError && e.status === 503);
  assert.equal(c.table.get("o1")!.status, "cancelled");
  assert.deepEqual(c.events.map((e) => e.type), ["created", "stripe_error"]);

  // D) Abbuchen scheitert bei der automatischen Annahme: angehalten statt verloren; später nimmt ein Mensch an.
  const d = fakes();
  const od = (await checkout(d.deps, [{ productId: "p2", quantity: 1 }], products)).orderId;
  d.state.failNext = true;
  await onAuthorized(d.deps, { paymentId: "pi_4", amountCents: 4000, currency: "eur", metadata: { kind: "shop", orderId: od } });
  assert.deepEqual([d.table.get(od)!.status, d.table.get(od)!.holdReasons], ["held", ["capture_failed"]]);
  assert.equal(d.stock.get("p2"), 99, "Bestand nach gescheitertem capture zurückgebucht");
  await decide(d.deps, od, "approved");
  assert.equal(d.table.get(od)!.status, "approved");

  // F) Einzelstück zweimal bestellt (beide Checkouts sahen Bestand 1): der zweite wird angehalten, kein capture.
  const f = fakes();
  const [f1, f2] = [await checkout(f.deps, [{ productId: "p1", quantity: 1 }], products), await checkout(f.deps, [{ productId: "p1", quantity: 1 }], products)];
  await onAuthorized(f.deps, { paymentId: "pi_f1", amountCents: 2500, currency: "eur", metadata: { kind: "shop", orderId: f1.orderId } });
  await onAuthorized(f.deps, { paymentId: "pi_f2", amountCents: 2500, currency: "eur", metadata: { kind: "shop", orderId: f2.orderId } });
  assert.equal(f.table.get(f1.orderId)!.status, "approved");
  assert.deepEqual([f.table.get(f2.orderId)!.status, f.table.get(f2.orderId)!.holdReasons], ["held", ["out_of_stock"]]);
  assert.equal(f.calls.filter((c) => c.startsWith("capture")).length, 1);
  // Falsche Währung zählt wie falscher Betrag.
  const g = fakes();
  const og = (await checkout(g.deps, [{ productId: "p2", quantity: 1 }], products)).orderId;
  await onAuthorized(g.deps, { paymentId: "pi_g", amountCents: 4000, currency: "jpy", metadata: { kind: "shop", orderId: og } });
  assert.deepEqual(g.table.get(og)!.holdReasons, ["amount_mismatch"]);

  // E) Event ohne oder mit unbekannter Bestellung: still ignoriert.
  await onAuthorized(d.deps, { paymentId: "pi_x", amountCents: 1, currency: "eur", metadata: {} });
  await onAuthorized(d.deps, { paymentId: "pi_x", amountCents: 1, currency: "eur", metadata: { kind: "shop", orderId: "o99" } });
  console.log("ok: reservieren -> annehmen/abbuchen, anhalten -> ablehnen/freigeben, Fehlerpfade");
}

if (process.argv[1]?.endsWith("stripe-reservieren-dann-abbuchen.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

/*
 * Modul-Broker: Module kennen sich nur über eine Vermittlung von Fähigkeiten (ohne Framework)
 * Wozu:      In einem modularen Monolithen sollen Feature-Module (Shop, Zahlung) einzeln abschaltbar
 *            und austauschbar sein. Importieren sie sich direkt, geht das nicht. Der Broker ist die
 *            einzige gemeinsame Abhängigkeit: Anbieter melden Fähigkeiten an, Nutzer fragen danach.
 *            Lauffähige Kleinfassung; die Erklärung der Architektur steht in
 *            modularer-monolith-mit-broker.md daneben.
 * Ablauf:    1. Der Broker definiert die Schnittstellen (PaymentGateway, PaymentEvent), anbieterneutral.
 *            2. Das Zahlungsmodul meldet sich beim Start an: providePayments(this).
 *            3. Der Shop meldet einen Handler für "seine" Zahlungs-Events an: handlePaymentEvents('shop', fn).
 *            4. Der Shop ruft broker.payments().capture(...); der Webhook des Zahlungsmoduls ruft
 *               broker.dispatchPaymentEvent(kind, event).
 *            5. Ist ein Modul aus, wirft payments() ModuleUnavailableError bzw. dispatch liefert false.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/shared/broker/module-broker.ts,
 *            modules/core/payment/payment-gateway.provider.ts, modules/core/shop/shop-payment-events.service.ts;
 *            YourBrand: backend/src/modules/shared/broker/module-broker.ts (dort als NestJS-Provider)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node modularer-monolith-mit-broker.ts
 * Geprüft:   ja, am 2026-11-15 mit node modularer-monolith-mit-broker.ts und tsc --noEmit --strict
 */

// ===================== shared/broker (die einzige Datei, die beide Module importieren) =====================
// Die Schnittstelle gehört dem Broker, nicht dem Anbieter, und enthält keine Typen des
// Zahlungsdienstleisters: Beträge in Cent, schlichte IDs. So lässt sich der Anbieter tauschen
// (echter Dienst, lokale Testzahlung), ohne dass der Shop es merkt.
interface PaymentGateway {
  reserve(amountCents: number, metadata: Record<string, string>): Promise<{ paymentId: string }>;
  /** Jeder schreibende Aufruf trägt einen Idempotency-Key: derselbe Key darf nie zweimal buchen. */
  capture(paymentId: string, idempotencyKey: string): Promise<void>;
}

type PaymentEvent =
  | { type: 'authorized'; paymentId: string; amountCents: number; metadata: Record<string, string> }
  | { type: 'canceled'; paymentId: string; metadata: Record<string, string> };

/** Wirft der Handler, meldet der Webhook einen Fehler und der Zahlungsdienst stellt erneut zu. */
type PaymentEventHandler = (event: PaymentEvent) => Promise<void>;

class ModuleUnavailableError extends Error {
  readonly capability: string;
  constructor(capability: string) {
    super(`Kein Modul bietet "${capability}" an`);
    this.name = 'ModuleUnavailableError';
    this.capability = capability;
  }
}

class ModuleBroker {
  #paymentGateway: PaymentGateway | null = null;
  readonly #paymentEventHandlers = new Map<string, PaymentEventHandler>();

  providePayments(gateway: PaymentGateway): void {
    // Zwei Anbieter für dieselbe Fähigkeit sind eine Fehlkonfiguration. Sofort beim Start werfen,
    // statt dass still der zuletzt geladene gewinnt.
    if (this.#paymentGateway) throw new Error('payments ist schon angemeldet');
    this.#paymentGateway = gateway;
  }

  payments(): PaymentGateway {
    // Erst beim AUFRUF prüfen, nicht beim Start: die Anwendung fährt auch ohne Zahlungsmodul hoch,
    // nur die betroffene Funktion scheitert, und zwar mit einem Fehler, den man gezielt fangen kann.
    if (!this.#paymentGateway) throw new ModuleUnavailableError('payments');
    return this.#paymentGateway;
  }

  /** kind = der Wert von metadata.kind, mit dem ein Modul seine Zahlungen anlegt. */
  handlePaymentEvents(kind: string, handler: PaymentEventHandler): void {
    if (this.#paymentEventHandlers.has(kind)) throw new Error(`Zahlungs-Events "${kind}" sind schon angemeldet`);
    this.#paymentEventHandlers.set(kind, handler);
  }

  /** false = niemand zuständig (Modul aus). Der Aufrufer entscheidet, was das heißt. */
  async dispatchPaymentEvent(kind: string, event: PaymentEvent): Promise<boolean> {
    const handler = this.#paymentEventHandlers.get(kind);
    if (!handler) return false;
    await handler(event); // Fehler bewusst nicht fangen, siehe PaymentEventHandler
    return true;
  }
}

// Gemeinsame Form der Module, steht für NestJS' OnModuleInit.
interface AppModule {
  onModuleInit(): void;
}

// ===================== modules/payment (kennt den Broker, nicht den Shop) =====================
class FakePaymentModule implements AppModule, PaymentGateway {
  readonly #broker: ModuleBroker;
  readonly captured = new Map<string, string>(); // idempotencyKey -> paymentId
  #nextId = 1;

  constructor(broker: ModuleBroker) {
    this.#broker = broker;
    // NICHT hier anmelden: Im Konstruktor hinge es an der Reihenfolge, in der Module gebaut werden.
    // Erst in onModuleInit sind alle Objekte da.
  }

  onModuleInit(): void {
    this.#broker.providePayments(this);
  }

  async reserve(_amountCents: number, _metadata: Record<string, string>) {
    return { paymentId: `pay_${this.#nextId++}` };
  }

  async capture(paymentId: string, idempotencyKey: string) {
    if (this.captured.has(idempotencyKey)) return; // Wiederholung: nichts doppelt buchen
    this.captured.set(idempotencyKey, paymentId);
  }

  /**
   * Steht für den Webhook-Endpunkt: übersetzt das Format des Dienstleisters in ein neutrales
   * PaymentEvent und reicht es an das Modul weiter, das die Zahlung angelegt hat.
   */
  async webhook(raw: { kind?: string; event: PaymentEvent }): Promise<'handled' | 'ignored'> {
    const handled = raw.kind !== undefined && (await this.#broker.dispatchPaymentEvent(raw.kind, raw.event));
    // 'ignored' wird trotzdem mit 200 beantwortet: sonst stellt der Dienst ein Event, für das
    // niemand zuständig ist, tagelang neu zu.
    return handled ? 'handled' : 'ignored';
  }
}

// ===================== modules/shop (kennt den Broker, nicht das Zahlungsmodul) =====================
class ShopModule implements AppModule {
  readonly #broker: ModuleBroker;
  readonly orders = new Map<string, { status: 'pending' | 'authorized' | 'approved'; paymentId?: string }>();

  constructor(broker: ModuleBroker) {
    this.#broker = broker;
  }

  onModuleInit(): void {
    this.#broker.handlePaymentEvents('shop', (event) => this.#onPaymentEvent(event));
  }

  async checkout(orderId: string, amountCents: number): Promise<void> {
    this.orders.set(orderId, { status: 'pending' });
    // metadata.kind sagt dem Zahlungsmodul später, wem das Event gehört.
    await this.#broker.payments().reserve(amountCents, { kind: 'shop', orderId });
  }

  async approve(orderId: string): Promise<void> {
    const order = this.orders.get(orderId);
    if (order?.status !== 'authorized' || !order.paymentId) throw new Error('Nicht annehmbar');
    // Der Key hängt an der Bestellung, nicht am Versuch: ein zweiter Klick bucht nicht noch einmal.
    await this.#broker.payments().capture(order.paymentId, `shop-approve-${orderId}`);
    order.status = 'approved';
  }

  async #onPaymentEvent(event: PaymentEvent): Promise<void> {
    const order = this.orders.get(event.metadata.orderId ?? '');
    if (!order) return;
    // Events können doppelt und in beliebiger Reihenfolge kommen: nur von 'pending' aus weiterschalten.
    if (event.type === 'authorized' && order.status === 'pending') {
      order.status = 'authorized';
      order.paymentId = event.paymentId;
    }
  }
}

// ===================== Demo (steht für den Start der Anwendung) =====================
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

async function main(): Promise<void> {
  // --- Fall 1: beide Module an ---
  const broker = new ModuleBroker();
  const payment = new FakePaymentModule(broker);
  const shop = new ShopModule(broker);
  // Reihenfolge egal: erst alle bauen, dann alle anmelden. Aufgerufen wird erst danach.
  for (const module of [shop, payment]) module.onModuleInit();

  await shop.checkout('o1', 4200);
  const event: PaymentEvent = { type: 'authorized', paymentId: 'pay_1', amountCents: 4200, metadata: { kind: 'shop', orderId: 'o1' } };
  check((await payment.webhook({ kind: 'shop', event })) === 'handled', 'Event erreicht den Shop');
  check((await payment.webhook({ kind: 'shop', event })) === 'handled', 'doppelte Zustellung schadet nicht');
  check(shop.orders.get('o1')?.status === 'authorized', 'Bestellung reserviert');

  await shop.approve('o1');
  check(payment.captured.get('shop-approve-o1') === 'pay_1' && payment.captured.size === 1, 'einmal gebucht');

  check((await payment.webhook({ kind: 'coins', event })) === 'ignored', 'niemand zuständig -> ignored');

  let duplicateRejected = false;
  try {
    new FakePaymentModule(broker).onModuleInit();
  } catch {
    duplicateRejected = true;
  }
  check(duplicateRejected, 'zweiter Anbieter wirft beim Start');

  // --- Fall 2: Zahlungsmodul aus (z. B. pro Mandant abgeschaltet) ---
  const brokerWithoutPayment = new ModuleBroker();
  const lonelyShop = new ShopModule(brokerWithoutPayment);
  lonelyShop.onModuleInit(); // Start gelingt
  let unavailable: unknown;
  try {
    await lonelyShop.checkout('o2', 100);
  } catch (e) {
    unavailable = e;
  }
  // Die HTTP-Schicht macht daraus z. B. 503 "Zahlung zurzeit nicht verfügbar".
  check(unavailable instanceof ModuleUnavailableError && unavailable.capability === 'payments', 'gezielter Fehler statt Absturz');
  console.log('ok');
}

main().catch((e) => {
  console.error(e);
  throw e;
});

/*
 * Fake-Zahlungsanbieter für lokale Entwicklung
 *
 * Wozu:      Den ganzen Bestellweg (Kasse → Zahlung reserviert → Bestellung bestätigt → abbuchen/erstatten)
 *            lokal durchspielen, ohne Konto beim Zahlungsanbieter, ohne Webhook-Tunnel, ohne Netz.
 *            Ein Schalter in der Umgebung lädt statt des echten Gateways ein Fake, das dieselbe
 *            Schnittstelle erfüllt und beim "Bezahlen" EXAKT dasselbe neutrale Ereignis verschickt
 *            wie sonst der Webhook. Der Rest der Anwendung merkt keinen Unterschied.
 * Ablauf:    1. Schnittstelle `PaymentGateway` + neutrales Ereignis `authorized` (nichts Anbieter-Spezifisches).
 *            2. Der Shop kennt nur den Broker: `broker.payments()` und `broker.onPaymentEvent(kind, handler)`.
 *            3. Beim Start wählt `PAYMENTS=fake|real`, welches Gateway sich beim Broker anmeldet und ob
 *               die Test-Route `POST /payment/fake/pay` überhaupt existiert.
 *            4. `createReservedCheckout` merkt sich die Sitzung im Speicher und gibt ein `fake_`-Secret zurück.
 *            5. Die Testkasse im Frontend ruft `/payment/fake/pay` → Fake verschickt `authorized` über
 *               den Broker. capture/cancel/refund protokollieren nur.
 * Herkunft:  shop00: backend/src/modules/core/payment/fake-payment.gateway.ts, fake-payment.controller.ts,
 *            payment.module.ts, fake-payment.gateway.spec.ts, deploy/compose.yml (Zeilen um DEV_PAYMENTS)
 * Braucht:   nichts außer Node (geprüft mit Node 22). Im Original NestJS; die Zuordnung steht in den Kommentaren.
 * Starten:   node --test fake-payment-gateway-lokal.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test fake-payment-gateway-lokal.ts` und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Im Original fällt die Wahl beim LADEN des Moduls (`const fake = process.env.DEV_PAYMENTS === 'fake'`
 *   über dem @Module-Dekorator). Das passiert, bevor ein Config-Modul eine .env-Datei liest: der Wert muss
 *   also wirklich in der Prozessumgebung stehen (Startskript, Compose), nicht nur in einer .env.
 * - In Produktion den Schalter fest verdrahten, nicht aus einer Variable durchreichen
 *   (Compose: `DEV_PAYMENTS: "stripe"`). Zusätzlich verweigert `selectPayments` hier den Start, außer bei
 *   NODE_ENV=development oder test (Allowlist: eine leere Variable in Staging oder im Container zählt als verboten). Eine offene "Bezahlen ohne Geld"-Route wäre teuer.
 * - Sitzungen liegen nur im Speicher: nach einem Neustart ist eine offene Testkasse weg (klare Fehlermeldung).
 * - Der Karten-Fingerabdruck wird aus der Mailadresse abgeleitet. So bleiben Regeln wie
 *   "gleiche Karte bei mehreren Bestellungen" auch mit dem Fake testbar.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

// ── Neutrale Schnittstelle (kennt keinen Anbieter) ──────────────────────────

interface CheckoutInput {
  lines: { name: string; unitAmountCents: number; quantity: number }[];
  metadata: Record<string, string>; // enthält `kind`, damit der Broker den Empfänger findet
  returnUrl: string;
}

interface AuthorizedEvent {
  type: 'authorized';
  paymentIntentId: string;
  metadata: Record<string, string>;
  amountCents: number;
  card: { fingerprint: string; country: string };
  billing: { name: string | null; email: string };
}

interface PaymentGateway {
  createReservedCheckout(input: CheckoutInput): Promise<{ sessionId: string; clientSecret: string }>;
  capture(paymentIntentId: string): Promise<void>;
  cancel(paymentIntentId: string): Promise<void>;
  refund(paymentIntentId: string, amountCents: number): Promise<{ refundId: string }>;
}

/** Vermittler zwischen Shop und Zahlung: keiner der beiden importiert den anderen. */
class Broker {
  private gateway: PaymentGateway | undefined;
  private readonly handlers = new Map<string, (event: AuthorizedEvent) => Promise<void>>();

  providePayments(gateway: PaymentGateway): void { this.gateway = gateway; }
  payments(): PaymentGateway {
    if (!this.gateway) throw new Error('kein Zahlungs-Gateway angemeldet');
    return this.gateway;
  }
  onPaymentEvent(kind: string, handler: (event: AuthorizedEvent) => Promise<void>): void { this.handlers.set(kind, handler); }
  async dispatchPaymentEvent(kind: string, event: AuthorizedEvent): Promise<void> {
    const handler = this.handlers.get(kind);
    if (!handler) throw new Error(`kein Empfänger für Zahlungsereignisse der Art "${kind}"`);
    await handler(event);
  }
}

// ── Das Fake ────────────────────────────────────────────────────────────────

const FAKE_SECRET_PREFIX = 'fake_';

class FakeSessionGone extends Error {}

interface FakeSession { metadata: Record<string, string>; amountCents: number; returnUrl: string; paymentIntentId: string }

class FakePaymentGateway implements PaymentGateway {
  private readonly sessions = new Map<string, FakeSession>();
  readonly log: string[] = [];
  private readonly broker: Broker;

  constructor(broker: Broker) {
    this.broker = broker;
    broker.providePayments(this); // NestJS: in onModuleInit()
    this.log.push('Test-Bezahlung aktiv, es fließt kein echtes Geld'); // beim Start laut warnen
  }

  async createReservedCheckout(input: CheckoutInput) {
    const sessionId = `fake_cs_${randomUUID()}`;
    this.sessions.set(sessionId, {
      metadata: input.metadata,
      amountCents: input.lines.reduce((sum, line) => sum + line.unitAmountCents * line.quantity, 0),
      returnUrl: input.returnUrl,
      paymentIntentId: `fake_pi_${randomUUID()}`,
    });
    // Am Präfix erkennt das Frontend, dass es die Testkasse statt des Anbieter-Formulars zeigen soll.
    return { sessionId, clientSecret: `${FAKE_SECRET_PREFIX}${sessionId}` };
  }

  /** Entspricht dem Webhook des echten Anbieters nach erfolgreicher Kartenzahlung. */
  async authorize(clientSecret: string, billing: { name: string; email: string }): Promise<{ returnUrl: string }> {
    const sessionId = clientSecret.slice(FAKE_SECRET_PREFIX.length);
    const session = this.sessions.get(sessionId);
    if (!session) throw new FakeSessionGone('Testkasse abgelaufen, bitte neu bestellen');
    this.sessions.delete(sessionId); // einmal bezahlen reicht; zweiter Klick läuft in den Fehler
    await this.broker.dispatchPaymentEvent(session.metadata.kind ?? '', {
      type: 'authorized',
      paymentIntentId: session.paymentIntentId,
      metadata: session.metadata,
      amountCents: session.amountCents,
      card: { fingerprint: `fake_fp_${billing.email.toLowerCase()}`, country: 'DE' },
      billing: { name: billing.name || null, email: billing.email },
    });
    return { returnUrl: session.returnUrl };
  }

  async capture(paymentIntentId: string) { this.log.push(`capture ${paymentIntentId}`); }
  async cancel(paymentIntentId: string) { this.log.push(`cancel ${paymentIntentId}`); }
  async refund(paymentIntentId: string, amountCents: number) {
    this.log.push(`refund ${paymentIntentId} ${amountCents}`);
    return { refundId: `fake_re_${randomUUID()}` };
  }
}

// ── Auswahl beim Start ──────────────────────────────────────────────────────
// NestJS-Entsprechung:
//   const fake = process.env.DEV_PAYMENTS === 'fake';
//   @Module({ controllers: fake ? [FakePaymentController] : [WebhookController],
//             providers:   fake ? [FakePaymentGateway]    : [RealPaymentGateway] })

type Env = Record<string, string | undefined>;

function selectPayments(env: Env, broker: Broker): { fake: FakePaymentGateway | null } {
  if (env.PAYMENTS !== 'fake') {
    // Hier würde sich das echte Gateway beim Broker anmelden und die Webhook-Route geladen.
    return { fake: null };
  }
  // Allowlist statt Blocklist: ist NODE_ENV leer (Staging, Container ohne Variable), bleibt das Fake aus.
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
    throw new Error(`PAYMENTS=fake ist nur bei NODE_ENV=development oder test erlaubt (ist: ${env.NODE_ENV ?? 'nicht gesetzt'})`);
  }
  return { fake: new FakePaymentGateway(broker) };
}

const MAX_BODY = 10 * 1024;

/** Die Test-Route gibt es nur, wenn das Fake geladen ist. Sonst 404, als gäbe es sie nicht. */
function createApp(fake: FakePaymentGateway | null): Server {
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!fake || req.method !== 'POST' || req.url !== '/payment/fake/pay') return send(404, { error: 'not found' });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY) return send(413, { error: 'Anfrage zu groß' }); // 10 KB reichen für diese Route
        chunks.push(chunk as Buffer);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { clientSecret?: unknown; email?: unknown; name?: unknown };
      // Auch eine Test-Route prüft ihre Eingabe (im Original: DTO mit class-validator).
      if (typeof body.clientSecret !== 'string' || typeof body.email !== 'string' || !body.email.includes('@')) {
        return send(400, { error: 'clientSecret und email nötig' });
      }
      send(200, await fake.authorize(body.clientSecret, { email: body.email, name: typeof body.name === 'string' ? body.name : '' }));
    } catch (error) {
      send(error instanceof FakeSessionGone ? 404 : 500, { error: (error as Error).message });
    }
  });
}

// ── Demo / Tests ────────────────────────────────────────────────────────────

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const pay = (base: string, body: unknown) =>
  fetch(`${base}/payment/fake/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('ganzer Weg mit Fake: Kasse anlegen, bezahlen, Shop bekommt "authorized", abbuchen', async (t) => {
  const broker = new Broker();
  const { fake } = selectPayments({ PAYMENTS: 'fake', NODE_ENV: 'test' }, broker);
  assert.ok(fake);
  const server = createApp(fake);
  t.after(() => server.close());
  const base = await listen(server);

  // Shop-Seite: kennt nur den Broker.
  const received: AuthorizedEvent[] = [];
  broker.onPaymentEvent('shop', async (event) => { received.push(event); });
  const { clientSecret } = await broker.payments().createReservedCheckout({
    lines: [{ name: 'Top', unitAmountCents: 2900, quantity: 2 }, { name: 'Versand', unitAmountCents: 490, quantity: 1 }],
    metadata: { kind: 'shop', orderId: 'o1' },
    returnUrl: 'http://localhost/shop/orders/o1?placed=1',
  });
  assert.ok(clientSecret.startsWith(FAKE_SECRET_PREFIX));

  // Testkasse im Browser.
  const response = await pay(base, { clientSecret, email: 'Kim@example.com', name: 'Kim' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { returnUrl: 'http://localhost/shop/orders/o1?placed=1' });

  assert.equal(received.length, 1);
  const event = received[0]!;
  assert.equal(event.type, 'authorized');
  assert.equal(event.amountCents, 6290, 'Summe der Positionen');
  assert.deepEqual(event.metadata, { kind: 'shop', orderId: 'o1' });
  assert.equal(event.card.fingerprint, 'fake_fp_kim@example.com', 'gleiche Mail = gleiche "Karte"');

  // Zweites Bezahlen derselben Sitzung: weg, kein zweites Ereignis.
  assert.equal((await pay(base, { clientSecret, email: 'kim@example.com' })).status, 404);
  assert.equal(received.length, 1);

  await broker.payments().capture(event.paymentIntentId);
  assert.ok(fake.log.includes(`capture ${event.paymentIntentId}`));
  assert.equal((await pay(base, { clientSecret: 'x' })).status, 400);
});

test('ohne Schalter gibt es weder Fake noch Test-Route', async (t) => {
  const broker = new Broker();
  const { fake } = selectPayments({}, broker);
  assert.equal(fake, null);
  const server = createApp(fake);
  t.after(() => server.close());
  const base = await listen(server);
  assert.equal((await pay(base, { clientSecret: 'fake_x', email: 'a@example.com' })).status, 404);
});

test('Fake nur bei NODE_ENV development/test: Produktion, Staging und leere Variable werden verweigert', () => {
  for (const NODE_ENV of ['production', 'staging', '', undefined]) {
    assert.throws(() => selectPayments({ PAYMENTS: 'fake', NODE_ENV }, new Broker()), /nur bei NODE_ENV/);
  }
  assert.ok(selectPayments({ PAYMENTS: 'fake', NODE_ENV: 'development' }, new Broker()).fake);
});

test('Test-Route lehnt zu große Anfragen ab (413), ohne den Prozess zu belasten', async (t) => {
  const { fake } = selectPayments({ PAYMENTS: 'fake', NODE_ENV: 'test' }, new Broker());
  const server = createApp(fake);
  t.after(() => server.close());
  const base = await listen(server);
  const res = await pay(base, { clientSecret: 'fake_x', email: 'a@example.com', name: 'x'.repeat(20_000) });
  assert.equal(res.status, 413);
});

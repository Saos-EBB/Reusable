/*
 * Typisierter Event-Bus zwischen Modulen statt direkter Service-Injection (ohne Framework)
 * Wozu:      Ein Modul meldet "es ist etwas passiert" (Nutzer gesperrt, Bestellung angehalten), ohne
 *            zu wissen, wer darauf reagiert (Socket-Gateway, Mail). Ein normaler Event-Emitter nimmt
 *            beliebige Namen und Payloads; ein Tippfehler fällt erst im Betrieb auf. Hier bindet eine
 *            Typ-Tabelle jeden Event-Namen an seinen Payload-Typ.
 *            Lauffähige Kleinfassung; die Erklärung der Architektur steht in
 *            typisierter-event-bus-zwischen-modulen.md daneben.
 * Ablauf:    1. AppEvents: die Event-Namen als Konstanten an einer Stelle.
 *            2. EventPayloadMap: Typ-Tabelle Name -> Payload.
 *            3. TypedEventBus legt sich um den EventEmitter: emit<K>(event, payload) und on<K>(event, fn)
 *               sind über die Tabelle geprüft.
 *            4. Auslöser kennen nur den Bus. Das Gateway hört zu und schickt an Socket-Räume.
 *            5. Zusätzliche Kanäle (Mail) per Promise.allSettled; ihr Scheitern bricht die Aktion nie ab.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/shared/events/app-events.ts, modules/core/shop/shop-alert.service.ts,
 *            modules/shop-alerts/shop-alerts.gateway.ts; YourBrand: backend/src/modules/shared/events/
 *            app-events.ts, modules/core/chat/chat.gateway.ts (dort EventEmitter2 und @OnEvent von NestJS)
 * Braucht:   nichts außer Node 22 (node:events); für tsc zusätzlich @types/node
 * Starten:   node typisierter-event-bus-zwischen-modulen.ts
 * Geprüft:   ja, am 2026-11-15 mit node typisierter-event-bus-zwischen-modulen.ts und
 *            tsc --noEmit --strict --types node (in einem Temp-Ordner mit @types/node)
 */
import { EventEmitter } from 'node:events';

// ===================== shared/events/app-events.ts =====================
type AlertKind = 'order_held' | 'case_reply' | 'dispute';

interface ShopAlertEvent {
  kind: AlertKind;
  orderId?: string;
}
interface UserBannedEvent {
  userId: string;
}

// Namen als Konstanten: Auslöser und Empfänger schreiben AppEvents.userBanned, nie den String.
const AppEvents = {
  shopAlert: 'shop.alert',
  userBanned: 'user.banned',
} as const;

// Die Typ-Tabelle. Ein neues Event braucht hier eine Zeile, sonst lässt es sich weder senden noch
// empfangen. [AppEvents.shopAlert] als berechneter Schlüssel hält Name und Typ zusammen.
type EventPayloadMap = {
  [AppEvents.shopAlert]: ShopAlertEvent;
  [AppEvents.userBanned]: UserBannedEvent;
};

class TypedEventBus {
  readonly #emitter = new EventEmitter();

  emit<K extends keyof EventPayloadMap>(event: K, payload: EventPayloadMap[K]): void {
    // Fallstrick: emit() ruft die Listener SYNCHRON auf. Wirft einer, flöge die Ausnahme in den
    // Auslöser zurück, und "Nutzer sperren" scheiterte, weil die Socket-Benachrichtigung klemmt.
    // Ein Ereignis ist eine Mitteilung, kein Auftrag: Fehler der Empfänger gehören ins Log.
    for (const listener of this.#emitter.listeners(event)) {
      try {
        const result: unknown = (listener as (p: EventPayloadMap[K]) => unknown)(payload);
        // Async-Listener: ihre abgelehnten Promises wären sonst "unhandled rejections".
        if (result instanceof Promise) result.catch((err) => console.error(`[bus] ${event}:`, err));
      } catch (err) {
        console.error(`[bus] ${event}:`, err);
      }
    }
  }

  // Im Original ist nur emit typisiert; der Empfänger schreibt @OnEvent(AppEvents.x) und den
  // Payload-Typ von Hand daneben, der Compiler prüft die Paarung nicht. Mit einem typisierten on()
  // ist auch die Empfangsseite geprüft.
  on<K extends keyof EventPayloadMap>(event: K, listener: (payload: EventPayloadMap[K]) => void | Promise<void>): void {
    this.#emitter.on(event, listener);
  }
}

// ===================== modules/moderation (Auslöser; kennt nur den Bus) =====================
class ModerationService {
  readonly #bus: TypedEventBus;
  readonly banned = new Set<string>();

  constructor(bus: TypedEventBus) {
    this.#bus = bus;
  }

  ban(userId: string): void {
    this.banned.add(userId); // erst die eigentliche Aktion (in echt: DB-Transaktion abgeschlossen)
    this.#bus.emit(AppEvents.userBanned, { userId }); // dann melden
    // this.#bus.emit(AppEvents.userBanned, { id: userId });   // Compilerfehler: falsches Feld
    // this.#bus.emit('user.baned', { userId });               // Compilerfehler: unbekanntes Event
  }
}

// ===================== modules/shop: Alarm mit zweitem Kanal (Mail) =====================
type SendMail = (to: string, subject: string) => Promise<void>;

// Welche Alarm-Art zusätzlich eine Mail bekommt. Partial<Record<…>>: fehlt die Art, gibt es keine Mail.
const MAIL: Partial<Record<AlertKind, { subject: string }>> = {
  order_held: { subject: 'Bestellung angehalten' },
  dispute: { subject: 'Rückbuchung' },
};

class AlertService {
  readonly #bus: TypedEventBus;
  readonly #sendMail: SendMail;
  readonly #admins: string[];

  constructor(bus: TypedEventBus, sendMail: SendMail, admins: string[]) {
    this.#bus = bus;
    this.#sendMail = sendMail;
    this.#admins = admins;
  }

  /** Wirft nie: ein Alarm, der nicht hinausgeht, darf die auslösende Aktion nicht abbrechen. */
  async send(kind: AlertKind, orderId?: string): Promise<{ mailsFailed: number }> {
    this.#bus.emit(AppEvents.shopAlert, { kind, orderId });
    const mail = MAIL[kind];
    if (!mail) return { mailsFailed: 0 };
    // allSettled statt all: eine kaputte Adresse verhindert nicht die Mails an die anderen.
    // Die Mail enthält nur Nummer und Link, keine Kundendaten.
    const ref = orderId ? ` (#${orderId.slice(0, 8).toUpperCase()})` : '';
    const results = await Promise.allSettled(this.#admins.map((to) => this.#sendMail(to, mail.subject + ref)));
    const mailsFailed = results.filter((r) => r.status === 'rejected').length;
    if (mailsFailed) console.error(`[alert] ${kind}: ${mailsFailed} von ${this.#admins.length} Mails nicht gesendet`);
    return { mailsFailed };
  }
}

// ===================== modules/realtime: das Gateway (Empfänger) =====================
/** Steht für socket.io: server.to(room).emit(name, payload). */
class FakeGateway {
  readonly sent: string[] = [];

  constructor(bus: TypedEventBus) {
    // Das Gateway wird NIE in andere Services injiziert. Es hört nur zu; so hängt kein Fachmodul
    // an der Socket-Schicht, und sie lässt sich weglassen (Worker, Tests).
    bus.on(AppEvents.userBanned, ({ userId }) => this.#to(`user:${userId}`, 'banned'));
    bus.on(AppEvents.shopAlert, (alert) => this.#to('admin', `shop.alert:${alert.kind}`));
  }

  #to(room: string, message: string): void {
    this.sent.push(`${room} <- ${message}`);
  }
}

// ===================== Demo =====================
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

async function main(): Promise<void> {
  const bus = new TypedEventBus();
  const gateway = new FakeGateway(bus);
  const moderation = new ModerationService(bus);
  const mails: string[] = [];
  const alerts = new AlertService(
    bus,
    async (to, subject) => {
      if (to.startsWith('kaputt')) throw new Error('Postfach voll');
      mails.push(`${to}: ${subject}`);
    },
    ['admin1@example.com', 'kaputt@example.com', 'admin2@example.com'],
  );

  moderation.ban('u1');
  check(gateway.sent.join() === 'user:u1 <- banned', 'Gateway hat das Ereignis bekommen');

  // Ein Empfänger, der wirft, bricht den Auslöser nicht ab und hindert andere Empfänger nicht.
  const silenced = console.error;
  console.error = () => {};
  bus.on(AppEvents.userBanned, () => {
    throw new Error('Empfänger kaputt');
  });
  bus.on(AppEvents.userBanned, async () => {
    throw new Error('Async-Empfänger kaputt');
  });
  moderation.ban('u2');
  check(moderation.banned.has('u2') && gateway.sent.length === 2, 'Aktion ausgeführt trotz defekter Empfänger');

  const held = await alerts.send('order_held', 'abcdef123456');
  console.error = silenced;
  check(held.mailsFailed === 1 && mails.length === 2, 'eine Mail scheitert, zwei gehen raus');
  check(mails[0] === 'admin1@example.com: Bestellung angehalten (#ABCDEF12)', 'nur Nummer, keine Kundendaten');
  check(gateway.sent[2] === 'admin <- shop.alert:order_held', 'Socket-Raum admin');

  const reply = await alerts.send('case_reply');
  check(reply.mailsFailed === 0 && mails.length === 2, 'ohne Mail-Eintrag keine Mail');
  check(gateway.sent.at(-1) === 'admin <- shop.alert:case_reply', 'aber Socket');

  // Grenze: Der Bus lebt im Speicher EINES Prozesses. Ein Worker-Prozess hat seinen eigenen Bus;
  // was er meldet, erreicht die Sockets der API nicht. Dafür braucht es Redis Pub/Sub oder eine Queue.
  console.log(gateway.sent.join('\n') + '\nok');
}

main().catch((e) => {
  console.error(e);
  throw e;
});

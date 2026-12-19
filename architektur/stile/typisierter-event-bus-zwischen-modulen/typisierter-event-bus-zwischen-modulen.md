# Typisierter Event-Bus zwischen Modulen statt direkter Service-Injection

```
Wozu:      Module melden Ereignisse ("Nutzer gesperrt", "Bestellung angehalten"), ohne die Empfänger
           zu kennen. Eine Typ-Tabelle bindet jeden Event-Namen an seinen Payload, damit Tippfehler
           und falsche Payloads beim Kompilieren auffallen.
Ablauf:    1. Event-Namen als Konstanten (AppEvents) und Typ-Tabelle Name -> Payload an einer Stelle.
           2. TypedEventBus.emit<K>(event, payload) legt sich um den Event-Emitter des Frameworks.
           3. Fachmodule injizieren nur den Bus und rufen emit().
           4. Das WebSocket-Gateway hört mit @OnEvent zu und schickt an Socket-Räume.
Herkunft:  eigenes Projekt (privat): backend/src/modules/shared/events/app-events.ts, modules/core/shop/
           shop-alert.service.ts, modules/shop-alerts/shop-alerts.gateway.ts; YourBrand: backend/src/
           modules/shared/events/app-events.ts, modules/core/chat/chat.gateway.ts,
           modules/(intern)/(intern), backend/docs/architecture.md
Braucht:   im Original @nestjs/event-emitter (EventEmitter2), socket.io
Starten:   siehe typisierter-event-bus-zwischen-modulen.ts (lauffähige Kleinfassung mit node:events)
Geprüft:   Text nicht ausführbar; das Beispiel daneben ist geprüft (siehe dessen Kopf)
```

## Problem

Viele Module wollen dem Browser etwas in Echtzeit mitteilen: Moderation („du wurdest gesperrt“), Shop
(„Bestellung angehalten“), Chat. Injizieren sie dafür alle das WebSocket-Gateway, hängt jedes
Fachmodul an der Socket-Schicht, das Gateway zieht umgekehrt deren Abhängigkeiten nach, und es
entstehen Import-Kreise. Ein nackter Event-Emitter löst die Kopplung, nimmt aber beliebige Strings
und beliebige Payloads an: `emit('user.baned', { id })` kompiliert und tut nichts.

## Lösung

- Alle Event-Namen stehen als Konstanten in **einer** Datei (`AppEvents`), daneben eine Typ-Tabelle
  `EventPayloadMap`, die jedem Namen seinen Payload-Typ zuordnet.
- Ein dünner `TypedEventBus` kapselt den Emitter:
  `emit<K extends keyof EventPayloadMap>(event: K, payload: EventPayloadMap[K])`.
- Fachmodule injizieren **nur den Bus**. Das Gateway wird nie in andere Services injiziert; es hört
  mit `@OnEvent(AppEvents.x)` zu und sendet an Räume (`user:{id}`, `admin`).
- Weitere Kanäle hängen sich genauso an oder werden vom Auslöser zusätzlich bedient: in shop00
  verschickt der Alarm-Service für dringende Arten außerdem Mails an alle Admins, mit
  `Promise.allSettled`, Fehlschläge werden nur gezählt und geloggt.

## Aufbau

```
modules/
├── shared/events/app-events.ts     # AppEvents, EventPayloadMap, TypedEventBus
├── core/moderation/…service.ts     # this.events.emit(AppEvents.userBanned, { userId })
├── core/shop/shop-alert.service.ts # emit(AppEvents.shopAlert, { kind, orderId }) + Mail-Fanout
└── core/chat/chat.gateway.ts       # @OnEvent(AppEvents.userBanned) -> server.to(`user:${id}`).emit(…)
```

```ts
export const AppEvents = { shopAlert: 'shop.alert' } as const;
type EventPayloadMap = { [AppEvents.shopAlert]: ShopAlertEvent };

@Injectable()
export class TypedEventBus {
  constructor(private readonly emitter: EventEmitter2) {}
  emit<K extends keyof EventPayloadMap>(event: K, payload: EventPayloadMap[K]): void {
    this.emitter.emit(event, payload);
  }
}
```

```
Fachmodul ──emit(name, payload)──► TypedEventBus ──► Gateway ──► Socket-Raum ──► Browser
     │                                                  (weiß nichts vom Fachmodul)
     └──(nur shop00, dringende Arten)──► Mail an Admins, allSettled
```

Einzelheiten aus den Quellen:

- Welche Alarm-Art eine Mail bekommt, steht in einer `Partial<Record<Kind, …>>`-Tabelle; fehlt die
  Art, bleibt es beim Socket-Ereignis.
- Alarm-Mails enthalten nur Bestellnummer und Link, keine Käuferdaten.
- Socket-Anmeldung beim Handshake: Token aus `handshake.auth` oder dem httpOnly-Cookie; die Rolle
  entscheidet über den Raum.
- Ein Zähler-Endpunkt liefert den aktuellen Stand für Badges. Ereignisse sind flüchtig: wer gerade
  nicht verbunden war, hat sie verpasst und muss den Stand nachladen können.
- Erst die Aktion abschließen (Transaktion), dann das Ereignis senden.

## Wann sinnvoll

- Benachrichtigungen ohne Rückgabewert: der Auslöser braucht keine Antwort und es ist ihm gleich, ob
  null, einer oder fünf Empfänger zuhören.
- Mehrere Fachmodule teilen sich einen Ausgabekanal (Sockets), der von ihnen nichts wissen soll.
- Der Empfänger soll fehlen dürfen (Tests, Worker-Prozess ohne Gateway).

## Wann nicht

- **Der Aufrufer braucht synchron ein Ergebnis.** Dokumentierte Ausnahme in YourBrand:
  `ConversationsService.getOrCreate` wird direkt importiert, weil der Aufrufer die `conversation_id`
  als Rückgabewert braucht.
- Die Folge ist fachlich Pflicht und muss mit der Aktion zusammen gelingen oder scheitern (Geld,
  Lagerbestand): direkter Aufruf in derselben Transaktion.
- Das Ereignis muss einen Neustart überleben oder einen anderen Prozess erreichen: dafür eine Queue
  oder Redis Pub/Sub.
- Die Reihenfolge der Empfänger ist wichtig: ein Bus garantiert sie nicht verlässlich.

## Nachteile

- **Prozesslokal.** API und Worker haben je einen eigenen Bus; ein Ereignis aus dem Worker erreicht
  keine Sockets.
- Der Kontrollfluss wird unsichtbar: Wer auf ein Ereignis reagiert, findet man nur über die Suche
  nach dem Event-Namen.
- Nur `emit` ist typisiert. Der Empfänger schreibt den Payload-Typ neben `@OnEvent` von Hand; passt
  er nicht zur Tabelle, merkt es der Compiler nicht.
- Kein Zustellnachweis und keine Wiederholung. Hört beim Senden niemand zu, ist das Ereignis weg.
- Fehler in Empfängern muss man bewusst behandeln: je nach Emitter-Einstellung fliegen sie in den
  Auslöser zurück oder verschwinden.

## Herkunft

- **YourBrand / xxx:** `CLAUDE.md` („Cross-module real-time events“): Module kommunizieren über
  `@nestjs/event-emitter`, nicht über direkte Service-Injection; `ChatGateway` besitzt alle
  Echtzeit-Ereignisse und wird nie in andere Services injiziert. `backend/docs/architecture.md`:
  „Entkoppelt Module sauber, kein direkter Service-Import nötig“, dazu die begründete Ausnahme für
  `getOrCreate` (synchroner Rückgabewert).
- **shop00:** `app-events.ts` mit `TypedEventBus` und dem Event `shop.alert`; `docs/architecture.md`
  nennt den Bus im `SharedModule`. Warum der Bus typisiert wurde, ist nicht eigens begründet.
  → Grund nicht dokumentiert (der Kommentar sagt nur „Typsicheres emit“).

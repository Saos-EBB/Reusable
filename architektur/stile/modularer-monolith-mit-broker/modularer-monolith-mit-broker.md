# Modul-Broker: Module kennen sich nur über eine Vermittlung von Fähigkeiten

```
Wozu:      Feature-Module eines Monolithen (Shop, Zahlung, Münzen) sollen einzeln abschaltbar und
           austauschbar bleiben. Sie importieren sich deshalb nie gegenseitig, sondern nur einen Broker.
Ablauf:    1. Der Broker definiert neutrale Schnittstellen für Fähigkeiten (z. B. PaymentGateway).
           2. Der Anbieter meldet sich beim Start an (providePayments(this) in onModuleInit).
           3. Der Nutzer fragt den Broker (broker.payments().capture(...)).
           4. Rückrichtung: der Nutzer meldet einen Handler an, der Anbieter verteilt Ereignisse
              über dispatchPaymentEvent(kind, event).
           5. Fehlt der Anbieter: ModuleUnavailableError beim Aufruf statt Absturz beim Start.
Herkunft:  eigenes Projekt (privat): backend/src/modules/shared/broker/module-broker.ts, modules/core/payment/
           payment-gateway.provider.ts, modules/core/shop/shop-payment-events.service.ts,
           modules/shared/shared.module.ts, docs/architecture.md; YourBrand: backend/src/modules/shared/
           broker/module-broker.ts, modules/core/payment/premium-unlock.provider.ts,
           modules/(intern)/coin-unlock.provider.ts, backend/docs/architecture.md
Braucht:   nichts Besonderes (im Original NestJS: ein injizierbarer Singleton in einem SharedModule)
Starten:   siehe modularer-monolith-mit-broker.ts (lauffähige Kleinfassung ohne Framework)
Geprüft:   Text nicht ausführbar; das Beispiel daneben ist geprüft (siehe dessen Kopf)
```

## Problem

Der Shop braucht Zahlung (reservieren, abbuchen, erstatten), und die Zahlung muss dem Shop melden, was
passiert ist (Webhook: reserviert, storniert, Rückbuchung). Importieren sich die beiden Module direkt,
hängen sie im Kreis aneinander, der Shop kennt die Typen des Zahlungsdienstleisters, und keines der
beiden lässt sich abschalten oder im Test ersetzen, ohne das andere anzufassen.

## Lösung

Ein kleines, gemeinsames Objekt, der **ModuleBroker**, ist die einzige Abhängigkeit zwischen
Feature-Modulen. Er hält pro Fähigkeit eine Schnittstelle und die angemeldete Umsetzung:

- **Anbieten:** Das Zahlungsmodul ruft in `onModuleInit` `broker.providePayments(this)`.
- **Nutzen:** Der Shop ruft `broker.payments()` und bekommt die Schnittstelle `PaymentGateway`.
- **Ereignisse zurück:** Der Shop meldet `broker.handlePaymentEvents('shop', handler)` an. Das
  Zahlungsmodul übersetzt Webhooks in neutrale `PaymentEvent`s und ruft
  `broker.dispatchPaymentEvent(metadata.kind, event)`.

Die Schnittstellen gehören dem Broker und sind **anbieterneutral**: Beträge in Cent, schlichte IDs,
keine Stripe-Typen. Lokal ersetzt eine Testzahlung (`FakePaymentGateway`) den echten Anbieter, ohne
dass der Shop etwas merkt.

## Aufbau

```
modules/
├── shared/
│   ├── shared.module.ts          # exportiert den Broker (ein Singleton für alle)
│   └── broker/module-broker.ts   # Schnittstellen + Anmeldung + Abfrage
├── core/payment/                 # importiert NUR shared/
│   └── payment-gateway.provider.ts   # implements PaymentGateway, onModuleInit: providePayments(this)
└── core/shop/                    # importiert NUR shared/, nie payment/
    ├── shop-orders-admin.service.ts  # broker.payments().capture(id, 'shop-approve-<id>')
    └── shop-payment-events.service.ts# onModuleInit: handlePaymentEvents('shop', e => this.handle(e))
```

```
            providePayments(this)                 payments().capture(...)
 Payment ───────────────────────►  ModuleBroker  ◄─────────────────────── Shop
    │                                   ▲  │                                ▲
    │  dispatchPaymentEvent('shop', e)  │  └── handler(e) ─────────────────┘
    └───────────────────────────────────┘        (angemeldet mit handlePaymentEvents('shop', …))
```

Regeln, die das Muster tragen:

- **Anmelden in `onModuleInit`, nicht im Konstruktor.** Sonst hängt es an der Reihenfolge, in der das
  Framework die Module baut.
- **Doppelte Anmeldung wirft sofort.** Zwei Anbieter für dieselbe Fähigkeit sind eine
  Fehlkonfiguration; die soll beim Start auffallen.
- **Fehlender Anbieter wirft erst beim Aufruf** (`ModuleUnavailableError`). Die Anwendung startet auch
  ohne das Modul; die HTTP-Schicht macht aus dem Fehler eine saubere Antwort (503).
- **`dispatchPaymentEvent` gibt `false` zurück, wenn niemand zuhört.** Der Webhook antwortet dann
  „ignored“ statt mit einem Fehler, sonst stellt der Zahlungsdienst das Ereignis endlos neu zu.
- **Wirft der Empfänger, wirft auch der Webhook.** Der Zahlungsdienst stellt erneut zu; Handler müssen
  deshalb Duplikate und beliebige Reihenfolge vertragen.
- **Jeder schreibende Aufruf trägt einen Idempotency-Key** (`shop-approve-<id>`).
- Immer laufende Kernteile (Auth, Profil, Einstellungen) dürfen weiter direkt importiert werden; der
  Broker ist für Module gedacht, die fehlen können.

## Wann sinnvoll

- Module sollen pro Installation oder Mandant an- und abschaltbar sein.
- Ein Modul soll sich im Test oder lokal durch eine Attrappe ersetzen lassen.
- Zwei Module brauchen einander in beide Richtungen (Aufruf hin, Ereignisse zurück).
- Ein externer Anbieter soll austauschbar bleiben, ohne dass seine Typen durch den Code wandern.

## Wann nicht

- Es gibt nur zwei, drei Module, die immer zusammen laufen: ein direkter Import ist ehrlicher und der
  Compiler prüft ihn.
- Der Aufrufer braucht kein Ergebnis und es darf mehrere Empfänger geben: dafür ist ein Event-Bus
  einfacher (siehe `typisierter-event-bus-zwischen-modulen`).
- Die Module laufen in getrennten Prozessen: der Broker ist ein Objekt im Speicher, kein Netzwerkdienst.

## Nachteile

- Der Compiler sieht die Abhängigkeit nicht mehr. Ob ein Anbieter angemeldet ist, zeigt sich erst zur
  Laufzeit; ein vergessenes `onModuleInit` fällt beim ersten Aufruf auf, nicht beim Bauen.
- Der Broker kennt alle Fähigkeiten. Jede neue Fähigkeit ändert diese eine Datei; ohne Disziplin wird
  sie zum Sammelbecken.
- „Gehe zu Definition“ landet in der Schnittstelle, nicht in der Umsetzung. Wer wissen will, was
  wirklich läuft, muss nach `providePayments` suchen.
- Die neutrale Schnittstelle kostet Übersetzungsarbeit an der Grenze (Webhook-Format → `PaymentEvent`).
- Altlasten bleiben möglich: in YourBrand importiert ein Modul das Zahlungsmodul noch direkt
  (in den Docs als bekannte Altlast vermerkt).

## Herkunft

- **shop00:** `docs/architecture.md` (Tabelle „Backend modules“) und `CLAUDE.md` halten die Regel fest:
  „The shop never imports it; it goes through `modules/shared/broker/module-broker.ts`“. Der Kommentar
  in `module-broker.ts` nennt den Zweck: Der Shop kennt Stripe nicht, und fehlt der Anbieter, gibt es
  `ModuleUnavailableError` statt eines Absturzes.
- **YourBrand:** `backend/docs/architecture.md`: „Vermittlung zwischen Feature-Modulen (an/aus pro
  Mandant …). Regel ab 2026-10-11: Feature-Module importieren sich nicht gegenseitig.“ Dort bietet der
  Broker außer Zahlung auch „unlock“ an (`provideUnlock('coins' | 'premium', …)`). Der Grund ist damit
  dokumentiert: Module sind pro Mandant abschaltbar.

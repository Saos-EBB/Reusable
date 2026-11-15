# Module pro Mandant abschalten: bedingter Import plus globaler Guard als zweite Linie

```
Wozu:      Dasselbe Backend-Image läuft für mehrere Mandanten mit unterschiedlichem Funktionsumfang. Was ein
           Mandant nicht gebucht hat, soll sich verhalten, als gäbe es es nicht.
Ablauf:    1. Die Mandanten-Config nennt pro Modul an/aus.
           2. Erste Linie: abgeschaltete Module werden gar nicht importiert (keine Routen, Gateways, Crons).
           3. Zweite Linie: Controller in Modulen, die geladen bleiben müssen, tragen @RequiresModule('x');
              ein globaler Guard antwortet mit 404, wenn x aus ist.
           4. Das Frontend liest dieselbe Config und blendet nur aus. Durchgesetzt wird im Backend.
Herkunft:  YourBrand: backend/src/app.module.ts, backend/src/common/tenant/feature.guard.ts,
           requires-module.decorator.ts, feature.guard.spec.ts, tenant.controller.ts
Braucht:   NestJS (geprüft mit @nestjs/common 11, @nestjs/core 11, @nestjs/platform-express 11)
Starten:   siehe Kopf von feature-gating-module-pro-mandant.ts (Beispiel daneben)
Geprüft:   ja, am 2026-11-15: das Beispiel daneben mit tsc übersetzt und mit node ausgeführt
           (dieser Text ist Erklärung)
```

## Problem

Ein Mandant hat "Matching" und "Shop" nicht gebucht. Nur die Menüpunkte im Frontend auszublenden reicht nicht:
die Routen wären weiter erreichbar, Cron-Jobs der Module liefen weiter, WebSocket-Gateways nähmen Verbindungen an.
Ein `if (enabled)` in jedem Handler vergisst man beim nächsten Handler.

## Lösung

Zwei Linien, beide aus derselben Config:

1. **Bedingter Import.** Eine Tabelle "Feature → Nest-Module" wird beim Start gefiltert, nur aktive Module
   landen in `imports`. Was nicht importiert ist, hat keine Routen, keine Gateways und keine `@Cron`-Jobs.
2. **Globaler Guard.** Manche Module müssen geladen bleiben, weil andere ihre Dienste brauchen (in der Quelle
   der Chat: sein Gateway liefert auch Benachrichtigungen). Deren Controller bekommen `@RequiresModule('chat')`,
   der global registrierte `FeatureGuard` liest die Markierung und wirft `NotFoundException`.

Fallstricke und Kniffe:

- **404 statt 403**: als gäbe es die Route nicht, genau wie bei nicht importierten Modulen. 403 würde verraten,
  dass es die Funktion gibt.
- **Der Guard läuft vor dem Auth-Guard** (globale Guards kommen vor Controller-Guards). Das nutzt der
  Smoke-Test ohne Login: 404 = Modul aus, 401 = Modul an.
- Die Markierung gilt auf Klasse *und* Handler (`getAllAndOverride([handler, class])`), der Handler gewinnt.
- Ein Modul in der Tabelle mit leerer Liste (`chat: []`) ist Absicht und gehört kommentiert, sonst "repariert"
  es jemand.
- Öffentliche Asset-Route des Mandanten (Logo, Favicon): nur die zwei Dateinamen ausliefern, die die Config
  nennt, nie "irgendeine Datei aus dem Ordner" (dort liegt auch `.env`). Dazu
  `Content-Security-Policy: default-src 'none'`, weil ein direkt geöffnetes SVG sonst Script ausführen kann.

Gründe laut Kommentaren der Quelle: "abgeschaltete werden gar nicht erst importiert — keine Routen, keine
Gateways, keine Cron-Jobs"; der Guard "fängt alles ab, was trotzdem registriert ist".

## Aufbau

```
tenant.json  { modules: { chat: false, matching: false, shop: true } }
     │
     ├─▶ AppModule.imports = [Kernmodule…, ChatModule (immer), ...aktive Feature-Module]     ← Linie 1
     │        matching aus → MatchingModule fehlt → GET /matching: 404 vom Router
     │
     └─▶ APP_GUARD FeatureGuard                                                              ← Linie 2
              @RequiresModule('chat') auf ChatController → GET /chat: 404 vom Guard
              (läuft vor dem JwtGuard: Modul an → 401 ohne Token)
```

## Wann sinnvoll

- Ein Deployment pro Mandant (oder pro Tarif), Config wird beim Start gelesen.
- Module mit Hintergrundarbeit (Crons, Queues, Gateways), die wirklich nicht laufen sollen.
- Funktionsumfang soll von außen ohne Login prüfbar sein.

## Wann nicht

- Ein Prozess bedient viele Mandanten gleichzeitig: der Import ist dann für alle gleich, es bleibt nur der
  Guard, und der muss den Mandanten aus dem Request ableiten.
- Features, die zur Laufzeit ohne Neustart umgeschaltet werden: bedingter Import geht nur beim Start.
- Feingranulare Rechte pro Benutzer: das ist Autorisierung, kein Feature-Gating.

## Nachteile

- Zwei Mechanismen für dasselbe Ziel; bei einem neuen Modul muss man wissen, welcher gilt.
- Importiert ein aktives Modul ein abgeschaltetes, ist es doch geladen. Abhängigkeiten zwischen
  Feature-Modulen vermeiden oder bewusst über den Guard lösen.
- Tests müssen beide Zustände abdecken, sonst bricht ein abgeschaltetes Modul unbemerkt den Start.

## Herkunft

YourBrand `backend/src/app.module.ts` (`FEATURE_MODULES`, `enabledFeatureModules`, `APP_GUARD`),
`backend/src/common/tenant/feature.guard.ts`, `requires-module.decorator.ts`, `feature.guard.spec.ts`,
`tenant.controller.ts` (Asset-Route).

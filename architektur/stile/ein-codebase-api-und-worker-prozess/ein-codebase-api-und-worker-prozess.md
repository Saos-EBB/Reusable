# Ein Codebase, zwei Prozesse: API und Queue-Worker mit getrennten Root-Modulen

```
Wozu:      Langsame oder wiederholbare Arbeit (PDF, Mail, Bildverarbeitung) aus dem Request holen,
           ohne ein zweites Projekt zu pflegen: derselbe Code startet als API oder als Worker.
Ablauf:    1. API reiht einen Job in eine Redis-Queue ein und antwortet sofort.
           2. Ein zweiter Prozess mit eigenem, schlankem Root-Modul verarbeitet die Jobs.
           3. Beide teilen Queue-Konfiguration, Typen und Services; nur der Worker registriert Processor.
           4. In Produktion: dasselbe Docker-Image, anderer Startbefehl.
Herkunft:  eigenes Projekt (privat): backend/src/worker.ts, backend/src/worker.module.ts, backend/src/common/queue/,
           deploy/compose.yml; YourBrand: backend/src/worker.ts, backend/src/worker.module.ts,
           backend/docs/architecture.md (Entscheidungen vom 2026-09-10)
Braucht:   Redis, BullMQ (im Original mit NestJS und @nestjs/bullmq)
Starten:   siehe ein-codebase-api-und-worker-prozess.ts (lauffähige Kleinfassung ohne Framework)
Geprüft:   Text nicht ausführbar; das Beispiel daneben ist geprüft (siehe dessen Kopf)
```

## Problem

Ein Request-Handler, der selbst ein PDF baut und eine Mail verschickt, ist langsam und brüchig: fällt
der Mailserver kurz aus, scheitert die ganze Anfrage, obwohl die eigentliche Aktion (Bestellung
annehmen, Geld abbuchen) längst erledigt ist. Die Arbeit muss aus dem Request heraus, soll bei Fehlern
von selbst wiederholt werden und darf die API nicht ausbremsen.

Der naheliegende Ausweg, ein eigener Dienst in einem eigenen Repo, verdoppelt Typen, Datenbankzugriff
und Deployment.

## Lösung

Ein Codebase, zwei Einstiegspunkte:

- `main.ts` startet die API mit dem `AppModule` (HTTP, Guards, Gateways). Services reihen Jobs nur ein.
- `worker.ts` startet einen Anwendungskontext **ohne HTTP** mit einem eigenen `WorkerModule`. Nur dort
  sind die Processor registriert.
- Ein gemeinsames `QueueModule` legt Redis-Verbindung und Prefix fest; Queue-Namen und
  Standard-Job-Optionen stehen als Konstanten in einer Datei, die beide Seiten importieren.

Das Wichtigste ist das **eigene Root-Modul**. Bootet der Worker das `AppModule`, werden die Processor
auch im API-Prozess instanziiert (der bootet dasselbe Modul), und beide Prozesse ziehen Jobs aus
denselben Queues. Das war im Plan von YourBrand zunächst so vorgesehen und ist dort als Korrektur
dokumentiert.

## Aufbau

```
backend/src/
├── main.ts                      # Prozess 1: NestFactory.create(AppModule)            -> node dist/main
├── app.module.ts                #   HTTP, Guards, Gateways, Feature-Module (reihen nur ein)
├── worker.ts                    # Prozess 2: createApplicationContext(WorkerModule)   -> node dist/worker
├── worker.module.ts             #   Config, DB, QueueModule, Mail + NUR die Processor
├── common/queue/
│   ├── queue.module.ts          #   BullModule.forRoot: connection, prefix   (von beiden importiert)
│   └── queue.constants.ts       #   Queue-Namen, DEFAULT_JOB_OPTIONS         (von beiden importiert)
└── modules/core/shop/
    ├── shop-invoice.service.ts  #   @InjectQueue(...) -> queue.add(...)      (läuft in der API)
    └── shop-invoice.processor.ts#   @Processor(...)                          (nur im WorkerModule)
```

```
Browser ──► API ──add()──► Redis (Queue) ──► Worker ──► PDF, Mail, DB
             │                                  ▲
             └── antwortet sofort               └── 3 Versuche, wachsende Pause
```

```yaml
# compose: dasselbe Image, anderer Befehl
backend: { build: ../backend, command: ["node", "dist/main"] }
worker:  { build: ../backend, command: ["node", "dist/worker"] }
```

Einzelheiten, die in beiden Projekten gleich gelöst sind:

- BullMQ braucht eine **eigene Verbindung** mit `maxRetriesPerRequest: null` (blockierende Befehle).
  Den normalen Redis-Client der Anwendung nicht wiederverwenden.
- ioredis-`keyPrefix` ist bei BullMQ verboten; stattdessen das eigene `prefix` setzen.
- Standard-Job-Optionen für alle Queues: 3 Versuche, exponentielle Pause, `removeOnComplete` und
  `removeOnFail` mit Obergrenze, damit Redis nicht wächst.
- `enableShutdownHooks()` im Worker, damit ein laufender Job bei SIGTERM zu Ende läuft.
- Fehlschläge loggen (`@OnWorkerEvent('failed')`), BullMQ meldet sie nicht von selbst.
- Jedes Root-Modul ist eine eigene Anwendung: „globale“ Module (Config, Event-Emitter, DB) braucht das
  `WorkerModule` noch einmal selbst. Der Worker bekommt einen längeren `statement_timeout`.
- Bringt ein Feature-Modul Guards oder Controller mit, bindet das `WorkerModule` die benötigten
  Services direkt ein statt des ganzen Moduls.
- Processor müssen **idempotent** sein: BullMQ wiederholt die ganze Funktion von vorn.

## Wann sinnvoll

- Arbeit, die länger dauert als ein Request dauern soll, oder die bei Fehlern wiederholt werden muss.
- Die Arbeit braucht dieselben Typen, Services und denselben Datenbankzugriff wie die API.
- Ein kleines Team, ein Deployment: ein zweites Repo wäre reiner Mehraufwand.
- API und Worker sollen getrennt skalieren oder neu starten können.

## Wann nicht

- Die Arbeit ist kurz und darf im Request scheitern: dann direkt ausführen.
- Es gibt kein Redis und nur wenige Jobs: eine Tabelle als Queue (`SELECT … FOR UPDATE SKIP LOCKED`)
  spart die zusätzliche Infrastruktur.
- Der Worker braucht eine andere Sprache oder andere Laufzeit (GPU, Python): dann ist ein eigener Dienst richtig.

## Nachteile

- Der Worker lädt den ganzen Code mit, auch was er nie braucht (Startzeit, Speicher).
- Zwei Modulgraphen: ein neuer Processor muss ins `WorkerModule`, sonst läuft er nie; landet er in
  einem Feature-Modul, läuft er doppelt. Kein Compiler warnt davor.
- Ereignisse sind prozesslokal: ein Event, das der Worker auslöst, erreicht keine Sockets der API.
- Kein Hot-Reload im Worker (shop00): nach Änderungen am Job-Code neu starten.
- Die Antwort an den Nutzer kommt vor dem Ergebnis. Was der Job erzeugt, muss später nachgereicht
  werden (Mail, Statusfeld, erneutes Laden).
- Redis wird zur Pflicht-Abhängigkeit; fällt es aus, darf das Einreihen die eigentliche Aktion nicht
  scheitern lassen (in shop00: Fehler loggen, Beleg später von Hand nachholen).

## Herkunft

- **shop00:** eine Queue `shop-invoice` (Rechnung als PDF + Mail). Ein Grund für den getrennten
  Prozess ist in den Docs nicht eigens begründet; `docs/architecture.md` zeigt nur den Aufbau.
  → Grund nicht dokumentiert.
- **YourBrand:** `backend/docs/architecture.md`, 2026-09-10: „Ein Codebase, zwei Prozess-Rollen statt
  zweitem Projekt/Repo. Grund: geteilte Types/Services/Entities, kein Deploy-Overhead für ein zweites
  Repo.“ Ebenda die Korrektur: Worker bootet `WorkerModule`, nicht `AppModule`, weil sonst beide
  Prozesse die Processor instanziieren. Und der Auslöser insgesamt: kein Framework-Wechsel und kein
  Microservice-Split, weil die eine Ursache (synchrone Arbeit im Request-Handler) sich mit Queue und
  Redis lösen lässt.

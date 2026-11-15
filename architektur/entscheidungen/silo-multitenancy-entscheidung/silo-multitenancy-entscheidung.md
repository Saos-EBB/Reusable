# Mandantentrennung als Silo: eigene DB, eigener Bucket, eigener Redis-Präfix pro Mandant

```
Wozu:      Mehrere Kunden (Mandanten) nutzen dieselbe Software. Ihre Daten sollen getrennt sein, ohne dass
           jede Abfrage der Anwendung einen Mandantenfilter bekommt.
Ablauf:    1. Pro Mandant läuft ein eigener Satz Prozesse aus demselben Image; die Env-Variable TENANT nennt den Slug.
           2. Eine Funktion leitet aus dem Slug alle Namen ab: Datenbank, Bucket, Redis-Präfix, Queue-Präfix.
           3. Datenbank-, Redis-, Queue- und Speicher-Anbindung fragen nur diese Funktion.
           4. Postgres-Server, Redis und Objektspeicher selbst bleiben geteilt.
Herkunft:  YourBrand: docs/multitenant.md (Abschnitt "Architektur-Entscheidung: Isolationsmodell"),
           backend/src/common/tenant/tenant-infra.helper.ts, backend/src/common/redis/redis.module.ts,
           backend/src/common/queue/queue.module.ts, backend/src/database/data-source.ts
Braucht:   im Original PostgreSQL, Redis, MinIO; das Beispiel daneben braucht nichts
Starten:   node silo-multitenancy-entscheidung.ts   (Beispiel daneben: die Namensableitung)
Geprüft:   ja, am 2026-11-15 mit node silo-multitenancy-entscheidung.ts (nur die Namensableitung; nicht gegen
           PostgreSQL, Redis oder MinIO geprüft; dieser Text ist Erklärung)
```

## Problem

Eine bestehende Anwendung (viele Tabellen, Raw-SQL, Caches, Queues, Datei-Uploads) soll an mehrere Kunden
gehen. Die Daten enthalten Personenbezogenes. Welches Isolationsmodell?

## Lösung

Die Doku der Quelle vergleicht drei Modelle:

| Modell | Aufwand | Isolation | Entscheidung |
|---|---|---|---|
| A: eine DB, `tenant_id` + Row-Level-Security auf allen Tabellen | sehr hoch: jede Query, Raw-SQL, Seeds, Unique-Constraints (Nickname, E-Mail-Hash) | logisch | verworfen ("zu riskant für den Zweck") |
| B: Schema pro Mandant, ein Backend routet | hoch: ORM-Repositories sind statisch injiziert, bräuchte eine Verbindung pro Request | mittel | verworfen |
| **C: Silo, eigene DB pro Mandant, gleiches Image, Config-getrieben** | mittel | stark (DB, Bucket, Redis getrennt) | **gewählt** |

Begründung laut Doku:

- Personenbezogene Daten sind physisch getrennt (DSGVO).
- Keine Query muss umgebaut werden.
- Passt zur Zusage "separate DB pro Kunde" gegenüber Geschäftskunden.
- Der Weg zu B oder A bleibt offen, weil die Mandanten-Config ohnehin der Dreh- und Angelpunkt ist.

Umsetzung: geteilte Infrastruktur, getrennte Namen, alle aus dem Slug abgeleitet.

| Dienst | Trennung | Name |
|---|---|---|
| PostgreSQL | eine Datenbank pro Mandant | `app_<slug>` (Bindestrich → Unterstrich) |
| Redis | `keyPrefix` am Client | `<slug>:` |
| Queue (BullMQ) | eigenes `prefix` | `<slug>:bull` |
| Objektspeicher | ein Bucket pro Mandant | `<slug>-media` |
| Anwendung | Backend + Worker + Frontend pro Mandant, eigene Ports | |

Fallstricke:

- **Postgres-Namen ohne Bindestrich.** `app_campus-match` bräuchte überall Anführungszeichen; also `_`.
- **`DB_NAME` aus der Env gilt nur für den Default-Mandanten.** Die gemeinsame `.env` ist in jeden Container
  gemountet und setzt `DB_NAME`; würde sie für alle gelten, landeten alle Mandanten in derselben Datenbank.
  Dasselbe für den Bucket-Namen.
- **BullMQ verbietet `keyPrefix` auf seinen Verbindungen** und hat dafür eine eigene Option `prefix`. Deshalb
  zwei Felder (`redisPrefix`, `queuePrefix`) statt eines.
- Der Redis-Präfix muss wirklich **jeden** Key treffen, auch die Zähler des Rate-Limiters. Ein zweiter Client
  ohne Präfix hebelt die Trennung aus.
- Der Slug wird Teil von Namen in drei Systemen: beim Start gegen ein enges Muster prüfen (`a-z`, Ziffern, `-`).

## Aufbau

```
              ┌─ backend/worker/frontend  TENANT=kiez   ─┐      ┌─ backend/worker/frontend  TENANT=campus-match ─┐
              │  tenantInfra('kiez')                     │      │  tenantInfra('campus-match')                   │
              └──────┬───────────┬───────────┬───────────┘      └──────┬───────────────┬────────────┬────────────┘
                     ▼           ▼           ▼                         ▼               ▼            ▼
 Postgres-Server   app_kiez                                          app_campus_match
 Redis                         kiez:* , kiez:bull:*                                    campus-match:* …
 Objektspeicher                            kiez-media                                               campus-match-media
```

## Wann sinnvoll

- Wenige bis einige Dutzend Mandanten, jeder mit eigenem Deployment und eigener Konfiguration.
- Bestehende Anwendung ohne Mandantenbegriff im Datenmodell.
- Harte Trennung ist ein Verkaufsargument oder eine rechtliche Anforderung; Backup, Export und Löschen pro
  Kunde sollen einfach sein (eine Datenbank sichern bzw. löschen).

## Wann nicht

- Hunderte oder Tausende kleiner Mandanten (Self-Service-SaaS): ein Prozesssatz und eine Datenbank pro Mandant
  skaliert weder bei Kosten noch bei Migrationen.
- Auswertungen über Mandanten hinweg sind Kernfunktion.
- Mandanten sollen zur Laufzeit ohne Deployment entstehen.

## Nachteile

- Jede Schema-Migration läuft pro Mandant; Versionen können auseinanderlaufen.
- Mehr Prozesse, Ports und Verbindungen; ein Postgres-Server hat ein Verbindungslimit für alle zusammen.
- Die Trennung in Redis und im Objektspeicher ist nur eine Namenskonvention auf geteilter Infrastruktur,
  keine Zugriffskontrolle: gleiche Zugangsdaten, wer den Präfix weglässt, sieht alles.
- "Lauter Nachbar": ein Mandant kann den geteilten Postgres- oder Redis-Server für alle ausbremsen.

## Herkunft

YourBrand `docs/multitenant.md` (Vergleichstabelle und Begründung), `backend/src/common/tenant/tenant-infra.helper.ts`
(Namensableitung, Kommentar zu `DB_NAME`), `backend/src/common/redis/redis.module.ts` (`keyPrefix`),
`backend/src/common/queue/queue.module.ts` (BullMQ-`prefix`), `backend/src/database/data-source.ts`.

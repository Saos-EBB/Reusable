# Build-Log

Neue Einträge oben. Pro Schritt: warum es ihn gibt und was bewusst nicht gebaut wurde.

## 2026-12-17 — feat(pruefskripte): Lizenzen aller node_modules gegen Erlaubnisliste prüfen (SPDX-Parser, Ausnahmen mit Grund)
**Was:** Neues Snippet `tools/pruefskripte/lizenzen-pruefen-spdx-erlaubnisliste` aus Saos' myWebLib (`bin/lizenzen.mjs`, `packages/betrieb/src/lizenzen.test.ts`, dort in CI als `npm run lizenzen`). Nur Node-Bordmittel: node_modules rekursiv inkl. @scope und verschachtelter node_modules, Symlinks (Workspace-Pakete) übersprungen; Lizenz aus `license`, `license.type` und `licenses[]` (mehrere = OR); eigener SPDX-Parser mit Klammern, AND vor OR. Ausnahmen-Datei `lizenzen-ausnahmen.json` mit Paket (Präfix-`*`), Lizenz und Pflicht-Grund; `NUR_MELDEN` (z. B. OFL-1.1) meldet ohne Abbruch. Gegenüber dem Original erweitert: leerer Grund = Exit 2, Ausnahme gilt nur für die eingetragene Lizenz, kaputte Klammern = nicht erlaubt, 0 Pakete = Exit 2 (z. B. pnpm). Verwandt mit `import-kreise-messen-tarjan` (gleiches Prüfskript-Muster). Nicht gebaut: keine NOTICE-Erzeugung, kein Netzabruf, keine Prüfung der LICENSE-Dateien, keine pnpm-Unterstützung (Hinweis im Kopf).
**Beleg:** `node lizenzen-pruefen-spdx-erlaubnisliste.mjs --demo` (Node 26.15) mit Exit 0: Parser 9 Fälle, gemischtes node_modules im Temp-Ordner (MIT, `(MIT OR GPL-3.0)`, `MIT AND GPL-3.0`, ohne Lizenz, OFL-1.1, Workspace-Symlink) → Exit 1 mit 3 Abweichungen, OFL gemeldet, Symlink übersprungen; Ausnahmen mit Präfix → Exit 0; Lizenzwechsel → Exit 1; leerer Grund → Exit 2; 0 Pakete → Exit 2. Zusätzlich gegen das echte node_modules von myWebLib: 305 Pakete ohne Abweichung, gleiches Ergebnis wie `bin/lizenzen.mjs`. Keine Datenbank nötig.

## 2026-12-17 — feat(konfiguration): Laufzeit-Einstellungen mit Whitelist, nur Abweichung gespeichert
**Was:** Neues Snippet `backend/konfiguration/laufzeit-einstellungen-whitelist-abweichung` (SQL + TS, zod 4) aus myWebLib (Saos' eigener Code: packages/kernel/src/einstellungen.ts, einstellungen.test.ts, db/kernel/004.sql, 005.sql). Die Basis-Config aus der Datei bleibt unverändert, die Tabelle hält nur Overrides je (modul, feld). Whitelist pro Modul (sonst 400 mit der Liste der erlaubten Felder). Basis + Overrides laufen erneut durchs zod-Schema (ungültig → 400 mit Pfad), gespeichert wird der geparste Wert. Nach einer Schema-Verschärfung gibt es eine Warnung und den Basiswert statt eines Startabbruchs. DELETE setzt ein Feld zurück. Das Audit (alt/neu, Grund) läuft in derselben Transaktion. Prozess-Cache mit 30-s-Frist plus Generationszähler, damit ein langsames Lesen den Cache nicht mit altem Stand füllt. GET liefert je Feld das JSON-Schema (z.toJSONSchema) fürs Formular. Speicher als Schnittstelle (In-Memory und Postgres). Nicht gebaut: UI, Mandantenverwaltung (ein Stack pro Kunde), Rechteprüfung (macht der Aufrufer), Prüfung abhängiger Felder über gleichzeitige Schreiber.
**Beleg:** `node --test laufzeit-einstellungen-whitelist-abweichung.test.ts` (Node 26.15, zod 4.6.7): In-Memory 9/9 grün. Mit `STF_TEST_PG` gegen Wegwerf-Postgres (postgres:17-alpine, PostgreSQL 17.12, pg 8.23.1, Schema `demo_einstellungen_ts`) 12/12 grün, die `.demo.sql` lief dort ohne Fehler. Fälle: Feld außerhalb der Whitelist → 400, ungültiger Wert → 400 mit Pfad, verschärftes Schema → Warnung und Basiswert, DELETE setzt zurück. `tsc --noEmit --strict` (TypeScript 5.9) grün. Gegenprobe ohne Generationszähler → Cache-Test rot.
## 2026-12-17 — feat(llm): hybride Dokumentsuche mit pgvector, Volltext und RRF
**Was:** Neues Snippet `llm/suche-rag/hybrid-suche-pgvector-volltext-rrf`. Quelle ist myWebLib `module/wissen` (`src/index.ts`: suche, verarbeite, mitVektor, legeChunksAn; `src/chunks.ts`; `sql/001.sql`; `sql/superuser.sql`), also Saos' eigener Code. pgvector (PostgreSQL License) läuft nur als Extension. Inhalt: `teile()` schneidet Chunks nach Absätzen, die Überlappung beginnt an einer Wortgrenze. Beide Teilabfragen haben dieselbe SICHTBAR-Bedingung im WHERE. `SET LOCAL hnsw.iterative_scan = relaxed_order` steht in einer Transaktion. Beim Volltext wird in plainto_tsquery `&` durch `|` ersetzt. RRF mit k=60. `embeddingsNachziehen()` arbeitet in Batches auf `WHERE embedding IS NULL`; falsche Dimension oder Anzahl ergibt `fehler`. Die Migration bricht ohne Extension mit Verweis auf `.superuser.sql` ab. Abweichungen vom Original: Die Embedding-Funktion wird übergeben statt Ollama. Ein UPDATE mit unnest ersetzt die Einzel-Updates. Die Vektortreffer werden nach dem relaxed_order-Scan noch einmal streng nach Abstand sortiert (MATERIALIZED-CTE). Nicht gebaut: Ollama-Anbindung, Reranker, Rechte über RLS (Verweis auf `db/mandanten-rls`).
**Beleg:** `node --test hybrid-suche-pgvector-volltext-rrf.test.ts` mit Node 26.15 und pg 8.23.1, Ergebnis 9/9 grün. Die reinen Funktionen laufen ohne DB: Überlappung kommt vom Ende des vorigen Chunks und beginnt an einer Wortgrenze, kein Wort geht verloren, RRF-Reihenfolge stimmt, Gleichstand ist stabil. Mit `SNIPPET_DEMO=1` lief der Test im Wegwerf-Container pgvector/pgvector:pg16 (PostgreSQL 16.16, pgvector 1.0.0), Schema demo_hybrid, Fake-Embeddings der Dimension 4. Geprüft: 200 private Chunks eines fremden Nutzers liegen näher an der Frage und enthalten die Fragewörter, tauchen aber nie auf. Bei bekannten Vektoren kommt die RRF-Reihenfolge C, A, B. Ohne iterative_scan fällt der sichtbare Treffer C weg, mit ihm ist er da; laut EXPLAIN wird der HNSW-Index genutzt. Freigabe und das Recht "alle" wirken, Dokumente mit Status `neu` bleiben unsichtbar. 13 Embedding-Aufrufe für 200 Chunks bei Batch 16. Gegenprobe: Ohne SICHTBAR im Volltext wird der Rechte-Test rot. Ohne Extension bricht die .sql mit der Meldung ab. `tsc --noEmit --strict` (7.0.2) grün. Nicht geprüft unter PostgreSQL 17, weil der Pull von pgvector/pgvector:pg17 hing. Nicht mit echtem Embedding-Modell.
## 2026-12-17 — feat(llm): Prompt-Kandidat nur bei strikt mehr Treffern auf dem Prüfset befördern
**Was:** Neues Snippet `llm/benchmarks/prompt-kandidat-gegen-pruefset-befoerdern` aus Saos' myWebLib (`module/automation/src/bench.ts`, `labels.ts`, `lauf.ts`, `sql/001.sql`): Labels aus menschlichen Korrekturen, Prüfset fest per Hash der ID (Trigger `satz_fest`), höchstens eine aktive Version (partieller UNIQUE-Index), Nachtjob schaltet unter FOR UPDATE nur bei strikt mehr Treffern um. Neu gegenüber dem Original: die aktive Version wird beim Umschalten mitgesperrt und mit der gemessenen verglichen. `pruefJeder` legt der Betreiber fest (ohne Wert kein Prüfset, keine Entscheidung). Nicht gebaut: echter LLM-Aufruf (Einstufer injiziert), UI für Korrekturen, Port-/Kernel-Anbindung, Audit-Log.
**Beleg:** `SNIPPET_DEMO=1 node prompt-kandidat-gegen-pruefset-befoerdern.ts` (Node 26.15, pg 8.23.1) gegen postgres:17-alpine (17.12, Wegwerf-Container, Schema demo_prompt) mit Fake-Einstufer, 40 Labels mit festen IDs, 9 im Prüfset: besser → umgeschaltet, gleich gut und schlechter → abgelehnt, Modellausfall → nichts entschieden, UPDATE von satz → Fehler, satzFuerId mit festen UUIDs; Gegenproben (>= statt >, beispiele() ohne Filter) lassen die Demo scheitern; `tsc --noEmit --strict` (7.0.2) grün. Kein echtes Sprachmodell.

## 2026-12-17 — feat(indizes-abfragen): Benachrichtigungen serverseitig zusammenführen (partieller Unique-Index + ON CONFLICT … WHERE)
**Was:** Neues Snippet `db/indizes-abfragen/benachrichtigungen-zusammenfuehren-partieller-unique` (sql, demo.sql, ts) aus Saos' myWebLib (`module/benachrichtigungen/sql/001.sql`, `src/index.ts`). Der Server-Gegenpart zu `frontend/state/benachrichtigungen-zusammenfuehren`: Die Datenbank erzwingt eine ungelesene Zeile je (person, typ, bezug), deshalb braucht es kein SELECT vorher, und zwei Worker gleichzeitig ergeben trotzdem eine Zeile. Gegenüber dem Original kommen `anzahl` und eine auf 50 gekappte Liste von Ereignis-IDs dazu, damit doppelt zugestellte Events nicht doppelt zählen. Kernel, zod und Echtzeit sind entfernt. Verweist auf `partielle-indizes-und-trigram-suche`. Nicht gebaut: Zustellung per Push/Mail/SSE (im Kopf nur der Hinweis, erst nach dem Commit zu melden), Aufbewahrungsfrist des Aufräum-Jobs (Parameter, legt Saos fest).
**Beleg:** Die *.demo.sql lief im Wegwerf-Container postgres:17-alpine (PostgreSQL 17.12, Schema demo_benachr) mit allen 7 Prüfungen grün: drei Events zum selben Bezug ergeben eine Zeile mit anzahl 3, ein doppeltes Event zählt nicht, nach „gelesen“ entsteht eine neue Zeile mit anzahl 1, ein zweiter ungelesener INSERT wird abgewiesen, ON CONFLICT ohne WHERE scheitert mit 42P10, die IDs bleiben auf 50 gekappt, der Aufräum-Job geht über aktualisiert. Außerhalb von demo_benachr bricht die Datei ab. `SNIPPET_DEMO=1 node …ts` (Node 26.15, pg 8.23.1) lief ok, `tsc 7.0.2 --noEmit --strict` ohne Fehler, und ein Import ohne SNIPPET_DEMO startet keine Demo.

## 2026-12-17 — feat(http-server): Sichtbarkeitsstufen ohne Existenz-Orakel
**Was:** Neues Snippet `backend/http-server/sichtbarkeit-stufen-ohne-existenz-orakel` (sql + ts) aus myWebLib (`module/board`, `module/profil`, `module/chat/AGENTS.md`; Saos' eigener Code, Idee aus seinem S4-Skelett Kiez): ein Prädikat `sichtbar()` für Liste und Detail (Stufe, Ablauf, Sperre), `idPruefen()` vor der DB, damit privat, unbekannt und kaputte ID dieselbe 404 geben, und `autor()` nach der Profilstufe des Autors, Gäste ohne Autor-ID. Verlinkt auf `db/postgis-suche/suche-ohne-privatsphaere-orakel` und `backend/auth/passwort-reset-ohne-konto-enumeration`. Nicht gebaut: Moderation (Sperren setzen, Einträge entfernen), Frontend.
**Beleg:** `SNIPPET_DEMO=1 node --test sichtbarkeit-stufen-ohne-existenz-orakel.test.ts` (Node 26.15, pg 8) gegen PostgreSQL 17.12 im Wegwerf-Container `postgres:17-alpine`, Schema `demo_sichtbarkeit`: 12 Tests grün, darunter die Matrix Betrachter (Gast/angemeldet/Autor) × Stufe × abgelaufen × gesperrt (36 Zellen, Liste und Detail), 404-Gleichheit für privat/unbekannt/kaputte ID und die autor()-Matrix. Gegenprobe: ohne Sperr-, Ablauf- bzw. Gast-Bedingung schlagen 2, 2 bzw. 1 Test fehl. `tsc 5.9 --noEmit --strict` grün.
## 2026-12-17 — feat(zahlen-statistik): Rabattcode prüfen und Rechnungszeilen mit ganzzahligem Einzelpreis
**Was:** Neues Snippet `algorithmen/zahlen-statistik/rabattcode-und-rechnungszeilen-ganze-cent` (ts mit reinen Funktionen, sql für die Tabelle `rabattcodes`) aus myWebLib `module/bestellung/src/rechnen.ts` und `sql/001.sql`, also Saos' eigener Code, zugeschnitten aus seinem shop00. Unbekannte und inaktive Codes geben dieselbe Meldung, damit niemand Codes abklopfen kann. Prozent wird per BigInt abgerundet, ein fester Betrag zählt höchstens bis zum Warenwert, Versand und Pfand bleiben außen vor. Die Rabattverteilung ist nur kurz eingebaut und verlinkt auf `cent-verteilung-groesster-rest`. Bewusst nicht gebaut: Steuerberechnung, Checkout, Zahlung. Welche Codes es gibt und mit welchen Werten, legt die Inhaberin fest, die Demo-Werte sind ausgedacht.
**Beleg:** `SNIPPET_DEMO=1 node rabattcode-und-rechnungszeilen-ganze-cent.ts` (Node 26.15) gibt `ok` aus. Die asserts decken Prozent-Rundung, Mindestwert, abgelaufen, aufgebraucht, inaktiv = unbekannt und das Teilen einer Position ab, dazu 5000 Zufallsfälle für Σ Menge×Einzel = Σ Preis×Menge − Rabatt. `tsc --noEmit --strict --noUncheckedIndexedAccess` (tsc 7.0.2, ESM) läuft fehlerfrei. Die SQL-Demo lief in einem Wegwerf-Container (postgres:16-alpine, PostgreSQL 16.16) bis `ok`; ohne Schema `demo_rabatt` bricht sie ab. Nicht gegen einen echten Shop geprüft.

## 2026-12-17 — feat(lastschutz): ausgehende Requests pro Host drosseln
**Was:** Neues Snippet `backend/lastschutz-robustheit/ausgehende-drossel-pro-host` (TS, ohne Abhängigkeiten): Drossel auf Client-Seite um fetch mit Takt + Jitter je Host, Parallel-Grenzen je Host und global, Host-Pause bei 429/503 (Retry-After als Sekunden oder HTTP-Datum, sonst exponentieller Backoff mit Deckel), Profile aus/sanft/normal/zügig per Name oder `DROSSEL_PROFIL`, Profilwechsel zur Laufzeit; Uhr und Schlaf injizierbar. Idee aus ARTEX (BaaRai, AGPL-3.0; egress/egress.go, egress/pace.go, agent/noise_profile.go), nur Idee, Code und Text neu (Freigabe Saos 2026-12-17). Profilzahlen sind Beispielwerte, keine gemessenen Grenzen. Nicht gebaut: verteilte Drossel über mehrere Prozesse (Redis/Postgres), automatische Wiederholung von POST, Zählen laufender Body-Downloads.
**Beleg:** `node --test ausgehende-drossel-pro-host.test.ts` (Node 26.15): 10 Tests grün, 20 Läufe grün, gegen lokalen HTTP-Server auf Port 0 mit Fake-Uhr: Abstände am Server gemessen, Spitzen gleichzeitiger Requests je Host und global, 429/503 mit Retry-After (Sekunden, HTTP-Datum) und ohne, Profilwechsel mitten im Lauf. Gegenprobe ohne Host-Pause bzw. ohne globale Plätze → passende Tests rot. `tsc --noEmit --strict --erasableSyntaxOnly` (TypeScript 5.9.3) grün. Nicht gegen einen echten fremden Server.
## 2026-12-17 — feat(llm): Shell-Befehl gegen Präfix-Regeln prüfen
**Was:** Neues Snippet `llm/agenten-tools/shell-befehl-praefix-regeln` (Ergänzung zu `tool-calling-agent-loop-mit-bestaetigung`): eigener, absichtlich strenger Tokenizer statt Bash-Parser; nur genau ein einfacher Befehl wird angenommen, Präfix über eine Stelligkeits-Tabelle, Verboten vor Erlaubt, `immerErlauben` speichert nur das Präfix und lehnt Präfixe ab, die ein Verbot ohne Schalter ganz abdeckt. Idee aus ARTEX (BaaRai, AGPL-3.0: intercept/argv.go, argv_compound.go, alwaysallow_denylist.go), nur Idee, kein Code und keine Formulierung übernommen. Nicht gebaut: Ausführung des Befehls, Auspacken von Wrappern (env/sudo/bash -c werden nicht durchschaut, sondern gehen zur Rückfrage), Erkennen von Force-Push über `+main`, Erlaubnis für Pfad-Programme. Wrapper-, Verboten- und Stelligkeitsliste sind Beispiele, die das Projekt festlegt.
**Beleg:** `node --test shell-befehl-praefix-regeln.test.ts` (Node 26.15.0): Tabelle aus 37 Befehlen mit Erwartung (u. a. `git status` erlaubt bei Regel, `git status; rm -rf ~`, `env rm x`, `echo $(id)`, `/usr/bin/git push` → rueckfrage, `git push --force`/`-uf` → verboten trotz Erlaubt-Regel) plus 3 Tests zu Stelligkeit, leeren Regeln und immerErlauben, 40/40 grün; `tsc --noEmit --strict` (7.0.2) ohne Fehler. Kein Agent und keine echte Shell angebunden.
## 2026-12-17 — feat(parser-formate): CSV-Export ohne Formel-Injektion
**Was:** Neues Snippet `algorithmen/parser-formate/csv-export-gegen-formel-injektion` aus myWebLib `module/belege/src/csv.ts` und `geld.ts` (Saos' eigener Code), Gegenstück zu `csv-import-eigener-parser`. Gegenüber dem Original werden Zeilenumbrüche vor dem Entschärfen ersetzt (sonst rutschte "\n=1+1" als " =1+1" durch), führende Leerzeichen werden beim Prüfen übersprungen. OWASP „CSV Injection“ nur verlinkt. Nicht gebaut: XLSX mit Textzellen, Streaming großer Exporte.
**Beleg:** `node csv-export-gegen-formel-injektion.ts` (node v26.15.0): alle asserts grün (=HYPERLINK(…) → '=HYPERLINK(…), negative Cent "-0,05", " verdoppelt, Zeilenumbruch in Zelle, -5 als Zahl bleibt -5); `tsc --noEmit --strict` (5.9.3) grün. Gegenprobe im Wegwerf-Container (alpine 3.22, LibreOffice 25.2.5.2 headless, Formeln auswerten an): roh.csv ergibt zwei table:formula, sicher.csv keine, Zahlen bleiben float. Excel nicht geprüft.

## 2026-12-07 — feat(backup): zweite Kopie außer Haus mit restic
**Was:** Neues Snippet `devops/backup/zweite-kopie-ausser-haus-restic` als dritter Schritt nach `sicherung-abholen-rrsync` (3-2-1). Bewusst kein automatisches `restic init`: bei nicht eingehängter USB-Platte entstünde sonst ein Repository auf der Systemplatte. Nicht gebaut: prune von einem zweiten Rechner bei Append-only-Ziel (im Kopf beschrieben), S3-Beispiel mit Object Lock.
**Beleg:** `sh zweite-kopie-ausser-haus-restic.test.sh` mit restic 0.16.4 (Ubuntu 24.04) und lokalem Repository: ohne Repository Abbruch + down ohne angelegtes Repo, zwei Läufe → 2 Schnappschüsse + up, Wiederherstellung per diff identisch, falsches Passwort → Abbruch + down; shellcheck ohne Meldungen. Nicht mit S3/B2/SFTP, nicht auf einem Pi.

## 2026-12-07 — feat(integrationen): Termine per CalDAV in den Kundenkalender
**Was:** Neues Snippet `backend/bots-integrationen/termine-in-kundenkalender-caldav` für das geplante Modul `kalender` (Termine, Erinnerungen): tsdav 2.5.2 (MIT) für PUT/REPORT, iCal-Text selbst gebaut statt weiterer Bibliothek. Nicht gebaut: Discovery über createDAVClient (Kalender-URL kommt aus der Config), Google-OAuth, Wiederholungen (RRULE), VTIMEZONE (bewusst nur UTC).
**Beleg:** `npx tsx` (Node 22.23) gegen einen HTTP-Fake mit PUT/REPORT: iCal escaped und gefaltet (jede Zeile ≤ 75 Byte, entfaltet unverändert), zweites Anlegen → 412 erkannt, Zeitraum liefert den Termin; `tsc --noEmit --strict` grün. Nicht gegen Nextcloud/iCloud/Google.

## 2026-12-07 — feat(betrieb): neue Basis-Images melden mit Diun
**Was:** Neues Snippet `devops/betrieb-monitoring/neue-images-melden-diun` (Compose, diun.yml, images.yml): File-Provider statt Docker-Socket, ntfy-Token über `tokenFile` aus `/run/secrets`, Minor-Versionen von Postgres 16 über `include_tags`. Nicht gebaut: automatisches Anheben des Basis-Images (bewusst Mensch + CI), Registry-Zugangsdaten (`regopts`).
**Beleg:** `docker compose config -q` ok, diun.yml und images.yml mit PyYAML 6 geparst und Felder geprüft; Template-Variablen laut docs/faq.md. Diun nicht gestartet (kein Docker-Daemon).

## 2026-12-07 — feat(deploy): Update in Wellen mit Signatur, Smoke-Test und Rollback
**Was:** Neues Snippet `devops/compose-deploy/update-signiert-mit-rollback` für das geplante Werkzeug `updates` (Lib einmal fixen, an alle verteilen): Welle = Liste von Slugs, erste rote Welle hält an. Watchtower bewusst nicht (archiviert am 17.12.2025, kennt weder Wellen noch Rollback). Nicht gebaut: Rollback von Migrationen (Regel im Kopf: nur abwärtskompatible Migrationen), Lizenz-Key-Abfrage für selbst gehostete Kunden, Security-/Voll-Kanal (zwei Digests, gleiche Mechanik).
**Beleg:** `bash update-signiert-mit-rollback.test.sh` (bash 5.2) mit Attrappen für docker/cosign/curl: Tag abgelehnt (Exit 2), unsigniert abgelehnt ohne Start (Exit 4), demo1 grün + demo2 rot → demo2 mit altem Image neu gestartet, Alarm, kunde unberührt (Exit 1), zweiter Lauf überspringt aktuelle Mandanten; shellcheck ohne Meldungen. Nicht mit echtem cosign/Registry/Docker.

## 2026-12-07 — feat(betrieb): Gatus-Konfiguration aus der Mandantenliste
**Was:** Neues Snippet `devops/betrieb-monitoring/statusseite-gatus-aus-mandantenliste`: Alternative zu Uptime Kuma, wenn Monitore nicht von Hand gepflegt werden sollen (myWebLib: viele Mandanten aus `clients/`). Slug/Domain werden geprüft, `$` im Titel als `$$`, `*` entfernt. Nicht gebaut: Push-Monitore für Backups (stehen bei Uptime Kuma), Einlesen direkt aus `clients/*/.env` (projektabhängig).
**Beleg:** `npx tsx` (Node 22.23): Ausgabe mit PyYAML 6 geparst, Namen/Gruppe/Bedingungen/Token-Platzhalter geprüft, ungültiger Slug und Domain mit Pfad werfen; `tsc --noEmit --strict` grün; `docker compose config -q` ok. Gatus nicht gestartet (kein Docker-Daemon).

## 2026-12-07 — feat(betrieb): Alarm aufs Handy über ntfy ohne Kundendaten
**Was:** Neues Snippet `devops/betrieb-monitoring/alarm-aufs-handy-ntfy` für Rollback-, Backup- und Missbrauchsmeldungen aus dem geplanten Modul `monitoring`. Titel nur ASCII aus festen Texten, Mandant nur als Slug, kein Inhalt in der Nachricht (sonst Auftragsverarbeitung). Image `binwiederhier/ntfy:v2` (Major-Tag laut .goreleaser.yml). Nicht gebaut: Web-Push/iOS-Upstream, Anhänge.
**Beleg:** `npx tsx` (Node 22.23) gegen lokalen HTTP-Fake: Header/Pfad/Body stimmen, zweite gleiche Meldung gesperrt, falsches Token → false, Freitext als Mandant wirft, Server weg → false ohne Absturz; `tsc --noEmit --strict` grün; `docker compose config -q` ok. Kein echter ntfy-Server (kein Docker-Daemon).

## 2026-12-07 — feat(queues-jobs): Queue und Cron ohne Redis mit pg-boss
**Was:** Neues Snippet `backend/queues-jobs/queue-und-cron-in-postgres-pg-boss` als Ersatz für BullMQ/Redis und @nestjs/schedule (myWebLib-Umbau: Stack pro Mandant = Postgres + App + Caddy). pg-boss 12.41.0 (MIT). Nicht gebaut: eigener Worker-Prozess (gehört in den Kernel), Partitionierung großer Queues.
**Beleg:** `npx tsx` gegen PostgreSQL 16 (Socket), Node 22.23: Doppel-Auftrag liefert `null`, Gegenprobe auf 'standard'-Queue erzeugt zwei Jobs, erster Versuch wirft nach dem INSERT → 2 Versuche, 1 Rechnung, Zeitplan mit Europe/Vienna eingetragen; `tsc --noEmit --strict` grün.

## 2026-12-07 — feat(frontend): Seiten-Editor für den Owner mit Puck
**Was:** Neues Snippet `frontend/bausteine-widgets/seiten-editor-puck` für das geplante Owner-Modul `studio`: Puck (@puckeditor/core 0.24.2, MIT) mit Hero/Textblock/Bild, Felder nur Token-Namen und Medienliste, `pruefeSeite()` lehnt fremde Block-Typen, fremde Felder, freie Bild-URLs und leeres alt ab. Nicht gebaut: Entwurf/Freigabe-Tabellen und Versionen (gehören ins Modul), Puck Cloud (gehostet, Daten blieben nicht beim Mandanten).
**Beleg:** `npx tsx` (react 19, Node 22.23): Render serverseitig → erwartetes HTML, 4 böse Fälle erkannt; `tsc --noEmit --strict` grün. Drag and drop im Browser nicht geprüft.

## 2026-12-07 — feat(db): Standort-Raster gegen Einkreisen
**Was:** Aus yb-java `mod-profile/.../db/profile/001.sql` (snap, guard_location, nearby) und `002.sql` (distance_between): Antwort auf die Grenze „Einkreisen an Stufengrenzen“ in `suche-ohne-privatsphaere-orakel`. contrib cube/earthdistance statt PostGIS. `snap`/`distance_step` als plpgsql statt SQL (nicht eingebettete SQL-Funktion war ~10× langsamer: nearby bei 400 Zeilen ~150 → ~8 ms). Der Trigger hält `location_changed_at` auch ohne Standortwechsel fest (im Original nur per Spaltenrecht). Nicht gebaut: Freigabe-/Sperr-/Altersfilter (Nachbar-Snippet bzw. Original), Art.-9-Felder, distance_between als eigener Port.
**Beleg:** postgres:17-alpine (17.12), Schema demo_geo: Zellgröße, Stufen 5/10, Radius filtert auf der Stufe; für 400 Viewer-Standorte sind zwei Ziele derselben Zelle immer gleich weit (bei > 3 verschiedenen Stufen); EXPLAIN nutzt den Index; 10-Minuten-Limit (SR030), Leeren + Neusetzen scheitert, Zeitstempel nicht zurückdrehbar, nach 11 Minuten erlaubt; .sql zweimal einspielbar.

## 2026-12-07 — feat(db): Audit-Trigger mit SECURITY DEFINER und Spaltenrechten
**Was:** Aus yb-java `kernel/src/main/resources/db/kernel/003.sql` und decisions.md (Settings-Audit): FORCE RLS auf beiden Tabellen, Policies `module = current_user`, `audit_insert TO CURRENT_USER`, BEFORE-Trigger stempelt `updated_by` aus `app.current_user_id`, `REVOKE EXECUTE … FROM PUBLIC`, `grant_settings_to(regrole)` für die Spaltenrechte. Nicht gebaut: Lesezugang zum Audit (Admin-Rolle), Cache/Settings-API.
**Beleg:** postgres:17-alpine (17.12) mit Rollen demo_audit_owner, demo_mod_a, demo_mod_b (danach gelöscht): Modul ändert `value` → Audit-Zeile, gleicher Wert → keine, `updated_by = 7` statt mitgeschicktem 999; 42501 bei key/module ändern, fremdes Modul, Audit lesen/schreiben, `LOCK TABLE … ACCESS EXCLUSIVE`, DELETE; `has_function_privilege` false, Trigger feuert trotzdem; ohne Owner-Policy scheitert das UPDATE an der RLS und rollt komplett zurück.

## 2026-12-07 — feat(db): Rechtstexte versioniert mit Einwilligung auf die Fassung
**Was:** Aus yb-java `mod-legal/.../db/legal/001.sql`, `002.sql`, `LegalImport.java` und decisions.md: documents mit UNIQUE (kind, lang, version) und sha256, Ein-Zeilen-Tabelle `id boolean PRIMARY KEY CHECK (id)`, consents nur zum Anhängen per Trigger, `record_consent` (alles oder nichts), `record_own_consent` (User aus `app.current_user_id`, nur art9_*). Import als SQL-Funktion statt Java, mit Normalisierung (CRLF → LF, Rand getrimmt). SECURITY DEFINER bekommt den search_path per DO-Block, weil das Schema erst beim Einspielen feststeht (im Kopf: im Projekt fest in CREATE FUNCTION). Nicht gebaut: Widerruf (offene Frage im Original), Aufbewahrungsfristen, Datei-Einlesen.
**Beleg:** postgres:17-alpine (17.12), Schema demo_legal: alle ASSERTs grün, .sql zweimal einspielbar. Zwei parallele Sitzungen: bei anderem Text wartet B und bekommt Version 2, bei gleichem Text dieselbe Version.

## 2026-12-07 — feat(lastschutz): Strikes mit eskalierender Sperre im SQL
**Was:** Aus yb-java `mod-security/.../db/security/002.sql` (ban, add_strike), `Policy.java` (Standardwerte 3/90/7) und decisions.md: `add_strike` und `ban` als plpgsql mit `pg_advisory_xact_lock(hashtextextended(...))` pro User, `GET DIAGNOSTICS` nach `ON CONFLICT DO NOTHING`, Upsert mit NULL = dauerhaft, eigene SQLSTATEs SK010–SK015. Nachbar `auto-sperre-nach-meldungen` verlinkt. Nicht gebaut: Fall-Protokoll (Verweis auf `append-only-tabelle-per-trigger`), Entsperren, Sitzungen beenden, `create_case`-Port.
**Beleg:** postgres:17-alpine (17.12), Schema demo_strikes: alle ASSERTs grün (Schwelle, gleitendes Fenster, Doppel-Strike, kürzere Sperre verkürzt nicht, Perma gewinnt, Owner/fremder Fall/unbekannt/Config); .sql zweimal einspielbar. Race-Test mit zwei Sitzungen: mit Lock wartet B und sperrt, mit No-op-Lock keine Sperre.

## 2026-12-07 — feat(auth): Neues Gerät per Mail bestätigen
**Was:** Aus yb-java (`mod-auth/.../Login.java`, `SessionResolver.java`, `Cookies.java`, `db/auth/001–003.sql`, docs/decisions.md) als Funktionen device_for_login, issue_device_token, confirm_device (DV001/DV002/YB001), start_session (YB001–YB003, Eviction nach ältestem last_seen_at, nie das aktuelle Gerät) und touch_session (`least(now()+30 Tage, created_at+90 Tage)`, höchstens alle 5 min). Abweichung: start_session setzt `devices.last_seen_at` selbst. `DeviceCookies.java`: `__Host-`-Namen, Cookie-Flags, nur Token-Form lesen, Bestätigung mit MessageDigest.isEqual. Nicht gebaut: Aufräum-Job für unbestätigte Geräte, Mailversand, Spalten-Grants, Login-Limit (siehe `login-limit-ohne-aussperren`).
**Beleg:** .sql + .demo.sql im Schema demo_device grün (postgres:17-alpine, 17.12, ohne Ports); mit umgedrehter Eviction-Reihenfolge und ohne 90-Tage-Deckel schlägt die Demo fehl. Paralleltest von Hand (zwei psql-Sitzungen mit pg_sleep): 2 Geräte mit Session, ohne FOR UPDATE 3. `java -ea DeviceCookies.java` grün (OpenJDK 25.0.5.1).

## 2026-12-07 — feat(auth): Passwort-Reset ohne Konto-Enumeration
**Was:** Aus yb-java (`mod-auth/.../Reset.java`, `Tokens.java`, `db/auth/001–003.sql`, docs/decisions.md). Einlöse-Schritte als Funktionen `reset_token_open` und `confirm_reset` (SQLSTATE RT001, rollt auch used_at zurück) in der .sql; Token-Form und Hash in `ResetTokens.java`; Anfrage und Job (kein Lookup, AES-GCM mit Job-Id als AAD, Giftjob wird verworfen, Mail-Limit wird freigegeben) in `ResetRequest.java`. SQL plus Java statt alles im Speicher, weil atomares UPDATE und Rollback nur in Postgres echt prüfbar sind. Nicht gebaut: Rate-Limit pro IP (siehe `login-limit-ohne-aussperren`), Leak-Check (siehe `passwort-gegen-leaks-pruefen-hibp`), echter Scheduler und Mailversand.
**Beleg:** .sql + .demo.sql im Schema demo_reset grün (postgres:17-alpine, 17.12, ohne Ports); ohne Schema bricht die Sperre ab, zweimal einspielbar. `java -ea ResetTokens.java` und `java -ea ResetRequest.java` grün (OpenJDK 25.0.5.1; ResetRequest lädt ResetTokens aus dem Ordner mit, braucht Java 22+).

## 2026-12-07 — feat(auth): Login-Limit ohne Aussperren
**Was:** Aus yb-java (`mod-auth/.../Login.java`, `Limiter.java`, `Passwords.java`, docs/decisions.md): feste Zeitfenster per ConcurrentHashMap.compute statt Caffeine, PBKDF2 aus dem JDK als Platzhalter für Argon2id, Semaphore mit tryAcquire(250 ms), sonst 503. Abweichung: ein 503 gibt die Reservierung zurück (in yb-java bleibt sie stehen; wer Überlast erzeugt, könnte dort ein Konto sperren). Nicht gebaut: echtes Argon2 (password4j), verteilte Limits (Redis), Geräteverwaltung (siehe `neues-geraet-per-mail-bestaetigen`).
**Beleg:** `java -ea LoginLimiter.java` (OpenJDK 25.0.5.1, fünf Läufe) grün: Erfolge zählen nicht, Sperre nach 5 Fehlversuchen, Inhaberin mit Gerät kommt durch, Zeitfenster läuft ab, Unbekannte kosten einen Hash, IP-Limit pro /64 auch mit Gerät, own:-Limit getrennt, 20 parallele Fehlversuche → genau 5 × 401 und 15 × 429 bei 5 Hashes, 503 zählt nicht. Mutation (Reservierung erst nach dem Hash) lässt die Demo fehlschlagen.

## 2026-12-07 — feat(echtzeit): Gelesen, Tippen, Online nur gegenseitig
**Was:** Aus yb-java (`mod-chat/.../ChatLive.java` read/typing/presence, `ChatPresence.java`, `ChatRoutes.java`, `db/chat/001.sql` mark_read, `003.sql` peer_flags): JDK-only, ConcurrentHashMap mit Ablaufzeit und atomarem compute statt Caffeine, injizierbare Uhr, DB als Attrappe. UUID-Vergleich vorzeichenlos wie Postgres (Long.compareUnsigned), im Kopf als Falle. mark_read/peer_flags als .sql mit Demo, der Kürze halber mit p_me-Parameter statt SECURITY DEFINER und Sitzungs-User. Fallstrick: in PL/pgSQL sieht eine Unterabfrage im selben ASSERT die Änderung einer VOLATILE-Funktion noch nicht → getrennte ASSERTs. Nicht gebaut: WebSocket-Transport, Block-Prüfung, Einstellungsseite, Größenbegrenzung der Maps.
**Beleg:** `java -ea ReadTypingPresence.java` (JDK 25.0.5) grün; SQL-Demo in postgres:17 (17.12) per psql -v ON_ERROR_STOP=1 grün (Marke geht nie zurück, „getroffen“ ohne Fortschritt, fremde Nachricht nicht getroffen, uuid mit Höchstbit größer, peer_flags ohne Zeile alles an), Schema-Sperre bricht in public ab.

## 2026-12-07 — feat(architektur): Plugin-Module per ServiceLoader mit deterministischer Startreihenfolge
**Was:** Aus yb-java (`kernel/.../module/ModuleLoader.java`, `Module.java`, `ModuleLoaderTest.java`, `Kernel.java` ServiceLoader.load, `arch/ModuleDependencyRulesTest.java`): Namensregeln, unbekannte requires/uses, Kahn mit alphabetischem Tie-Break, Zyklus-Meldung ohne die nur blockierten Module. Zweite Datei ModuleBoundariesCheck: Abhängigkeiten aus POM-Strings ohne dependencyManagement/Plugins/exclusions, mit Profilen. Nicht gebaut: dbPorts/dbUses, JUnit-Hülle über echte mod-*-Ordner (im Kopf), Regel „ports nur test-Abhängigkeiten“ (im Kopf).
**Beleg:** `java -ea ModuleLoader.java` (12 Prüfungen, u. a. Zyklus aa↔bb mit cc/dd dahinter → Meldung „aa, bb“) und `java -ea ModuleBoundariesCheck.java` (direkte, Profil-, Management-, Plugin-, Exclusion-Fälle, XXE-DOCTYPE abgelehnt), JDK 25.0.5.

## 2026-12-07 — feat(queues-jobs): Job in derselben Transaktion einplanen
**Was:** Aus yb-java (`kernel/.../jobs/TxDataSource.java`, `Jobs.java` Savepoint, `events/Events.java`, `db/kernel/002.sql`; decisions.md „TxDataSource“, „scheduled_tasks mit RLS“): ThreadLocal-tx, Proxy um Connection (close no-op, commit/rollback()/setAutoCommit gesperrt, rollback(Savepoint) erlaubt), schedule() mit Savepoint, RLS `split_part(task_name,'.',1) = current_user`. Ein kleiner Stellvertreter ersetzt db-scheduler (SELECT, INSERT, close() wie scheduleIfNotExists). Nachbarn `mail-outbox-skip-locked` und `job-runner-registry-advisory-lock` verlinkt. Nicht gebaut: echte db-scheduler-Anbindung (keine neue Abhängigkeit), Ausführungsseite.
**Beleg:** `java -ea -cp postgresql-42.7.15.jar TxDataSource.java jdbc:postgresql://…/demo_jobs` (JDK 25.0.5, PostgreSQL 17.12) zweimal grün als Nicht-Superuser-Rolle: Rollback → weder Bestellung noch Job; Commit → beide; commit/rollback/setAutoCommit über den Proxy werfen; fremdes Präfix → 42501, Bestellung trotzdem committet (Savepoint); fremder Job per RLS unsichtbar.

## 2026-12-07 — feat(db): Migrator mit Schema und Login-Rolle pro Modul
**Was:** Aus yb-java (`kernel/.../db/Migrator.java`, `ModulePasswords.java`, `Ident.java`, `MigratorTest.java`; decisions.md „Login-Rolle und Pool pro Modul“, „Modul-Passwörter per HMAC“, „NNN.sql“, „Advisory-Lock“): NNN.sql per getResourceAsStream bis zur Lücke, erste Zeile „-- Beschreibung“, eine tx pro Datei mit SET LOCAL search_path, SHA-256 gespeichert, Rolle LOGIN NOINHERIT mit HMAC-Passwort (bei jedem Start neu gesetzt), privilegierte Rolle abgelehnt, Bezeichner geprüft und gequotet. Im Kopf: Passwort-Literal steht bei log_statement=ddl im Log, Alternative PGConnection.alterUserPassword. Nachbar `migrations-runner-sql-dateien` verlinkt. Nicht gebaut: Kernel-GRANTs, Port-Abgleich, Test mit zwei parallelen Läufen.
**Beleg:** `java -ea -cp postgresql-42.7.15.jar ModuleMigrator.java jdbc:postgresql://…/demo_migrator` (JDK 25.0.5, PostgreSQL 17.12, pgjdbc 42.7.15) zweimal grün: zwei Module migriert, zweiter Lauf ändert nichts, Rolle shop bekommt 42501 auf blog.posts, geänderte/fehlende Datei → Abbruch, kaputte Datei → nichts eingetragen, CREATEROLE-Rolle abgelehnt, „public“ reserviert; gegen DB „postgres“ bricht die Demo-Sperre ab.

## 2026-12-07 — feat(db): Upload-Budget und Tageslimit unter Advisory-Lock
**Was:** Aus yb-java `mod-media/.../db/media/001.sql`, `002.sql` (reserve, chat_daily) und `MediaUploads.java` (store, precheck): reserve() mit Advisory-Lock pro Nutzer, Byte-Budget für profile, Tageszähler pro UTC-Tag für chat, Rückgabe als Text. Upload-Reihenfolge im Kopf. Nicht gebaut: kind/mime/expires_at und Aufbewahrung, SECURITY DEFINER mit festem search_path (nur Hinweis), Aufräumen alter Zählerzeilen.
**Beleg:** postgres:17-alpine (17.12) ohne Ports, Demo im Schema demo_upload grün: Budget voll, abgelehnte/gelöschte Dateien geben Budget frei, Tageslimit greift, löschen + neu hochladen bleibt gesperrt, voller Zähler von gestern sperrt heute nicht, Sperre bricht in public ab, Schema zweimal einspielbar. Zwei parallele psql-Sitzungen: B wartet am Lock und bekommt 'budget'; Gegenprobe ohne Lock: beide 'ok', 1200 von 1000 Bytes.

## 2026-12-07 — feat(uploads-medien): Magic Bytes für Foto, Audio und Video in Java
**Was:** Aus yb-java `MagicBytes.java`, `MagicBytesTest.java` und `MediaUploads.store` als vierte Variante: Typ aus gewünschter Art und den ersten 64 Bytes. JPEG, PNG, RIFF/WEBP (nicht WAVE), ID3 bzw. MP3-Frame-Sync, OggS, ftyp „M4A “ als Audio, Video-Brands als mp4/quicktime, EBML als WebM; HEIC/HEIF und AVIF abgelehnt. Kopf per SequenceInputStream zurück vor den Stream. Grenzen im Kopf: Polyglot-Dateien, schwacher Frame-Sync, EBML trifft auch .mkv. Nicht gebaut: Matroska-DocType-Prüfung, GIF/AVIF als erlaubte Typen.
**Beleg:** `java -ea MagicBytes.java` (OpenJDK 25.0.5): Prüfungen aus dem Original-Test plus Stream-Rundlauf. Echte Dateien aus ffmpeg 8.1.3 erkannt (jpg, png, webp, mp3, ogg, m4a, webm, mp4, mov), abgelehnt: wav als Foto, mp4 als Audio, m4a als Video, AVIF aus vips 8.18.3. HEIC nur mit nachgebauten Bytes (kein HEVC-Encoder lokal).

## 2026-12-07 — feat(uploads-medien): externe Programme sicher starten
**Was:** Aus yb-java `mod-media/.../Proc.java` und `MediaTranscoder.java` ohne Projekt-Ports: Argumentliste ohne Shell, stdin /dev/null, stdout/stderr in Temp-Dateien (64 KiB), env.clear() bis auf PATH/LANG/HOME (+VIPS_BLOCK_UNTRUSTED), Zeitlimit mit descendants() zuerst, FileFailed gegen EnvFailure (Exit 129–159), faire Semaphore. Rezeptur im Kopf: vipsheader-Loader-Whitelist, vipsthumbnail `[Q=..,keep=none]`, ffmpeg `-protocol_whitelist file -format_whitelist`, `-map_metadata -1` pro Stream, `-map_chapters -1`, `+bitexact`. Nicht gebaut: Gesamtfrist pro Job und Versuchszähler (nur im Kopf), Speicherlimit per prlimit/cgroups.
**Beleg:** `java -ea SafeProc.java medien` mit OpenJDK 25.0.5, vips 8.18.3, ffmpeg 8.1.3: Zeitlimit tötet auch das Kind (Gegenprobe ohne descendants: Kind lebt), `false` → Datei-Fehler, `kill -9 $$` und fehlendes Programm → Umgebungsfehler, `env` zeigt nur HOME/LANG/PATH/VIPS_BLOCK_UNTRUSTED, 200 000 Bytes auf 65 536 gekürzt, SVG von vipsheader abgelehnt, Titel- und Stream-Tags nach Umwandeln weg, concat-Liste als .mp4 ohne Whitelist gelesen, mit Whitelist abgelehnt.

## 2026-12-07 — feat(uploads): verwaiste Dateien per Storage-Journal aufräumen
**Was:** Aus yb-java `mod-media/.../MediaJournal.java`, `MediaCleanup.java`, `MediaUploads.java`, `MediaServing.java`, `db/media/004.sql`, decisions.md „Journal statt Listing“. Demo in-memory (Maps als DB mit Copy-on-Commit-tx, Set als Storage, das bei offener tx wirft), Absturzpunkte per Flag. SQL: `storage_journal` mit Key-CHECK und Index (attempts, created_at), `files` mit CHECK „rejected oder Schlüssel“, Schritt-Abfragen als Kommentar. Nicht gebaut: projektspezifische Aufräumschritte (expiredChat, stuckPending), JDBC-Anbindung, Scheduler.
**Beleg:** `java -ea StorageJournal.java` (OpenJDK 25.0.5.1) → ok: drei Absturzfälle nach > 1 Tag aufgeräumt, vorher nicht; Eintrag mit Zeile entfernt nur den Eintrag; nach 10 Fehlversuchen liegen gelassen mit WARN, gesunder Eintrag trotzdem aufgeräumt; Storage-I/O in tx wirft. Mutationsgegenprobe schlägt fehl. SQL zweimal in postgres:17-alpine (17.12) eingespielt, kommentierte Abfragen mit Testdaten in tx mit ROLLBACK, CHECKs lehnen `media/../x`, `chat/x` und pending ohne Schlüssel ab.

## 2026-12-07 — feat(db): Datei-Ablage mit Pfadschutz ohne Symlinks
**Was:** Aus yb-java `kernel/.../storage/LocalDiskStorage.java`, `Storage.java`, Tests LocalDiskStorage*Test.java und decisions.md „Storage: Pfad-Schutz“. Key-Whitelist mit Präfix `<modul>/`, `..`, `//`, `.` und `.tmp-*` abgelehnt; walk() prüft jede Komponente mit NOFOLLOW_LINKS; makeDirs legt einzeln mit 0700 an statt createDirectories; Temp → fsync → ATOMIC_MOVE; Größe beim Kopieren gezählt ohne `size + 1`. Restliches TOCTOU-Risiko im Kopf, Verweis auf `atomares-schreiben-temp-rename`. Nicht gebaut: contentType, getrennte 404 bei ELOOP, S3-Backend.
**Beleg:** `java -ea SafeDiskStorage.java` (OpenJDK 25.0.5.1, Linux) → ok: Roundtrip, Rechte 0700, fremdes Präfix/`..`/Temp-Segment abgelehnt, Symlink im Zwischenverzeichnis bei get/put/delete abgelehnt (Datei draußen unverändert), Symlink als Ziel nicht durchgeschrieben, zu große/kleine Eingabe (auch Long.MAX_VALUE) lässt altes Ziel und keine Temp-Reste. Gegenprobe mit zwei Mutationen schlägt fehl.

## 2026-12-07 — feat(auth): Feldverschlüsselung in Java mit Zeilen-AAD, Key-Rotation und UUIDv7
**Was:** Aus yb-java (`kernel/.../crypto/FieldCrypto.java`, `SearchHash.java`, `Crypto.java`, `mod-chat/.../Uuid7.java`, `CryptoTest.java`, decisions.md „Feldverschlüsselung: AES-256-GCM mit AAD und Key-ID-Byte“) als Variante im bestehenden Ordner. Format `[keyId][Nonce 12][CT+Tag]`, leere AAD wirft, AAD enthält die Zeilen-Id (schließt die Grenze „kein gebundener Kontext“ der TS-Fassung). Rotation über `CRYPTO_KEYS=1:<b64>,2:<b64>` und `CRYPTO_ACTIVE` plus `needsReencrypt()`. Such-HMAC mit eigenem Key und Längenpräfix vor dem Kontext; Such-Key gleich Krypto-Key ist Startfehler. UUIDv7 streng monoton (12-Bit-Zähler, Uhr darf zurücklaufen). Nicht gebaut: Neu-Verschlüsselungs-Job über die DB (steht in der Django-Fassung), Monotonie über mehrere JVMs.
**Beleg:** `java -ea FieldCrypto.java` (OpenJDK 25.0.5.1) → ok: Roundtrip, Kopie in andere Zeile wirft, gekipptes Bit wirft, unbekannte Key-ID wirft, Rotation in beide Richtungen, Such-Hash `"a"+"bc"` ≠ `"ab"+"c"`, fünf Konfigurationsfehler ohne Key in der Meldung, 5000 Ids mit 10 s zurückgesprungener Uhr streng steigend. Gegenprobe mit zwei Mutationen schlägt fehl.

## 2026-12-07 — feat(http-server): HTTP-Range-Anfragen mit 206 und 416
**Was:** Aus yb-java `mod-media/.../MediaServing.java` (parseRange, parseId, serve) ohne Javalin, Postgres und Rechteprüfung; Dateien im Speicher, eine Datei ohne Inhalt zeigt die saubere 404. Nicht gebaut: multipart/byteranges (mehrere Bereiche → ganzer Inhalt, erlaubt RFC 9110), If-Range/ETag (im Kopf als Grenze), HEAD.
**Beleg:** `java -ea RangeRequests.java` (JDK 25.0.5.1) → ok. 17 Asserts auf die reine Funktion (Überlauf, `-0`, leere Datei, `+1-2`); gegen den eigenen Server per HttpClient: 200, 206 für 100-199 / 990- / -5 mit richtigem Content-Range, 416 mit `bytes */1000`, mehrere Bereiche 200, `1-1-1-1-1` 404, fehlende Datei 404.

## 2026-12-07 — feat(http-server): Client-IP hinter vertrauten Proxys
**Was:** Aus yb-java (`kernel/.../http/TrustedProxies.java`, `Http.clientIp`, `docs/decisions.md`) ohne Javalin und Servlet: `clientIp(remoteAddr, xffHeaders, TrustedProxies)`, Proxy-Liste aus IPs und CIDRs. /0, zu langes Präfix und IPv4-mapped mit Präfix scheitern beim Laden; Zone am Peer wird abgeschnitten, Eintrag mit Port gilt als kaputt. Nicht gebaut: Header `Forwarded` (RFC 7239), Laden der Proxy-Liste aus einer Config.
**Beleg:** `java -ea ClientIp.java` (JDK 25.0.5.1) → ok. Asserts: gefälschter linker XFF-Eintrag, mehrere Header-Zeilen, Junk, leere Einträge, Port, IPv6-Normalisierung, IPv4-mapped, Zone am Peer, strenger Parser (localhost, 01.2.3.4, 1::2::3, [::1]), abgelehnte Proxy-Einträge.

## 2026-12-03 — feat(frontend): JSON-LD LocalBusiness und Kontaktbox aus einer Quelle
**Was:** Aus myWebLib (`seo.ts` localBusinessJsonLd, `business.ts` contactPairs/dayRange, Typ `Business`): eine Quelle für JSON-LD und sichtbare Kontaktzeilen, Unterart per `type`, `<` als \\u003c. Nicht gebaut: priceRange/servesCuisine/menu (gibt es in myWebLib, hier weggelassen für Kürze), englische Tagesnamen.
**Beleg:** `node` (8 Asserts, ausgegebenes JSON mit Python geparst) und `tsc --strict` grün. Nicht im Rich-Results-Test (braucht öffentliche URL).

## 2026-12-03 — feat(frontend): Bildvarianten mit sharp und srcset
**Was:** Aus myWebLib `skeletons/s2-product/web/images.ts` + `render.ts` ohne Vite: `bildVarianten()` schreibt WebP-Varianten ins Ziel, `imgAttribute()` baut srcset/sizes/width/height. Nicht gebaut: AVIF (langsamer zu erzeugen), Vite-Plugin-Hülle (steht in myWebLib).
**Beleg:** `node` mit sharp 0.35.5: 1600er Foto → 640/960, 800er → nur 640, Quellordner unverändert, Attribut-String exakt, SVG übersprungen; `tsc --strict` grün.

## 2026-12-03 — feat(testing): Barrierefreiheit mit axe-core über Playwright prüfen
**Was:** Aus myWebLib `webLab/smoke/smoke.mjs --a11y`: eigener Kontext je Route, scrollen, `withTags(wcag2a/aa, wcag21a/aa)`, Verstöße als eine Zeile je Regel, Exit 1. Demo mit kaputter und reparierter Seite. `CHROME_PATH` für ein vorhandenes Chromium. Lizenz: @axe-core/playwright MPL-2.0, freigegebene Ausnahme (AGENTS.md).
**Beleg:** Playwright 1.65.2 + @axe-core/playwright 4.14.1: kaputt → button-name, color-contrast, html-has-lang, image-alt; repariert → 0, Exit 0.

## 2026-12-03 — feat(frontend): Kontrast der Farb-Tokens nach WCAG prüfen
**Was:** Aus myWebLib `packages/core/src/contrast.ts`: Luminanz/Kontrast nach WCAG 2.1, Paare mit eigenem Mindestwert (4,5:1 normal, 3:1 große Schrift), Nicht-Hex wird übersprungen. Nicht gebaut: APCA (WCAG 3, noch Entwurf), Farbvorschläge.
**Beleg:** `node` (Schwarz/Weiß 21:1, #767676 auf Weiß 4,54:1, #777 knapp darunter; 2 schwache Paare gefunden) und `tsc --strict` grün.

## 2026-12-03 — feat(auth): ersten Owner nur mit Setup-Token anlegen
**Was:** Aus myWebLib S4 (`setup.controller.ts`, NestJS + Redis) ohne Framework: `setupTokenOk()` mit timingSafeEqual über SHA-256, Zähler pro IP (hier Map, mehrere Instanzen: Redis INCR), nach dem ersten Owner zu. Nicht gebaut: Ablauf des Tokens (nach dem Setup ist /setup ohnehin zu).
**Beleg:** `node` (6 Asserts über echtes HTTP) und `tsc --strict` grün.

## 2026-12-03 — feat(frontend): vier weitere Sicherheits-Header (COOP, CORP, Origin-Agent-Cluster, X-Permitted-Cross-Domain-Policies)
**Was:** Aus myWebLib (`skeletons/s2-product/nginx.conf`, Abgleich mit den Standard-Headern von helmet 8.1.0, MIT) in `csp-und-sicherheits-header` übernommen, nginx und Next. Im `/assets/`-Block wiederholt (add_header ersetzt die oberen). Hinweis: CORP same-origin verhindert, dass fremde Seiten Bilder per `<img>` einbinden. Nicht übernommen: X-XSS-Protection (nicht setzen), X-Download-Options (nur alter IE), HSTS (endet am Proxy).
**Beleg:** nginx 1.24 lokal: `nginx -t` ok, `/`, `/gibtsnicht` (404), `/assets/x.js` je 8 Header. Next-Variante `tsc --strict` gegen next 16.4.6.

## 2026-12-03 — docs(frontend): security.txt-Kontakt = Dienstleister
**Was:** Wie myWebLib #42: `Contact` ist die Adresse des Dienstleisters, nicht des Kunden (Meldungen zuerst an ihn, er gibt sie weiter). Route-Beispiel nimmt `SECURITY_EMAIL` aus der Umgebung.
**Beleg:** `node security-txt.ts` und `tsc --strict` grün.

## 2026-12-03 — feat(frontend): security.txt (RFC 9116)
**Was:** Neues Snippet `frontend/build-auslieferung/security-txt` aus myWebLib (PR #40): `securityTxt(email)` baut Contact/Expires/Preferred-Languages, Expires = heute + 180 Tage, ohne echte Adresse `null` (Route → 404). Next-Route und statische Variante im Kopf. Nicht gebaut: `Canonical`, PGP-Signatur (`Encryption`), beides optional.
**Beleg:** `node security-txt.ts` (3 Asserts) und `tsc --strict` grün.

## 2026-12-03 — feat(http-server): Download-Dateinamen sicher setzen
**Was:** Neues Snippet `backend/http-server/download-dateiname-sicher`: `Content-Disposition` über `create()` aus content-disposition 3 (jshttp, MIT) statt Template-String, vorher `path.basename()` (Version 3 entfernt Pfade nicht mehr selbst). Fremde Uploads immer `attachment` + nosniff + `CSP: sandbox`. Nicht gebaut: eigener RFC-8187-Encoder (die Bibliothek ist klein und steckt ohnehin in Express).
**Beleg:** `node` (Node 22.23, express 5.3.0, content-disposition 3.1.0): Template-String gibt bei „Łódź Bericht.pdf“ und CRLF 500 (ERR_INVALID_CHAR), Bibliothek 200 mit gültigem Header, kein eingeschleuster Set-Cookie. `tsc --strict` ohne Fehler.

## 2026-12-03 — docs: zwei Fallen aus myWebLib nachgetragen
**Was:** `devops/git-ci/ci-github-actions-mit-diensten`: PostGIS-Image legt in POSTGRES_DB schon Erweiterungen und Schema "tiger" an, eine Baseline mit eigenem `CREATE SCHEMA tiger` bricht ab → eigene DB aus template1 (aus einem echten CI-Lauf). `frontend/build-auslieferung/seo-metadaten-jsonld-sitemap`: robots.txt als Erlaubnisliste, damit private Pfade nicht in der öffentlichen Sperrliste stehen.
**Beleg:** myWebLib PR #37 (CI-Log: „schema "tiger" already exists“, danach mit eigener DB 15/15) und PR #38 (`next dev`, robots.txt-Ausgabe).

## 2026-12-03 — feat(db): typeorm-where-null-pruefen
**Was:** Neues Snippet `db/migrationen/typeorm-where-null-pruefen` (Node + TypeScript-Compiler-API): findet where-Werte, die laut Typ null/undefined/any sein können, als Vorbereitung auf typeorm 1.x. Aus dem Upgrade von myWebLib S4.
**Beleg:** an myWebLib S4 (180 Aufrufe → 2 Funde, einer echt: Stripe-Webhook-Update mit `any`-ID) und S3 (3 Aufrufe, 0 Funde).

## 2026-12-03 — fix(devops): Images ohne Security-Support und `latest` in Snippets ersetzt
**Was:** Ergebnis von `/sec scan` (Report `update.logs/2026-12-03/StuffToResuse.md`). `nginx:1.27-alpine` (Security-Support seit 24.06.2025 vorbei) in betriebs-gate-bind-addr und beiden Lasttest-Snippets → `nginx:1.30.8-alpine` (stabile Linie); `nginx:alpine` (ohne Version) in routenklassen-schotten → `nginx:1.30.8-alpine`; `alpine:3.20` (Support seit 01.04.2026 vorbei) im Backup-Sidecar → `alpine:3.24.4`; `umami:latest` → `umami:3.5.1` (Umami veröffentlicht x.y.z-Tags, laut `.github/workflows/cd.yml` im Release v3.5.1).
**Beleg:** Support-Daten von endoflife.date (nginx, alpine-linux); Tags aus docker-library/official-images `library/nginx`, `library/alpine`. `resolve` im upstream braucht nginx ≥ 1.27.3, 1.30.8 erfüllt das. Nicht geändert: `minio:latest` im Lasttest (dort steht schon „festen Tag eintragen“), `example/backend:latest` (Platzhalter).

## 2026-12-03 — feat(auth): Passkeys (WebAuthn) mit @simplewebauthn
**Was:** Neues Snippet `backend/auth/passkeys-webauthn-simplewebauthn`: Demo-Server (node:http, Session-Cookie, Speicher im RAM) mit registrieren, anmelden ohne Namen, abmelden; Browser-Seite ohne Inline-Skript (CSP script-src 'self'). Fallen im Kopf: Challenge einmalig, rpID/Origin, zufällige Benutzer-ID, Zähler, Rückweg ins Konto. Prüfskript `.pruefen.mjs` mit virtuellem CTAP2-Authenticator über das Chrome-DevTools-Protokoll. @simplewebauthn/server 14.1.0 und /browser 14.0.0, beide MIT.
**Beleg:** Prüfskript gegen Chrome for Testing 158 headless: registrieren → abmelden → anmelden, `/me` zeigt den Nutzer; dieselbe Antwort ein zweites Mal → 400. `tsc --strict` ohne Fehler.

## 2026-12-03 — feat(backend): Webhooks signieren/prüfen (Standard Webhooks), Abmelden mit einem Klick (RFC 8058)
**Was:** Zwei neue Snippets. `backend/http-server/webhooks-signieren-und-pruefen`: Signatur nach der Spezifikation Standard Webhooks (Apache-2.0; JS-Bibliothek `standardwebhooks` MIT), eigener Code ohne Abhängigkeit, mit Zeitfenster 5 min, Schlüsselwechsel und rohem Body. `backend/mail-dokumente/abmelden-mit-einem-klick-rfc8058`: List-Unsubscribe-Header, HMAC-URL, POST meldet ab, GET nicht; Fallen DKIM, keine Weiterleitung, keine Cookies/CSRF (RFC 8058, Google-Absenderrichtlinien).
**Beleg:** beide mit `node` und `tsc --strict` geprüft; Webhooks zusätzlich in beide Richtungen gegen `standardwebhooks` 1.0.0. Details im Kopf.

## 2026-12-03 — feat(devops): Sicherungen prüfen, melden, abholen, probehalber einspielen; nginx-404
**Was:** Aus myWebLib übernommen (eigener Code): `backup-gpg-passphrase-fd` liest jede Sicherung vor dem Umbenennen ganz zurück (`pg_restore -f /dev/null`, `tar -tzf`) und meldet optional an Uptime Kuma (up nach Erfolg, down über EXIT-Trap); Kopfzeile zu dash korrigiert (pipefail erst ab Debian-Paket 0.5.12-7, nicht „≥ 0.5.11“). Neu: `sicherung-abholen-rrsync` (Pull per rsync, Schlüssel auf `rrsync -ro` beschränkt, Hinweis CVE-2026-53783: Server-rsync ≥ 3.5.0), `probe-wiederherstellung-docker` (Wegwerf-Container, Daten im RAM, Tabellen zählen), `nginx-eigene-404-seite` (error_page, Header mit always, keine Soft-404). rsync/rrsync (GPL-3) nur als Programm aufgerufen, von Saos freigegeben.
**Beleg:** Backup-Demo (bash als sh) inkl. kaputter Probe grün, Kuma-Attrappe bekommt down/up; Abholen gegen lokales sshd + rrsync; Probe-Wiederherstellung mit Docker-Attrappe (18 Tabellen); nginx-Datei mit `nginx -t` und curl. Details im Kopf jeder Datei.

## 2026-12-03 — fix: tsc-Prüfbefehl in fünf Snippet-Köpfen
**Was:** Fünf Köpfe nannten `tsc … --module nodenext`; die Dateien nutzen `await` auf oberster Ebene, das scheitert so mit TS1309 (ohne `"type": "module"` daneben). Befehl auf `--module esnext --moduleResolution bundler` geändert und mit Datum vermerkt: httponly-session-cookie, scrypt-passwort-hash-ohne-abhaengigkeit, terminal-spinner-tty-bewusst, eingabe-pruefen-in-schleife, konsolenmenue-befehlsverteiler.
**Beleg:** alle 16 Köpfe mit `nodenext` einzeln mit ihrem Befehl geprüft: 9 ohne Fehler, 2 nennen den Haken schon selbst (cpp-threads-ohne-locks, scheduler-mit-zwei-limits), 5 mit TS1309; diese 5 mit dem neuen Befehl 0 Fehler.

## 2026-12-02 — feat(devops): Uptime Kuma und Umami als Compose-Snippets
**Was:** Rest aus dem Open-Source-Abgleich (nur MIT): `devops/betrieb-monitoring/uptime-monitoring-uptime-kuma` (Image `louislam/uptime-kuma:2`, Daten in `/app/data`, Port nur lokal, Hinweise: zweiter Server, kein NFS, kein Docker-Socket, Push-Monitor fürs Backup) und `devops/compose-deploy/statistik-ohne-cookies-umami` (Umami + Postgres 16.16, `APP_SECRET`/`DB_PASSWORD` als Pflicht, `TRACKER_SCRIPT_NAME`, Skript-Tag und CSP-Einträge als .html). Fakten aus README/Wiki von Uptime Kuma und docs.umami.is. Beleg: `docker compose config -q` grün, ohne Pflichtwerte Abbruch mit Meldung.
**Nicht gebaut / nicht geprüft:** Container nicht gestartet (Registry in der Prüfumgebung gesperrt). Umami-Image auf `latest` wie in der offiziellen Datei, Pinnen steht als Fallstrick drin. Abgleich der CSRF-Snippets mit Hono (MIT, `csrf`-Middleware): kein Änderungsbedarf, `formular-csrf-trotz-samesite` prüft schon Sec-Fetch-Site und Origin, und zwar unabhängig vom Content-Type (Honos Lücke vor 4.13.16 lag genau in der Content-Type-Erkennung).

## 2026-12-02 — feat(frontend): fremdes HTML nur bereinigt einfügen (DOMPurify)
**Was:** Lücke aus dem Abgleich mit Open-Source-Quellen: kein Baustein für das Anzeigen von Nutzer-HTML. `frontend/bausteine-widgets/nutzer-html-bereinigen-dompurify`: `createHtmlCleaner(window)` mit eigener Instanz, enger Erlaubnisliste und Link-Hook. DOMPurify ist MPL-2.0 OR Apache-2.0, genutzt unter Apache-2.0 (Lizenzregel in AGENTS.md). Beleg: `node …ts` mit jsdom gibt 'ok' (erlaubtes HTML bleibt, 10 XSS-Muster ohne ausführbaren Rest), `tsc --noEmit --strict` mit lib dom ohne Fehler; dompurify 3.5.1, jsdom 31.0.1.
**Nicht gebaut:** Nicht in myWebLib/web-kit übernommen: keine Vorlage zeigt derzeit fremdes HTML an (alles wird escaped), erst bei Bedarf. Keine Bilder/Überschriften erlaubt, kein Markdown-Parser, kein Lauf im echten Browser.

## 2026-12-02 — feat(auth): Passwort gegen bekannte Datenlecks prüfen (HIBP)
**Was:** Lücke aus dem Abgleich mit Open-Source-Quellen: kein Snippet prüfte Passwörter gegen Leaks. `backend/auth/passwort-gegen-leaks-pruefen-hibp`: `pwnedCount()` schickt nur das 5-Zeichen-Präfix des SHA-1 an `api.pwnedpasswords.com/range/`, mit `Add-Padding: true` und Timeout; `checkNewPassword()` für die Registrierung. Eigene Umsetzung nach der API-Doku, kein fremder Code. Beleg: `node …ts` gibt 'ok' (Fake-Server: Treffer, kein Treffer, nur Präfixe gesendet, 503, Timeout), `tsc --noEmit --strict --module esnext --moduleResolution bundler` ohne Fehler.
**Nicht gebaut:** Kein Lauf gegen die echte API (Sandbox ohne Netz, `SNIPPET_LIVE=1` dafür vorgesehen); kein NTLM-Modus; kein Cache der Präfix-Antworten. Fail-open ist bewusst: ein Ausfall des Fremddienstes blockiert keine Registrierung.

## 2026-12-02 — docs(agents): Lizenzregel für fremde Quellen
**Was:** neue `AGENTS.md` (gab es noch nicht): fremder Code, Abhängigkeiten und Texte nur aus Apache-2.0, MIT, BSD, ISC; Copyleft (GPL, AGPL, LGPL, MPL, CC BY-SA) nur nach Rückfrage. Grund: Kunden besitzen am Ende alles, Copyleft kann das verhindern. Freigegeben: `@axe-core/playwright` (MPL-2.0, nur Test) und OWASP Cheat Sheets (CC BY-SA 4.0, nur lesen/verlinken).
**Nicht gebaut:** keine automatische Lizenzprüfung der Abhängigkeiten.

## 2026-12-01 — feat(frontend): kopf-und-fussleiste-klebend
**Was:** Neuer Eintrag unter navigation-scroll: klassische Kopf- und Fußleiste, beide immer sichtbar, nur CSS (`position: sticky`, Footer als letztes Kind der Seitenhülle, daher kein padding-bottom-Trick). Herkunft kev.dev pages/me (`.me-bar`); dort fixed und in der Seitenmitte ausgeblendet (bars.ts), das deckt rand-leisten-header-footer schon ab. Fehlte bisher: die immer sichtbare Form mit Footer (sticky-header-safe-area-gestapelt hat nur den Header). Gebraucht für myWebLib (S1, `page.bars`). Beleg: Playwright 1.57 bei 1280x800 und 390x844 (Leisten in der Mitte oben/unten, letzter Block am Ende über dem Footer, Sprungziel nicht verdeckt, kein waagrechtes Scrollen, keine Konsolenfehler). Dabei gefunden: ohne `box-sizing: border-box` liegt ein Sprungziel 1 px unter dem Header (Rand zählt nicht zur Höhe).
**Nicht gebaut:** Kein Ausblenden beim Scrollen (gibt es als rand-leisten-*), kein Burger-Menü (burger-menue-data-attribut), keine .ts-Datei, weil kein Skript nötig ist.

## 2026-11-27 — feat(llm): lokales RAG-Notebook - Suche, Kontext, Messung, llama-server-Flags
**Was:** Was beim Bau von LocalAI (lokales "Frag dein Repo" mit llama.cpp + Gemma 4 E4B) funktioniert hat: neuer Bereich `llm/suche-rag/` (BM25 für de/en mit Komposita, Kontext packen + Zitate prüfen), `llm/benchmarks/suche-messen-statt-raten` (54 % → 87 % richtige Datei im Kontext, Embeddings ohne Gewinn), `llm/lokaler-betrieb/llama-server-auf-16gb-laptop` (`--cache-ram 0` u. a.), `backend/http-server/lokale-web-ui-loopback-absichern`, `tools/cli-terminal/python-cli-ueberall-aufrufbar-windows`. Die vier `.py` laufen mit `python <datei>`.
**Nicht gebaut:** Kein Embedding-Snippet (gemessen ohne Gewinn); Fragenset bleibt privat; Notebook-Web-UI selbst nicht übernommen, nur ihre Absicherung.

## 2026-11-25 — docs(snippets): Geprüft-Hinweise nach echtem Lauf aktualisiert
**Was:** Audit S-db-21, S-te-12 und die 6 OFFEN-BUILDLOG-Snippets: Die Hinweise 'Geprüft: nein', 'nicht gelaufen', 'nur config' sind jetzt der echte Stand vom 2026-11-25 (Wegwerf-Container ohne veröffentlichte Ports, danach entfernt). PostGIS-Umkreissuche (umkreis/score, je .sql und .ts) gegen postgis/postgis:16-3.4-alpine: alle Prüfungen bestanden, der Platzhalter-Hinweis entfällt. atomares-schreiben-temp-rename (.cs) mit dotnet 8: 'ok'. migrations-runner-sql-dateien (Dockerfile): beide Ziele bauen, zwei parallele app-Container gegen das db-Image ('applied: 001_a.sql, 002_b.sql' / 'up to date'). junit5-grundgeruest (.cs) mit xunit: 8 Tests grün. Die sechs: rls-set-local-pinned-connection (Rollentrennung gelaufen, SQL und TS mit SNIPPET_DEMO=1), bcrypt-worker-thread-pool (72-Byte-Prüfung, auch BCRYPT_MAX_THREADS=2), socketio-redis-adapter-sticky (.ts gegen Redis 7, .conf mit `nginx -t` ok), guthaben-ledger-idempotent und soft-delete-und-pseudonymisierung (Schema plus .demo.sql, TS-Demo), compose-geteilte-infra-plus-mandanten-stacks (Kopf in .yml und .sh: echter Lauf, aber vor dem eigenen Netz/Image-Tag je Mandant; neue Fassung per `config` ok). Die README-Zeilen enthielten kein 'nicht gelaufen' mehr; die Einträge im Build-Log mit 'nicht gelaufen' bleiben als Historie.
**Nicht gebaut:** Compose-Stacks nicht erneut echt gestartet (nur `config` der neuen Fassung); .py-Fassung des Ledgers und Proxy-Lauf mit 12 Clients nicht wiederholt (Kopf nennt sie als Prüfdurchlauf); weitere .cs-Dateien mit 'kein dotnet' im Repo sind nicht Teil dieses Schritts.

## 2026-11-25 — fix(algorithmen): seed-rng-mulberry32 (.cpp): -Wall -Wextra ohne Warnung
**Was:** Audit 🟡 S-al-11: Die C++-Fassung compilierte mit `-Wall -Wextra` mit der Warnung 'Variable first gesetzt, aber nicht verwendet' (Fall `mix_seed()` ohne Argumente: der Faltausdruck ist leer). Die Variable wird sonst für das Trennzeichen gebraucht, deshalb nicht entfernt, sondern `[[maybe_unused]]` mit Kommentar. Beleg erneut: `g++ -std=c++20 -Wall -Wextra` vorher 1 Warnung, jetzt keine; das Programm gibt weiter 'ok'.
**Nicht gebaut:** Die Variable first wurde nicht entfernt (sie trägt das Trennzeichen), der Plan nannte beide Wege.

## 2026-11-25 — fix(algorithmen): kollision-raster-kreise-boxen: Demo-Hilfsfunktion close umbenannt
**Was:** Audit 🟡 S-al-10: Die Datei hat weder import noch export und gilt für tsc als Skript; die Demo-Konstante `const close` kollidierte mit dem globalen DOM-`close()` (TS2451 und Folgefehler, wenn die lib DOM aktiv ist). Umbenannt in `nearly`; der Kopf nennt den Grund. Beleg erneut: `tsc --noEmit --strict` mit lib es2022,dom vorher TS2451 (Stand vor dem Commit per stash gegengeprüft), jetzt ohne Fehler; `node …ts` gibt 'ok'.
**Nicht gebaut:** Weitere Top-Level-Namen der Demo (check, world …) kollidieren mit keinem DOM-Global; ein `export {}` wurde nicht ergänzt.

## 2026-11-25 — fix(algorithmen): rpn-rechner-mit-stack: nur endliche Ergebnisse auf den Stack
**Was:** Audit 🟡 S-al-9: Der Kopf verspricht, dass Fehler den Stack unverändert lassen, aber NaN/Infinity-Ergebnisse (`-8 0.5 yx`, `1e999 1e999 -`) landeten still auf dem Stack. Jetzt prüft `enter` das Ergebnis vor dem `splice` mit `Number.isFinite` und wirft sonst einen RpnError; Literale wie `1e999` (passen aufs Muster, ergeben Infinity) werden ebenfalls abgelehnt. Neue Prüfungen: `yx` mit negativer Basis, Überlauf bei `*`, `1e999`, jeweils Stack unverändert. Beleg erneut: `node …ts` gibt 'ok', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** —

## 2026-11-25 — fix(algorithmen): smooth-weighted-round-robin: Object.hasOwn statt in, Gewichte vorab validieren
**Was:** Audit 🟡 S-al-8: `resolveWeights` nutzte `ep.key in rules.byKey` und Indexzugriffe: Schlüssel wie `toString`/`constructor` trafen die Prototypkette, der Endpunkt fiel still weg; `buildSchedule` prüfte negative/NaN-Gewichte nicht. Jetzt `Object.hasOwn` (Hilfsfunktion `has`), `resolveWeights` prüft byKey, byGroup und rest auf Zahl ab 0, `buildSchedule` verlangt ganze Zahlen ab 0 und wirft sonst. Neue Prüfungen (Prototyp-Schlüssel, -1, NaN, 1.5, negatives Regelgewicht). Beleg erneut: der Aufruf aus dem Befund liefert jetzt `toString` mit Gewicht 50 statt nur `ok`; `node …ts` gibt 'ok', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Keine Map statt Record (Signatur bleibt); Summe 0 aller Gewichte wird weiter nur durch die Gleichgewicht-Abkürzung abgefangen.

## 2026-11-25 — fix(algorithmen): csv-import-eigener-parser: Obergrenze und Ganzzahlprüfung für Preis und Bestand
**Was:** Audit 🟡 S-al-7: '99999999999999999999' ergab `priceCents = 1e22` (über 2^53, ohne Fehler), '99999999999,99' 9999999999 Cent (in einer `integer`-Spalte erst ein Datenbankfehler), und `Number('1e3')`/`'0x10'` galten als Bestand. Jetzt: `parsePriceCents` lehnt Werte über 2^53 ab (`Number.isSafeInteger`), `validateProduct` prüft Preis und Bestand mit `isSafeInteger` und der Obergrenze `MAX_INT` (2 147 483 647) und meldet Zeilenfehler; der Bestand wird nur als reine Ziffernfolge (`/^\\d+$/`) gelesen. Neue Prüfungen für alle genannten Fälle und die Grenzwerte selbst. Beleg erneut: `node …ts` gibt 'ok', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Die Obergrenze ist auf `integer` festgelegt; wer bigint-Spalten hat, passt MAX_INT an.

## 2026-11-25 — fix(llm): bench-skripte-fuer-modelle: HTTP-Fehler melden, Messung je Modus sofort speichern
**Was:** Audit 🟡 S-ll-10: `llmStrategy` prüfte `res.ok` nicht (bei HTTP-Fehler TypeError und Abbruch des Laufs), und die Vorhersagen wurden erst nach allen Modi gespeichert, ein Absturz im letzten Modus verlor alle vorigen Messungen. Jetzt wirft `llmStrategy` 'Modellserver antwortete HTTP <n> (Modell …)', und `runBench` schreibt die Läufe nach jedem Modus in `<stamp>.json` (nutzbar mit `--rescore`). Dateiname heißt `outBase`, weil `base` in der Schleife schon der Modusname ist. Neuer Demo-Fall: zweiter Modus liefert 500, die Meldung stimmt, die Messung des ersten Modus liegt in der JSON-Datei. Beleg erneut: `node …ts` gibt 'ok: Bench-Skript geprüft', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Der Detailbericht (.md) und results.md entstehen weiter erst nach allen Modi; bei Abbruch gibt es nur die JSON-Datei.

## 2026-11-25 — fix(llm): lokalen-server-bei-bedarf-starten: README zu ohne TTY, parallele Aufrufe teilen einen Start
**Was:** Audit 🟡 S-ll-9: Ohne TTY (Cron, Pipe, CI) wird ohne Rückfrage gestartet, die README sagte aber 'fragt nach'; der Satz nennt das jetzt, ebenso der Kommentar im Code. Zwei parallele `ensureLocalServer`-Aufrufe starteten den Server beide: jetzt hängt eine `Map<host, Promise>` weitere Aufrufe an den laufenden Start (eine Frage, ein `start()`). Neuer Demo-Fall mit zwei parallelen Aufrufen (1 Start, 1 Frage). Beleg erneut: `node …ts` gibt 'ok: Server bei Bedarf gestartet', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Keine Zusammenfassung über verschiedene Hostnamen desselben Servers (localhost und 127.0.0.1 sind zwei Schlüssel).

## 2026-11-25 — fix(llm): llm-registry-als-config: redirect: error im fetch, null-Eintrag als Konfigurationsfehler
**Was:** Audit 🟡 S-ll-8: `x-api-key` blieb bei einem Cross-Origin-Redirect erhalten (fetch entfernt nur `Authorization`). `postJson` ruft jetzt `fetch` mit `redirect: 'error'` auf; ein `null`-Eintrag in `providers` ergibt 'providers.<name>: muss ein Objekt sein' statt TypeError. Neue Demo-Fälle: Server A antwortet 307 auf Server B, der Aufruf scheitert und B wird nie angefragt; `{ x: null }`. Beleg erneut: vorher (ohne `redirect: 'error'`) scheitert der neue Fall mit 'Missing expected rejection', jetzt `node …ts` gibt 'ok: Registry als Konfiguration geprüft', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Die Zuordnung envVar zu Host (ein `OPENAI_API_KEY` an eine fremde https-baseURL) wird nicht geprüft: bleibt Sache dessen, der die Registry pflegt (optional laut Befund).

## 2026-11-25 — fix(llm): llama-server-router-startskript: Platzhalter ohne sed-Sonderzeichen, falsche INI-Behauptung entfernt
**Was:** Audit 🟡 S-ll-7: (a) `sed "s#{{MODELS_DIR}}#${MODELS_DIR}#g"` zerstörte bei `&` im Pfad die model-Zeilen; jetzt ersetzt ein awk-Aufruf den Platzhalter wörtlich (index/substr, Wert aus der Umgebung). (b) Der Kopf der .conf behauptete, Pythons configparser lese die Datei als INI; das ist falsch (`version = 1` steht vor dem ersten Abschnitt) und ist entfernt, die Datei heißt jetzt 'INI-ähnlich'. (c) Ohne XDG_RUNTIME_DIR blieb das `mktemp -d`-Verzeichnis nach dem `exec` liegen; jetzt fester Ordner `~/.cache/llama-router` (Rechte 700). Beleg erneut (Attrappe statt llama-server): Modellpfade `/m/a&b` und `/m/c\\d#e` landen unverändert in der Preset-Datei, kein `{{` bleibt übrig, Ordner 700, keine neuen tmp-Ordner; `configparser` gibt wirklich MissingSectionHeaderError; `bash -n` ok.
**Nicht gebaut:** Die llama-server-Flags bleiben ungeprüft (kein llama.cpp vorhanden); Zeilenumbruch im Modellpfad wird nicht abgefangen.

## 2026-11-25 — fix(llm): markdown-abschnitt-als-gedaechtnis: atomar schreiben, Überschrift als ganze Zeile
**Was:** Audit 🟡 S-ll-6: Die vom Nutzer gepflegte Datei wurde mit `writeFileSync` direkt überschrieben (Absturz mitten im Schreiben beschädigt sie), und `indexOf('## Gelernt')` traf auch '## Gelernte Regeln' oder die Überschrift im Fließtext. Jetzt schreibt `writeSheet` in `<pfad>.tmp` und benennt um; die Überschrift wird per `/^## Gelernt[ \\t]*$/m` als ganze Zeile gesucht. Neuer Demo-Fall mit '## Gelernte Regeln' und Fließtext davor (bleibt unverändert, Notiz landet im echten Abschnitt, keine .tmp-Reste). Beleg erneut: `node …ts` gibt 'ok: Markdown-Gedächtnis geprüft', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Kein Absturztest mitten im Schreiben (rename ist atomar, nicht simuliert); Dateimodus der Originaldatei wird beim Umbenennen nicht übernommen.

## 2026-11-25 — fix(llm): klassifizierer-urteile-cachen: nur ENOENT als leerer Cache, kaputte Datei als .corrupt sichern
**Was:** Audit 🟡 S-ll-5: `readCache` schluckte jeden Fehler (kaputtes JSON, EACCES) und lieferte `{}`; das nächste Urteil schrieb die Datei mit nur einem Eintrag neu und vernichtete alle bisherigen. Jetzt gilt nur ENOENT als leerer Cache, andere Lesefehler werfen, eine nicht parsbare Datei wird nach `<pfad>.corrupt` umbenannt (mit Warnung) und der Lauf startet leer. Zwei neue Demo-Fälle (halbe JSON-Datei, Ordner statt Datei). Beleg erneut: `node …ts` gibt 'ok: Urteils-Cache geprüft', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Zwei gleichzeitige Prozesse (letzter Schreiber gewinnt) sind weiter nicht abgesichert; ein früheres .corrupt wird beim nächsten Fall überschrieben.

## 2026-11-25 — fix(llm): json-aus-llm-antwort (ollama-format): Antwortform nach JSON.parse prüfen
**Was:** Audit 🟡 S-ll-4: `JSON.parse(content) as ParsedNotes` ohne Prüfung: fehlte `changes` oder hatte ein Eintrag einen anderen `type` (Server ignoriert `format`, ältere Version), warf `bucket` einen TypeError bzw. verwarf Einträge still. Neue `validateNotes` prüft Objekt, `summary`, `changes` als Array, `subject`/`detail` und `type` in CHANGE_TYPES und wirft 'Modell lieferte unerwartete Form (…)' mit Anfang der Antwort; unbekannte Typen sind ein Fehler, keine stille Umdeutung. Zwei neue Demo-Fälle. Beleg erneut: `node …ollama-format.ts` gibt 'ok: Ollama-format-Variante geprüft', `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Die fences-Variante hat ihre eigene Prüfung und ist nicht Teil des Befunds; unbekannte Typen werden nicht auf 'neutral' abgebildet.

## 2026-11-25 — fix(testing): fake-payment-gateway-lokal: Fake nur bei NODE_ENV development/test, Body-Limit
**Was:** Audit 🟡 S-te-11: Der Fake wurde nur bei `NODE_ENV=production` verweigert; mit leerer oder anderer Variable (Staging, Container) und `PAYMENTS=fake` war die Route 'Bezahlen ohne Geld' offen, und die Test-Route las den Body ohne Größenlimit. Jetzt Allowlist: `selectPayments` erlaubt das Fake nur bei `development` oder `test`, sonst Fehler mit dem tatsächlichen Wert; Body auf 10 KB begrenzt (413). Kopf angepasst, Tests: production, staging, leer und nicht gesetzt werden verweigert, development geht; zu großer Body gibt 413. Beleg erneut: `node --test …ts` 4 von 4 grün (vorher 3), `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** Der Aufrufer muss NODE_ENV=development oder test setzen (bewusst, sonst startet das Fake nicht).

## 2026-11-25 — fix(testing): node-test-mit-mock-http-server-und-tmpdir: NoteStore prüft die id
**Was:** Audit 🟡 S-te-10: `NoteStore.save/get` setzten `id` ungeprüft in einen Pfad; mit Nutzereingabe 1:1 übernommen hätte `../../x` .json-Dateien außerhalb des Verzeichnisses geschrieben oder gelesen. Jetzt prüft `file(id)` per `/^[\\w-]+$/` (save wirft 'ungültige id', get liefert null); neuer Test mit `../x`, `a/b`, `..` und leerer id, der auch prüft, dass nichts außerhalb entsteht. Beleg erneut: `node --test …ts` 9 von 9 grün (vorher 8), `tsc --noEmit --strict` ohne Fehler.
**Nicht gebaut:** —

## 2026-11-25 — fix(testing): loadtest-modus-per-schluessel: Schlüssel per Header-Datei statt in den curl-Argumenten
**Was:** Audit 🟡 S-te-9: Der Schlüssel stand als `-H "X-Loadtest-Key: …"` in der curl-Argumentliste und war damit in `ps` und `/proc/<pid>/cmdline` für andere lokale Benutzer lesbar (widersprach den Dateirechten 600). Jetzt schreibt `load_key_header` den Header in eine Datei (mktemp, umask 077, Modus 600) und übergibt `-H @datei` (curl ≥ 7.55, im Kopf genannt). `KEY_FILE` ohne Wert: `ensure_key` scheitert mit klarer Meldung statt nach "" zu schreiben. Demo prüft: Schlüssel nicht im Array, Header-Datei 600, `ensure_key` ohne KEY_FILE scheitert. Beleg erneut: `bash …sh` gibt 'ok'; gegen einen langsamen lokalen Server steht der Schlüssel während des laufenden curl in keiner `/proc/*/cmdline`, nur `-H @/tmp/tmp.…`.
**Nicht gebaut:** Aufräumen der Header-Datei bleibt beim Aufrufer (die Demo tut es per trap); der Schlüssel liegt weiter im Klartext in der Datei (Modus 600) und in der Umgebung des Skripts.

## 2026-11-25 — fix(testing): test-fk-braucht-index: Demo im eigenen Schema, Datei mehrfach lauffähig
**Was:** Audit 🟡 S-te-8: Der Header warb mit 'idempotent, darf beliebig oft laufen', der zweite Lauf der ganzen Datei brach aber mit `relation "users" already exists` ab (nur der DO-Block war idempotent). Jetzt legt die Demo ihr Schema `fk_demo` mit `DROP SCHEMA IF EXISTS … CASCADE` neu an (search_path darauf) und räumt es am Ende per `DROP SCHEMA fk_demo CASCADE` auf; Header präzisiert. Beleg erneut (postgres:16-alpine, ohne Port): zwei Läufe hintereinander je 'OK: alle Fremdschlüssel haben einen Index', danach kein Schema fk_demo mehr.
**Nicht gebaut:** Die View fk_without_index lebt nur im Demo-Schema; für die echte DB gilt weiter: Abschnitte 1 bis 3 ohne Demo-Teil.

## 2026-11-25 — fix(testing): lasttest-als-bestanden-check: CHECK_PATHS als Pflichtwert, Warnung bei leerer Klasse
**Was:** Audit 🟡 S-te-7: `CHECK_PATHS` wird jetzt wie die anderen Pflichtwerte geprüft (neue `str()`, früh in main): Exit 2 mit 'CHECK_PATHS fehlt im Profil' statt TypeError. Eine Routenklasse ohne Requests (z. B. Tippfehler in CHECK_HEAVY_RE) besteht nicht mehr still, sondern gibt 'Warnung: Klasse … ohne Requests' aus. Zwei neue Demo-Fälle (4: fehlendes CHECK_PATHS, 5: leere Klasse). Beleg erneut: `bash …sh` gibt 'ok' (Fälle 1 bis 5); ohne CHECK_PATHS endet `node …js` mit Exit 2 und der neuen Meldung.
**Nicht gebaut:** Die Warnung macht den Lauf nicht rot (leere Klasse kann gewollt sein); Exit-Code von Fall 5 wird nicht geprüft.

## 2026-11-25 — fix(testing): token-pool-vorab-holen: README/Kopf zu i % AVAILABLE, Lücken im Log, Login-Body maskiert
**Was:** Audit 🟡 S-te-6: (a) README und Kopf sagten 'Token i % Poolgröße', der Code nutzt `i % AVAILABLE` (nur erfolgreich geholte Tokens); beide Stellen angepasst. (b) Der Start meldet jetzt die Zahl der Lücken (fehlgeschlagene Logins); der Zweig PREFETCH_GAP im Worker ist als defensiv für eine von Hand geänderte tokens.csv kommentiert. (c) `login_raw` maskiert `\\` und `"` in E-Mail und Passwort, das JSON bricht nicht mehr (in reinem bash, kein jq nötig). Beleg erneut: `bash …sh` gibt 'OK: alle Prüfungen bestanden', Startzeile nennt '1 Lücken im Pool'; Maskierung mit `a"b\\c` ergibt gültiges JSON (python json.load).
**Nicht gebaut:** Kein Demo-Fall mit `"` im Passwort (nur Einzelprobe der Maskierung); Steuerzeichen werden nicht maskiert.

## 2026-11-25 — fix(testing): raten-rampe-in-bash: p95 als Rangmethode
**Was:** Audit 🟡 S-te-5: `idx = int(ok*0.95)` war 0-basiert um einen Rang zu hoch (bei 20 Erfolgen das Maximum) und wich vom Verfahren in lasttest-als-bestanden-check.js ab. Jetzt `idx = int((ok*95+99)/100) - 1` (ceil in Ganzzahlrechnung, kein Fließkommafehler), mit Kommentar. Beleg erneut: `aggregate_step` mit 20 Werten 1..20 gibt p95 19 (vorher 20), mit 22 Werten 20; `bash …sh` läuft bis 'Stopp: Erfolgsquote …' und 'ok'.
**Nicht gebaut:** Die Demo selbst prüft den p95-Rang nicht (nur der Einzelaufruf von aggregate_step).

## 2026-11-25 — fix(testing): lasttest-engine-und-zielprofile: ACTIONS-Pflicht, Zielname, p95 als Rangmethode, Host-Check im Dashboard
**Was:** Audit 🟡 S-te-2, S-te-3, S-te-4: (.sh) `load_target` verlangt jetzt eine nicht leere `ACTIONS` (vorher 'Division durch 0' im Worker), beschränkt den Zielnamen auf `[a-z0-9_-]+` (kein `../..` per `source`) und warnt bei nicht lokaler BASE_URL (nur Warnung, keine Sperre). Das Demo-Profil 'minimal' bekommt eine Aktion, ein neues Profil 'empty' belegt den Fehlerfall. (.js) p95 jetzt `ceil(n*0.95)-1` wie in der awk-Auswertung (n=20: 19. Wert statt Maximum); das Dashboard lehnt Anfragen mit fremdem Host-Header mit 403 ab (DNS-Rebinding). Neue Demo-Fälle: fremder Host 403 / lokaler 200, p95 für n=20 und n=1. Beleg erneut: `bash …sh` und `node …js` je 'ok'; `node --check`, `bash -n` ohne Fehler.
**Nicht gebaut:** Kein Origin-Check in `serve` (Host-Header genügt gegen Rebinding; CSRF deckt der Content-Type); keine harte Sperre für nicht lokale BASE_URL.

## 2026-11-25 — fix(tools): strict-nur-fuer-saubere-dateien: --demo braucht globales typescript im Kopf
**Was:** Audit 🟡 S-to-3: `--demo` legt das Beispielprojekt im Temp-Ordner an; `npx --no-install tsc` findet dort kein projektlokales typescript, der Kopf versprach aber 'im Projekt (oder global)'. Jetzt nennt 'Braucht' ausdrücklich, dass `--demo` ein globales typescript braucht (`npm i -g typescript`), und 'Geprüft' hält beide Läufe fest. Beleg erneut (node:22-alpine, ohne Port): ohne globales tsc bricht die Demo mit 'tsc lief nicht' ab, nach `npm i -g typescript@5` 'Demo ok'.
**Nicht gebaut:** Kein Auflösen von typescript aus dem aufrufenden Projekt gebaut (nur Doku); Fix ist reine Kopfzeile.

## 2026-11-25 — fix(tools): mandanten-console-lokal: HTML vor writeHead lesen, headersSent im Fehlerhandler
**Was:** Audit 🟡 S-to-1: Fehlte die HTML-Datei, lief `writeHead(200)`, dann warf `readFileSync`, der Fehlerhandler rief `writeHead` erneut und ERR_HTTP_HEADERS_SENT beendete den Prozess. Jetzt wird die Datei vor `writeHead` gelesen, und der catch beendet bei `res.headersSent` nur die Antwort. Beleg erneut: Demo mit .html daneben gibt 'Demo ok'; nur die .ts kopiert, liefert `/` jetzt 500 (Demo scheitert an der Zusicherung) statt den Prozess mit ERR_HTTP_HEADERS_SENT zu beenden.
**Nicht gebaut:** Kein eigener Demo-Fall für die fehlende HTML-Datei (die Demo liegt neben der Datei); nur per Kopie ohne .html belegt.

## 2026-11-25 — fix(architektur): geraetemodus-einmal-entscheiden: assert mit Typannotation, tsc --strict grün
**Was:** Audit 🟡 S-ar-2: `const assert = (await import('node:assert/strict')).default` ohne Typannotation ließ `tsc --strict` bei jedem `assert.*` mit TS2775 scheitern (Laufzeit ok). Jetzt `const assert: typeof import('node:assert/strict') = …`; ein statischer Import wäre im Browser-Bundle falsch, daher der dynamische Import innerhalb des Node-Zweigs. Kopfzeile 'Geprüft' nennt tsc. Beleg erneut: `tsc --noEmit --strict --target es2022 --module es2022` ohne Fehler; `node …ts` gibt 'ok: Modus einmal entschieden …'.
**Nicht gebaut:** Browser nicht geprüft (nur nachgebautes matchMedia).

## 2026-11-25 — fix(devops): minecraft-server-start-in-tmux: Seed in der Python-Fassung begrenzt
**Was:** Audit 🟡 S-dv-12: `newworld` prüfte den Seed nur in der Bash-Fassung (`[A-Za-z0-9_-]*`); in Python konnte ein Seed mit Zeilenumbruch zusätzliche Zeilen in server.properties schreiben. Jetzt `re.fullmatch` mit demselben Muster, Abbruch vor dem Anlegen des Weltordners. Demo prüft Seeds mit Zeilenumbruch, Leerzeichen und nachgestelltem Umbruch. Beleg erneut: `python3 …py demo` gibt 'demo ok' (echte tmux-Sitzung).
**Nicht gebaut:** —

## 2026-11-25 — fix(devops): nginx-lb-ueberlast-fest: X-Upstream-Header standardmäßig aus
**Was:** Audit 🟡 S-dv-11: `add_header X-Upstream $upstream_addr always` gab die interne Backend-Adresse an jeden Client. Jetzt auskommentiert mit Hinweis 'nur in Entwicklung/Lasttest einkommentieren'; der Vererbungs-Kommentar im location-Block angepasst. Beleg erneut: `nginx -t` (nginx:1.30.5-alpine, Datei als conf.d/default.conf) 'syntax is ok / test is successful'; ohne den Header liefert `curl -D-` keine interne Adresse mehr.
**Nicht gebaut:** Kein Realtest mit Backends wiederholt; der Hinweis zu proxy_cache micro (Schlüssel ohne Cookie/Authorization) bleibt ein Hinweis, die Kopfzeile 'Geprüft: nein' ist veraltet und gehört nicht zu diesem Schritt.

## 2026-11-25 — fix(devops): prozessgruppe-starten-und-stoppen: Demo unabhängig von der Shell
**Was:** Audit 🟡 S-dv-10: Die eigene Demo scheiterte (`1 !== 2`), wenn `/bin/sh` das letzte Kommando von `sh -c 'trap "" TERM; sleep 300'` per exec ersetzt (Fedora, wo sh = bash, und Alpine/busybox); das Snippet selbst (Gruppen-Kill) war nicht betroffen, nur die Zählannahme. Jetzt `…; sleep 300; :` für den sturen Enkel. Beleg erneut: vorher rot auf dem Fedora-Host, jetzt 'ok: Gruppe gestartet…' auf dem Host und in node:22-alpine.
**Nicht gebaut:** —

## 2026-11-25 — fix(devops): backup-mit-save-off-und-rotation: umask 077 für die Archive
**Was:** Audit 🟡 S-dv-9: Die Archive entstanden mit Standard-umask und enthalten `server.properties` (kann `rcon.password` enthalten); das Schwestersnippet setzt `umask 077`. Jetzt `umask 077` am Anfang, die Demo prüft Modus 600 am neuesten Archiv. Beleg erneut: `bash …sh --demo` gibt 'Demo ok' (tmux vorhanden).
**Nicht gebaut:** Bereits vorhandene Archive im Zielordner werden nicht nachträglich auf 600 gesetzt.

## 2026-11-25 — fix(devops): dev-sh-lokale-umgebung: nullglob bei Migrationen, backend/.env mit 600
**Was:** Audit 🟡 S-dv-8: `migrate()` brach mit leerem `backend/migrations/` ab (das Muster blieb wörtlich stehen, `psql < "$f"` scheiterte unter `set -e`), und `backend/.env` entstand trotz Secrets mit Standard-umask (644). Jetzt `shopt -s nullglob` um die Schleife (danach `-u`) und `umask 077` in einer Subshell um das Erzeugen der .env. Selbsttest prüft zusätzlich Modus 600. Beleg erneut: `selftest ok`; `migrate` mit leerem Ordner (psql-Attrappe) endet mit rc=0 statt Abbruch; `bash -n` ok.
**Nicht gebaut:** shellcheck meldet weiter die bereits vorhandenen SC2064/SC2155 im Selbsttest (nicht Teil des Befunds).

## 2026-11-25 — fix(devops): compose-geteilte-infra-plus-mandanten-stacks: eigenes Netz je Mandant, Image-Tag je Mandant
**Was:** Audit 🟡 S-dv-4, S-dv-5: Der Hostname `api` im gemeinsamen Netz platform_net war mehrdeutig (das Web eines Mandanten erreichte per `http://api:3000` die API eines anderen), und beide Mandanten teilten `platform-backend:local`/`platform-frontend:local` (`up --build` für einen ersetzte das Image für alle). Jetzt: neues Projektnetz `private` (tenant-<slug>_private) für api und web; `web` hängt nur dort und nutzt `INTERNAL_API_URL: http://api:3000`; api, worker und init bleiben für db/redis/minio in platform_net. Image-Tags `platform-backend:${TENANT_SLUG}` und `platform-frontend:${TENANT_SLUG}`. Fallstricke im Kopf ergänzt. Beleg erneut: `docker compose config` für beide Dokumente ohne Fehler (Tags acme, Netze platform_net und tenant-acme_private, web nur in private).
**Nicht gebaut:** Kein echter Lauf mit zwei Mandanten (Backend-/Frontend-Images fehlen im Wegwerf-Ordner, nur `config`); der Kopf-Hinweis 'Geprüft: nur config' bleibt (Aktualisierung gehört zu SK50).

## 2026-11-25 — fix(frontend): state: ESM-sicherer Demo-Wächter, loadTasks normalisiert Felder
**Was:** Audit 🟡 S-fe-4, S-fe-5: `aktive-zeit-messen-localstorage` startete die Demo nur über `require.main === module` (nur CommonJS): im Ordner mit `"type": "module"` lief `node …js` stumm mit Exit 0. Jetzt prüft der Wächter kein `document` und `process.argv[1]` auf den Dateinamen und nimmt `process.getBuiltinModule` (Node ab 22.3); Kopf angepasst. `localstorage-todo-liste`: `loadTasks` setzt fehlende oder falsch typisierte Felder (done, favorite, priority, notes, createdAt) auf Standard statt sie durchzulassen. Beleg erneut: Demo im CJS-Ordner und im ESM-Ordner (`type: module`) gibt 'ok: Zeit, Hinweise und Befehle wie erwartet'; loadTasks mit Eintrag ohne Felder und mit falschen Typen liefert normalisierte Objekte (Attrappe für localStorage).
**Nicht gebaut:** Todo-Seite nicht im Browser geöffnet (nur loadTasks mit Attrappe); Demo-Datei des Todo-Snippets hat keinen Selbsttest.

## 2026-11-25 — fix(frontend): fetch-wrapper-cookie-csrf-fehlercodes: Cookie-Leser mit try/catch
**Was:** Audit 🟡 S-fe-3: Ein `csrftoken`-Cookie mit ungültiger %-Kodierung ließ `request()` mit `URIError` statt `ApiError` scheitern. Jetzt gibt `cookie()` bei kaputter Kodierung `null` zurück; `csrfToken()` holt dann ein frisches Cookie. Neuer Demo-Fall 7 (Cookie `csrftoken=%`: POST holt neues Cookie, Token 'tok=1'). Beleg erneut: Demo `node …ts` ok, `tsc --strict` ohne Fehler.
**Nicht gebaut:** —

## 2026-11-25 — fix(frontend): scrollspy-aktiver-nav-link: kaputte %-Folge im href überspringen
**Was:** Audit 🟡 S-fe-2: `decodeURIComponent(href.slice(1))` warf bei `href="#100%"` einen `URIError`, der ganze Aufbau brach ab und kein Link wurde aktiv. Jetzt try/catch, der Link wird übersprungen. Beleg erneut: `node --check` ok; die Schleife mit den Links `#100%` und `#a` (Attrappen) ergibt eine Zuordnung statt Abbruch.
**Nicht gebaut:** Nicht im Browser gelaufen (nur Schleife mit Attrappen).

## 2026-11-25 — fix(frontend): gemeinsamer-raf-loop-nur-sichtbar: Demo nur mit ?demo
**Was:** Audit 🟡 S-fe-1: Die Demo (drei Canvas an `document.body`, `window.rafDemo`) lief bei jedem Import in einem Browser; wer nur `watch` importierte, bekam fremde Canvas in die Seite. Jetzt steht sie hinter `new URL(import.meta.url).searchParams.has("demo")`; 'Starten' nennt `src="….js?demo"`. Beleg erneut: `tsc --strict --target es2022 --module es2022` ohne Fehler (typescript 5 im Wegwerf-Ordner).
**Nicht gebaut:** Browserlauf (Playwright/Chromium) nicht wiederholt, nicht installiert; nur die Guard-Bedingung und der Compile geprüft.

## 2026-11-25 — fix(backend): dns-mx-pruefung: Umlaut-Domain vor der Prüfung nach Punycode wandeln
**Was:** Audit 🟡 S-be-14: Adressen mit Nicht-ASCII-Domain (`info@büro.de`) fielen durch `ADDRESS_RE` und galten als 'dead' statt 'unknown'/'ok'. Jetzt wandelt `checkDomain` die Domain per `domainToASCII` (node:url) um, ungültige Domains (leere Antwort) bleiben 'dead'. Demo-Fall `info@büro.de` mit nachgebautem DNS auf `xn--bro-hoa.de` (Netzfehler) liefert 'unknown'. Beleg erneut: Demo grün (der Bericht nannte `xn--bro-kva.de`, Node liefert `xn--bro-hoa.de`).
**Nicht gebaut:** Echter Resolver weiter nicht gegen das Netz geprüft; `tsc` nicht installiert.

## 2026-11-25 — fix(backend): api-clients-graphql-und-token-login: Zeitlimit bei allen fetch-Aufrufen
**Was:** Audit 🟡 S-be-13: Die drei fetch-Aufrufe (GraphQL, Login, Token-GET) hatten kein Zeitlimit; ein hängender Dienst hielt den Aufrufer für immer fest. Jetzt `signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)` (15 s, eine Konstante) an allen dreien. Beleg erneut: `node api-clients-graphql-und-token-login.ts` gibt 'ok'.
**Nicht gebaut:** Kein Test mit hängendem Server (15 s Wartezeit wäre in der Demo zu lang); Limit nicht per Parameter einstellbar.

## 2026-11-25 — fix(backend): media-proxy-mit-freigabestatus: .. nur als ganzes Segment ablehnen
**Was:** Audit 🟡 S-be-12: `extractKey` lehnte jeden Schlüssel mit `..` ab, auch den legitimen Namen `a..b.jpg` (404 statt Datei). Jetzt wird nach `/` und `\\` zerlegt und nur ein Segment genau `..` abgelehnt. Demo: `profiles/a..b.png` liefert 200, `profiles/..\\secret` (%5C) und `profiles/../secret` bleiben 404. Beleg erneut: `node media-proxy-mit-freigabestatus.ts` grün.
**Nicht gebaut:** —

## 2026-11-25 — docs(backend): cron-lock-redis-mehrere-instanzen: Lua-Text muss in .ts und .lua identisch bleiben
**Was:** Audit 🟡 S-be-11: Das Lua-Skript steht zweimal (String `RELEASE` in der .ts, daneben die .lua-Datei); eine Änderung an nur einer Stelle würde sie auseinanderlaufen lassen. Beide Stellen tragen jetzt den Hinweis 'muss identisch bleiben'; die .ts liest die Datei bewusst nicht, damit sie allein läuft. Beleg erneut: beide Texte (ohne Kommentare und Leerraum) verglichen: gleich; `node --check` ok.
**Nicht gebaut:** Redis hier nicht installiert, Demo nicht gelaufen (nur Kommentare geändert); kein Laden der .lua zur Laufzeit.

## 2026-11-25 — docs(backend): refresh-token-rotation-cookie: Grenze ohne Gnadenfenster nennen
**Was:** Audit 🟡 S-be-10: Wiederverwendungserkennung ohne Gnadenfenster; zwei fast gleichzeitige Refresh-Aufrufe (zwei Tabs, Strict-Mode-Doppelaufruf) sperren alle Sitzungen des Users. Der Kopf nennt die Grenze und zwei Abhilfen (Client bündelt Refresh, serverseitig 10 s Toleranz für das eben verbrauchte Token). Beleg erneut: Demo `node refresh-token-rotation-cookie.ts` grün.
**Nicht gebaut:** Toleranz nicht eingebaut (Entscheidung des Projekts; Verhalten der Demo unverändert).

## 2026-11-25 — docs(backend): auth-default-login-und-csrf: Login-Drosselung unter Nicht enthalten
**Was:** Audit 🟡 S-be-9: Die Login-Route (`auth=require_csrf`) hat keine Drosselung, das gezeigte Limit zählt nur Lese-Requests eingeloggter Konten; wer das Muster 1:1 übernimmt, hat ungebremstes Passwort-Durchprobieren. Der Kopf führt das jetzt unter 'Nicht enthalten' und verweist auf lastschutz-robustheit/rate-limit-mit-redis. Beleg erneut: `py_compile` ohne Fehler.
**Nicht gebaut:** Keine Login-Drosselung eingebaut (eigenes Snippet); Demo nicht gelaufen (Django nicht installiert), nur Kopfkommentar geändert.

## 2026-11-25 — docs(backend): hmac-cookie-session-serverless: Sleep-Bremse als Grenze dokumentieren
**Was:** Audit 🟡 S-be-8: Die 3-s-Wartezeit bei falschem Passwort hat keinen Zähler; parallele Anfragen umgehen sie, bei Serverless auf Kosten des Betreibers. Der Kopf nennt das jetzt unter Grenzen und empfiehlt das Plattform-Rate-Limit (z. B. Vercel Firewall) und lange Passwörter. Beleg erneut: `node --check` und Demo (`FAIL_DELAY_MS=20`) grün.
**Nicht gebaut:** Keinen eigenen Zähler eingebaut (Serverless hat keinen Speicher zwischen Aufrufen).

## 2026-11-25 — fix(backend): altcha-proof-of-work-einmalig: Aufgabe nie länger gültig als die Einmal-Sperre
**Was:** Audit 🟡 S-be-7: `new_challenge(valid_for)` erlaubte eine längere Gültigkeit als die Cache-Sperre (TTL = `VALID_FOR`); danach war der Eintrag verfallen, die Lösung noch gültig und ließ sich erneut einlösen. Jetzt kappt `new_challenge` auf `min(valid_for, VALID_FOR)`, TTL und Gültigkeit stammen so aus derselben Konstante; kürzere Gültigkeit (Demo mit -1 s) bleibt möglich. Kommentar an `cache.add` angepasst. Beleg erneut: `py_compile` ohne Fehler (Django/altcha nicht installiert, Demo nicht gelaufen).
**Nicht gebaut:** Demo nicht gelaufen (braucht Django und das altcha-Paket); Kappung nur per Syntaxprüfung und Lesen belegt.

## 2026-11-25 — docs(db): guthaben-ledger-idempotent: Idempotency-Key mit anderem Inhalt als Grenze nennen
**Was:** Audit 🟡 S-db-24: SQL- und NestJS-Fassung erkennen einen wiederverwendeten Idempotency-Key mit anderem Betrag/User nicht (still 'schon gebucht'), die Django-Fassung wirft `IdempotencyConflict`; der Unterschied stand nirgends. Beide Köpfe nennen die Grenze jetzt und den Weg (bei Konflikt user_id, amount, type vergleichen). Beleg erneut: Schema plus Demo in Schema demo_ledger gegen Postgres 16 ohne Fehler; die NestJS-Datei besteht die Syntaxprüfung (`node --check`).
**Nicht gebaut:** Vergleich bei Konflikt nicht nachgerüstet (nur Hinweis, wie im Befund als Alternative vorgesehen).

## 2026-11-25 — fix(db): skip-locked-zuteilung: assignKeys je Bestellposition idempotent
**Was:** Audit 🟡 S-db-23: Ein Retry derselben Auslieferung vergab weitere Keys an dieselbe Position (`assignKeys` prüfte `order_item_id` nicht). Jetzt `pg_advisory_xact_lock(order_item_id)` und Vorabprüfung der schon vergebenen (nicht widerrufenen) Keys; gibt es welche, kommen sie zurück. Demo-Fall 1b: zweiter `deliver(100, …)` liefert dieselben vier Keys, in der Tabelle bleiben vier für die Position. Kopf und .sql-Kniffe nennen es. Beleg erneut (Postgres 16, node 22): TS-Demo und SQL-Fassung 'alle Prüfungen bestanden'.
**Nicht gebaut:** SQL-Fassung (PREPARE) nur um den Hinweis ergänzt, nicht um die Vorabprüfung; TS-Fassung prüft nur 'irgendein Key vorhanden', nicht die Menge (quantity bei Retry gleich vorausgesetzt).

## 2026-11-25 — fix(db): migrations-runner-sql-dateien: trap mit Einzelquotes, Nicht-Atomarität im Kopf
**Was:** Audit 🟡 S-db-22: `trap "rm -rf '$dir'" EXIT` (shellcheck SC2064) bricht bei einem Verzeichnisnamen mit `'`; der Eintrag in schema_migrations läuft in einer zweiten Verbindung (Absturz dazwischen wiederholt die Datei), was nur für den Node-Runner dokumentiert war. Jetzt globale `DEMO_DIR` und `trap 'rm -rf "$DEMO_DIR"' EXIT`; Kopf nennt die Nicht-Atomarität. Beleg erneut: shellcheck (koalaman/shellcheck:stable) ohne Befund, Demo gegen Postgres 16 'alle Prüfungen bestanden'.
**Nicht gebaut:** Eintragen nicht in dieselbe Transaktion gezogen (-1 und INSERT in einer Verbindung würde den Runner umbauen); nur dokumentiert.

## 2026-11-25 — fix(db): seeds: Transaktion je Unterhaltung, CSV-Zahlen strikt prüfen
**Was:** Audit 🟡 S-db-18, S-db-19: In `idempotente-demo-seeds` liefen Unterhaltung und Nachrichten als getrennte Autocommit-Statements; ein Abbruch dazwischen ließ die Unterhaltung ohne Nachrichten zurück, und `if (!conv) continue` reparierte das nie. Jetzt BEGIN/COMMIT je Unterhaltung (Rollback bei Fehler und im 'gab es schon'-Fall). In `seed-batch-insert-mit-platzhaltern` prüft `parseCsv` lat/lng/population mit `Number.isFinite`, lat/lng auf Bereich, population ganzzahlig und lehnt die Zeile mit Nummer ab (Zeilennummern zählen Leerzeilen mit); Postgres hätte NaN stillschweigend gespeichert. Neue Asserts für 'abc' (Zeile 2) und Koordinate 200 (Zeile 3). Beleg erneut (Postgres 16, node 22, pg und js-yaml im Wegwerf-Ordner): beide Demos 'alle Prüfungen bestanden'.
**Nicht gebaut:** Kein CHECK (lat BETWEEN ...) im Demo-Schema der Tabelle ergänzt; Abbruch mitten in der Transaktion nicht eigens simuliert.

## 2026-11-25 — fix(db): atomares-schreiben-temp-rename: Python übernimmt den Modus des Ziels
**Was:** Audit 🟡 S-db-17: `tempfile.mkstemp` legt mit 0600 an, `os.replace` übertrug das aufs Ziel (eine 0644-Datei wurde still 0600, anders als in ts/java/cpp/cs). Jetzt `shutil.copymode(target, tmp)` bei bestehendem Ziel, sonst Standardrechte (0666 ohne umask); Kopf angepasst, Demo prüft 0644 nach dem Überschreiben. Beleg erneut: python3 -I gibt 'ok'; die neue Modus-Prüfung wäre vorher mit 0o600 gescheitert.
**Nicht gebaut:** Die .bak-Kopie ist weiterhin nicht atomar (shutil.copy2); nur die anderen vier Fassungen nicht erneut gelaufen, da unverändert.

## 2026-11-25 — fix(db): sqlite-schema-und-query-helfer: NULL-sicherer Unique-Index und INSERT OR IGNORE
**Was:** Audit 🟡 S-db-16: Dem TS-Schema fehlte der Index `uq_release_null_safe` der .sql-Fassung (zwei NULL-Staffeln gelten im UNIQUE als verschieden), und `saveReleaseIfNew` war Lesen-dann-Einfügen, bei zwei Prozessen auf einer Datei ein Rennen. Jetzt legt `runMigrations` den Index an, `saveReleaseIfNew` ist ein `INSERT OR IGNORE` und liefert `changes > 0`; Kopf und README-Zeile angepasst. Beleg erneut: `bun run` gibt 'ok' (die NULL-Staffel-Probe beweist den Index, ohne ihn wäre sie true).
**Nicht gebaut:** Kein Mehrprozess-Test; tsc mit bun-types nicht erneut gelaufen.

## 2026-11-25 — docs(db): sechs SQL-Snippets: Kopf verlangt frische Wegwerf-DB
**Was:** Audit 🟡 S-db-15: Ein zweiter Lauf auf derselben DB scheitert in sechs Snippets (rls-set-local-pinned-connection, migrations-runner-sql-dateien, append-only-tabelle-per-trigger, check-constraints-als-geschaeftsregeln, trigger-sammlung-geschaeftsregeln, denormalisierter-aggregatwert-per-trigger), ohne dass der Kopf es sagt. Jeder Kopf hat jetzt die Zeile 'Frische DB' mit der konkreten Fehlermeldung des zweiten Laufs. Beleg erneut (Postgres 16): erster Lauf je Datei fehlerfrei, zweiter Lauf liefert genau die genannten Fehler.
**Nicht gebaut:** Aufräumen im rls-Snippet nicht vor die Funktionsdefinitionen gezogen (Snippet ist als Einmal-Demo gekennzeichnet; DROP FUNCTION IF EXISTS würde fremde gleichnamige Funktionen löschen).

## 2026-11-25 — fix(db): idempotente-sql-migrationen: Beispieldaten und Prüfblock als nur Demo markieren
**Was:** Audit 🟡 S-db-14: Der Prüfblock am Dateiende (ASSERT auf genau 1 Produkt) bricht bei echten Produkten ab, die Demo-Bestellung ist wegen des Löschtriggers nie mehr entfernbar; das stand nirgends. Jetzt Hinweis ACHTUNG im Kopf und Trennzeile 'AB HIER NUR DEMO (Wegwerf-DB)' vor Beispielprodukt, Demo-Bestellung und Prüfung. Beleg erneut (Postgres 16, zwei Läufe fehlerfrei); die Warnung benennt genau den Fall aus dem Bericht.
**Nicht gebaut:** Prüfblock nicht in eine eigene Datei ausgelagert (Kennzeichnung genügt; die Datei bleibt als Ganzes lauffähig).

## 2026-11-25 — fix(gamedev): hud-layout-editor: gespeicherte Lagen je Eintrag validieren
**Was:** Audit 🟠 S-gd-2: `clean` prüfte für `hudOverrides` nur 'ist ein Objekt'. Ein unbekannter Anker (`"zz"`) ließ `ANCHORS[p.anchor]` in `place()` mit TypeError scheitern (läuft beim Start und bei jedem `uisettings`: HUD kaputt, solange der Eintrag im Speicher steht), Zahlen wurden nicht auf endlich/Bereich geprüft (NaN-Transform). Jetzt `cleanPlacement`/`cleanOverrides`: Anker muss in `ANCHORS` stehen, x/y endlich und höchstens ±500 %, scale endlich und auf `SCALE.min..max` geklemmt, hidden boolesch, nur bekannte HUD-Elemente; kaputte Lagen fallen weg, für sie gilt das Layout. Außerdem `layout` als String und `hudScale` als endliche Zahl (50 bis 200). `let ui = loadUi()` steht jetzt nach `ANCHORS`, `HUD_NAMES` und `SCALE` (sonst Zugriff vor der Initialisierung). Selbsttest um den kaputten Speicher erweitert. Beleg erneut in Node 22 mit Browser-Attrappen und Speicher `{anchor:'zz'…}`: alter Stand wirft in `place()` einen TypeError, neuer Stand platziert (hp bleibt `bl`, minimap.scale 2); die neuen Selbsttest-Behauptungen laufen dort ebenfalls.
**Nicht gebaut:** Selbsttest im Browser (Playwright/Chromium) und tsc nicht wiederholt (nicht installiert); nur die Speicher- und Platzier-Logik ohne DOM geprüft.

## 2026-11-25 — fix(gamedev): tastenbelegung-umstellbar: gespeicherte Einträge je Aktion prüfen
**Was:** Audit 🟠 S-gd-1: `readStored` schützte nur gegen kaputtes JSON. Ein gültiger Wert mit falscher Form (`{"forward":null}`, `{"forward":"x"}`) landete per Spread in `binds`, danach warf `binds[id].code` bei jeder Taste; das Spiel blieb bis zum Löschen des Speichers unbedienbar. Jetzt übernimmt `readStored` nur Einträge bekannter Aktionen mit `code` und `key` als String (Rest fällt weg, für diese Aktion gilt der Standard; gilt auch für die zweite Belegung). Neuer Demo-Test: null, String, falsche Typen und leeres Objekt → Standard, guter Eintrag bleibt, unbekannte Aktion ignoriert, Tasten funktionieren. Beleg erneut mit nachgebauten Browser-Objekten in Node 22 (Storage `{"forward":null}`): vorher wirft der keydown-Handler, jetzt kein Fehler und `forward = KeyW`; Demo grün.
**Nicht gebaut:** Browser (Playwright/Chromium) nicht erneut gelaufen, nur Node mit Attrappen; tsc ist hier nicht installiert, Typprüfung nicht wiederholt.

## 2026-11-25 — fix(algorithmen): binaeres-modellformat: NaN, Indizes und Kopf beim Lesen prüfen
**Was:** Audit 🟠 S-al-6: `encodeModel` ließ NaN durch (alle Vergleiche false, still 0) und prüfte Dreiecksindizes nicht (negativ, ≥ Eckpunktzahl, >65535 wrappten durch Uint16); `decodeModel` glaubte dem Kopf (Längen gegen Puffergröße ungeprüft, entpackte Größe unbegrenzt). Jetzt in allen fünf Fassungen (ts, py, java, cs, cpp): beim Schreiben NaN/Unendlich und Indizes `0 <= i < Eckpunkte` (sowie je drei pro Dreieck, höchstens 1 Mio. Dreiecke) ablehnen; beim Lesen Anzahlen begrenzen (65536 Eckpunkte, 1 Mio. Dreiecke), Dateilänge muss genau `8 + 6·V + 6·T` sein, entpackte Größe begrenzt (ts: Stream mit Zähler, py: `decompressobj` mit max_length, java: `readNBytes`, cs: Schleife, cpp: exakte Reads plus Rest-Prüfung), jeder Dreiecksindex muss auf einen Eckpunkt zeigen. Neue Tests in jeder Demo: NaN, `[9,70000,-1]`, Kopf mit falscher Anzahl, zu kurze Datei, Zip-Bombe, Index außerhalb. Beleg erneut: der Fall aus dem Bericht wird jetzt abgelehnt statt still zu `x:0` und `[9,4464,65535]`; node 22, py, java 21, dotnet 8 (die C#-Fassung lief damit erstmals, Kopfzeile aktualisiert) und g++ -Wall -Wextra grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(algorithmen): http-antwort-parser: 1xx überspringen, Body-Grenze, Content-Length prüfen
**Was:** Audit 🟠 S-al-5: Jede 1xx-Antwort galt als 'complete', obwohl die echte Antwort erst danach folgt (der Aufrufer läse sie bei keep-alive als neue Antwort); Content-Length und Chunk-Größe waren unbegrenzt (Chunk `ffffffff` blieb ewig 'incomplete', in C++ läuft `size + 2` bei riesigen Größen über); zwei widersprüchliche Content-Length-Header galten still als 'letzter gewinnt'. Jetzt in allen fünf Fassungen (ts, py, java, cs, cpp): 1xx außer 101 werden übersprungen und die Antwort dahinter geprüft (101, 204, 304 bleiben 'complete'), `MAX_BODY_BYTES` = 64 MiB für Content-Length, Chunk und Summe der Chunks (Chunk-Größe höchstens 8 Hex-Stellen), abweichende doppelte Content-Length → 'broken' (gleiche Werte sind ok). Tests in jeder Demo (100 allein = incomplete, 100 dann 200, 101, Chunk `ffffffff`, Länge 99999999999, 0 plus 50). Beleg erneut: node 22, py, java 21, dotnet 8 und g++ -Wall -Wextra grün; `HTTP/1.1 100 Continue\r\n\r\n` ist jetzt 'incomplete' statt 'complete'.
**Nicht gebaut:** —

## 2026-11-25 — fix(algorithmen): html-zu-text-normalisieren: Kommentare, </script > und offenes script
**Was:** Audit 🟠 S-al-4: 'Script/Style samt Inhalt entfernen' galt nicht für `</script >` (Leerraum im End-Tag) und nicht für ein nie geschlossenes `<script>`; HTML-Kommentare blieben samt Inhalt im Text stehen (`<p>a</p><!-- versteckt: geheim -->b` ergab `a<!-- versteckt: geheim -->b`). Jetzt in allen fünf Fassungen (ts, py, java, cs, cpp): Kommentare vorab entfernen (auch offene bis zum Ende), Script/Style mit `\b`, End-Tag `</\1\s*>` und Textende als Ausweg; Kopf: Ausgabe ist Text, literales `<script>` kann nach dem Dekodieren darin stehen, nie als HTML ausgeben. Neue Fälle in jeder Demo (versteckter Kommentar, offener Kommentar, `<script>x()</script >Text<script>unclosed()` → `Text`). Beleg erneut: die beiden Beispiele aus dem Bericht liefern jetzt `ab` und `Text`; ts (node 22), py, g++ -Wall -Wextra, java 21 und dotnet 8 grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(algorithmen): perzentile-und-fehlerklassen: gleiche Rundung und Status-Prüfung in allen Fassungen
**Was:** Audit 🟠 S-al-3: Die Summary-Zeile war nicht in allen Sprachen gleich: `error_rate` (JS/TS `toFixed(1)` rundet 6.25 auf 6.3, Python/awk/C++ `%.1f` auf 6.2) und das Status-Parsing (JS `Number('2e2')` = 200 gilt als Erfolg, Python `int('2_00')` = 200). Jetzt rechnen alle sieben Fassungen (js, ts, py, sh, java, cs, cpp) die Fehlerquote ganzzahlig in Promille mit 'halb aufrunden' (`(2*errors*1000 + n) / (2*n)`, dann Zehntel-Format) und lassen als Status nur genau drei Ziffern gelten (js/ts/py per Regex, awk per Länge plus Ziffernprüfung; die typisierten Fassungen erhalten schon ein int). Neue Prüfungen: 15 x 200 + 1 x 500 → `error_rate=6.3`; `2e2`, `0x10`, `2_00` → error. Beleg erneut: alle sieben laufen grün (node 22, py, bash/awk, g++ -Wall -Wextra, java 21, dotnet 8); 6.25 ergibt überall 6.3.
**Nicht gebaut:** —

## 2026-11-25 — fix(algorithmen): elo-aus-ereignissen: Wasserzeichen wandert nie zurück
**Was:** Audit 🟠 S-al-2: `run_rating_update` setzte das Wasserzeichen auf `p_now`, auch wenn `p_now` älter war als das bisherige (Handaufruf, Uhr-Sprung); der nächste Lauf zählte schon gewertete Ereignisse noch einmal. Jetzt früh `RETURN 0`, wenn `p_now <= v_since` (SQL), in allen fünf weiteren Fassungen (ts, py, java, cs, cpp) ebenso (`now <= since` → 0, py mit ROLLBACK). Gegenprobe in jeder Fassung: Lauf mit älterem Zeitpunkt liefert 0 und das Wasserzeichen bleibt (SQL: bleibt bei 12:15). Beleg erneut: Postgres 16 (Lauf 12:30, dann `run_rating_update('12:03')` → 0, kein doppeltes Ereignis), py, node 22, java 21, dotnet 8 und g++ -Wall -Wextra grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(llm): chat-session: Tool-Ergebnis als Tool-Nachricht statt als user-Notiz
**Was:** Audit 🟠 S-ll-2: `confirm()` schrieb `result.detail` (bei echten Tools nicht vertrauenswürdiger Text) als `role: 'user'` in den Verlauf, entgegen der eigenen Regel 'Tool-Ergebnisse sind Daten, nie Anweisungen'. Jetzt merkt sich `Pending` die `callId`; `confirm()` ersetzt den Platzhalter der Tool-Nachricht dieses Aufrufs durch das Ergebnis (auf 500 Zeichen gekürzt, Status 'ausgeführt'/'Fehler'/'vom Nutzer abgelehnt') und hängt als user-Notiz nur einen festen Satz mit Status an (`[Bestätigt: … → erledigt]`), ohne `detail`. Demo prüft beides: Ergebnis im Tool-Ergebnis zu `c1`, in keiner user-Nachricht. Beleg erneut: Demo grün (Node 22, In-Process-Server).
**Nicht gebaut:** Prompt-Cache gilt nach dem ersetzten Platzhalter neu (nur der Teil dahinter); nicht gemessen, kein echtes Modell.

## 2026-11-25 — fix(llm): json-aus-llm-antwort: klammerbewusster Scanner statt erstem bis letztem
**Was:** Audit 🟠 S-ll-1: `extractJson` gab bei häufigen Antworten falsches oder kein JSON zurück: JSON gefolgt von Text, Fence mit Erklärung dahinter, `[1]` vor dem Objekt, zwei Objekte hintereinander. Jetzt ein Scanner, der Tiefe und Strings (mit Maskierung) beachtet, den Inhalt des ersten Fence bevorzugt und das ERSTE vollständige, parsebare Objekt/Array liefert; `expect: 'object'|'array'` (in `judge` 'object') schließt Prosa wie `[1]` aus; abgeschnittene Antworten liefern wie bisher den Text und damit den Parse-Fehler. Neue Fälle in der Demo (alle vier aus dem Bericht plus Klammern in Strings). Beleg erneut: Demo grün (Node 22). Ohne `expect` liefert `Siehe [1]: {"a":1}` weiter `[1]` (dokumentiert).
**Nicht gebaut:** ollama-format-Variante unverändert (Server erzwingt das Schema).

## 2026-11-25 — fix(devops): git-hooks-gegen-geheimnisse: Dateiköpfe per awk, nur hooks.sh ausgenommen
**Was:** Audit 🟠 S-dv-7: `grep '^+' | grep -v '^+++'` verwarf auch echte Inhaltszeilen, die selbst mit `++` beginnen (im Diff `+++ …`): ein Token hinter `++` kam durch. Außerdem war ganz `.githooks/` vom Scan ausgenommen. Jetzt trennt `awk` die Dateiköpfe über den Aufbau ab (ab `diff --git` bis zum ersten `@@` ist Kopf), und nur `.githooks/hooks.sh` ist ausgenommen. Zwei neue Fälle im Selbsttest (Token hinter `++`, Token in `.githooks/x.txt`); Demo-Meldung '10 blockiert'. Beleg erneut: `sh git-hooks-gegen-geheimnisse.sh demo` → 'demo ok: 4 Commits angenommen, 10 blockiert'; die beiden Fälle aus dem Bericht sind jetzt blockiert.
**Nicht gebaut:** —

## 2026-11-25 — fix(devops): dockerfile-nestjs-mehrstufig: dev-Ziel kopiert dist/ aus der Build-Stufe
**Was:** Audit 🟠 S-dv-6: Das Ziel `dev` startete nicht: die mitgelieferte `.dockerignore` schließt `dist` aus, die Stufe baute nichts und kopierte nichts aus `build`, der Entrypoint ruft aber `node dist/seeds/<name>.js` (MODULE_NOT_FOUND beim ersten Seed). Jetzt `COPY --from=build /app/dist ./dist` im Ziel `dev` (Kommentar und Ablauf angepasst). Beleg erneut mit Stub-Projekt (`npm run build` erzeugt dist/seeds): `docker build --target dev` und `docker run` führen alle vier Seeds aus und starten `start:dev`; `prod` baut, läuft als uid 1000 und enthält nur dist und package-Dateien, keine .env. 'Geprüft'-Zeilen von Dockerfile und .dockerignore aktualisiert.
**Nicht gebaut:** Echtes NestJS-Projekt nicht gebaut; Stub statt Original.

## 2026-11-25 — fix(devops): compose-geteilte-infra: ziehbare MinIO-Images, CONNECT auf app/postgres entzogen
**Was:** Audit 🟠 S-dv-2, S-dv-3. (2) `minio/minio:RELEASE.2025-04-22…` und `minio/mc:RELEASE.2025-04-16…` sind weder auf Docker Hub noch auf quay.io ziehbar; jetzt `bitnamilegacy/minio:2025.4.22-debian-12-r1` für Server und `mc` (läuft als uid 1001: Entrypoint `minio`, Daten unter `/bitnami/minio/data`), im Dienst und in den Fallstricken ausdrücklich als eingefrorenes Archiv ohne Updates vermerkt (Produktion: eigenes Image bauen oder rustfs/garage). (3) `db-init` entzieht PUBLIC zusätzlich CONNECT auf `postgres` (die Standard-DB tat es schon); Fallstrick ergänzt. Beleg erneut mit echtem `docker compose` (Wegwerf-Projekt, Ports entfernt): `up --wait db redis minio` healthy, `minio-init` legt den Bucket an, `db-init` Exit 0 und beim zweiten Lauf ebenfalls; `tenant_acme` → eigene DB ok, `tenant_globex`, `app`, `postgres` → permission denied, `appuser` → app ok.
**Nicht gebaut:** Dienste api, worker, web und der Mandanten-Stack (Dokument 2) sind nicht gelaufen (kein Backend-Image im Repo).

## 2026-11-25 — fix(backend): httponly-session-cookie: Secure standardmäßig an, Body-Limit
**Was:** Audit 🟠 S-be-6: Das Secure-Flag hing an `APP_URL`; fehlte die Variable oder war sie vertippt/http, ging das Session-Cookie in Produktion ohne Secure und ohne Warnung raus. Jetzt ist Secure Standard, nur `COOKIE_INSECURE_DEV=1` schaltet es ab (Kopf und Kommentar erklärt, auch Safari/localhost-Hinweis). `readJson` sammelt Bytes, dekodiert erst am Ende (kein `raw += chunk` mehr, Umlaute bleiben heil) und bricht bei über 1 MB mit 413 ab. Tests in der Demo: ohne Schalter und ohne `APP_URL` steht `Secure` im Header, Body mit 1 MB + 1 Byte → 413. Beleg erneut: Demo grün (Node 22, echter HTTP-Server).
**Nicht gebaut:** Kein Warnhinweis beim Start, wenn der Dev-Schalter gesetzt ist.

## 2026-11-25 — fix(backend): routenklassen-schotten: Regex mit ~* und optionalem Schrägstrich
**Was:** Audit 🟠 S-be-5: Die Regex-Locations waren exakt auf den Pfad geschnitten; `/api/v1/auth/login/` und `/API/V1/SEARCH` fielen in `location /` (schnelle Instanzen), obwohl Express/NestJS dieselbe Route bedienen. Jetzt `location ~*` und `/?$` für heavy und auth; Hinweis im Kopf (Alternative: strict/case sensitive routing im Backend), 'Geprüft'-Zeile angepasst. Beleg erneut mit nginx 1.29 und drei Attrappen-Backends: `/api/v1/auth/login`, `…/login/`, `/API/V1/AUTH/LOGIN` → auth; `/api/v1/search`, `…/search/`, `/API/V1/SEARCH` → heavy; `/api/v1/other` → fast.
**Nicht gebaut:** Der compose-Stack (.yml) und das Verhalten unter Last nicht geprüft; upload-Location (`^/api/v1/media/upload/`) bleibt case-sensitiv, sie ist ohnehin auf den schnellen Instanzen.

## 2026-11-25 — fix(backend): stripe-webhook: Body-Obergrenze 1 MB vor der Signaturprüfung
**Was:** Audit 🟠 S-be-4: `webhookServer` sammelte den ganzen Body vor der Signaturprüfung ohne Größenlimit (beliebig viel Speicher für Unbekannte) und prüfte die Methode nicht. Jetzt `MAX_BODY_BYTES = 1 MB`: Content-Length-Vorabprüfung und Zählung beim Einlesen (auch chunked), bei Überschreitung 413 mit `connection: close` und Abbruch des Einlesens; andere Methoden als POST → 405. Tests in der Demo: 1 MB + 1 Byte → 413, gestreamter Body → 413 oder getrennte Verbindung, GET → 405. Beleg erneut: Demo grün (Node 22), vorherige Fälle 400/500/200 unverändert.
**Nicht gebaut:** Pfadprüfung nicht eingebaut (der Server hängt im echten Einsatz unter der Route des Frameworks).

## 2026-11-25 — docs(backend): jwt-guard-redis: Grenze fail-open bei Redis-Ausfall im Kopf
**Was:** Audit 🟠 S-be-3: Kopf und README versprachen 'Bann wirkt sofort', nannten aber nicht, dass die Sperrliste nur in Redis lebt: bei Redis-Ausfall (oder wenn `ban()` nur warnt) kommt ein Gesperrter mit gültigem Token durch, weil die DB-Ersatzabfrage nur 'existiert' prüft. Jetzt als 'GRENZE, fail-open' im Kopf (bis zu 15 Minuten, danach Refresh/Login; Hinweis auf fail-closed bzw. DB-Prüfung der Sperre für Hochrisiko-Rollen), 'sofort' im Wozu qualifiziert, README ergänzt. Beleg erneut: Demo mit Redis 7 / ioredis 6 grün; Verhalten unverändert.
**Nicht gebaut:** Kein fail-closed-Schalter gebaut (nur Dokumentation).

## 2026-11-25 — fix(backend): scrypt-passwort-hash: N-Obergrenze 2^16, Passwortlänge begrenzt
**Was:** Audit 🟠 S-be-2: Der Kommentar versprach, die N-Obergrenze verhindere gigabyteweisen Speicher, erlaubt war aber N bis 2^20 (rund 1 GB, 12 s CPU pro Prüfung) aus einem änderbaren Hash-String. Jetzt `MAX_N = 2^16` (64 MB, gut 0,2 s), Hash-Länge höchstens 64 Byte, Passwort höchstens 1024 Zeichen (`verifyPassword` false, `hashPassword` wirft RangeError); Kommentar korrigiert. Tests: 2^16 geht, 2^17 und 2^20 werden abgelehnt. Beleg erneut: `verifyPassword` mit N=2^20 liefert jetzt `false` in 0 ms statt nach 5 bis 12 s; Demo grün (Node 22).
**Nicht gebaut:** Hashes mit N über 2^16 (selbst erzeugt) werden nicht mehr akzeptiert; eigenes N bleibt 2^15.

## 2026-11-25 — fix(backend): hmac-cookie-session: Komma im Passwort laut ablehnen statt still kürzen
**Was:** Audit 🟠 S-be-1: `SITE_PASSWORDS='Opa:geheim,mit,komma'` wurde still auf `geheim` gekürzt (Liste wird an jedem Komma getrennt), der Nutzer meldete sich mit dem schwächeren Rest an. Jetzt wirft `people()` bei jedem Eintrag ohne `Name:Passwort` einen Fehler mit Hinweis; Kopf ('Grenzen') nennt: Doppelpunkte ja, Kommas nein; leere Stücke (Komma am Ende) bleiben erlaubt. Test im Selbsttest. Beleg erneut: derselbe Befehl liefert jetzt den Fehler statt `[['Opa','geheim']]`, Demo grün (Node 22).
**Nicht gebaut:** Kein anderes Trennzeichen/JSON-Format eingeführt.

## 2026-11-25 — fix(db): json-datei-store: volle id im Dateinamen, exakter Vergleich
**Was:** Audit 🟠 S-db-13: Dateien wurden nur über die ersten 8 Hex-Zeichen der id gefunden; bei gleichem 8er-Präfix löschte `save()` des zweiten die Datei des ersten, `exists/get/delete` trafen den falschen Datensatz. Jetzt steht die volle id (16 Hex) im Dateinamen und wird exakt verglichen; `idTag()` lässt nur 16 Hex zu (ungültige id wirft, auch kein Pfadzeichen im Dateinamen). Kollisionstest im Selbsttest (`aaaaaaaa11111111`/`aaaaaaaa22222222`: zwei Datensätze, `delete` trifft nur den eigenen). Beleg erneut: beide Datensätze bleiben, Selbsttest grün (Node 22).
**Nicht gebaut:** Dateien im alten 8er-Namensschema werden nicht mehr gefunden (Hinweis im Kommentar: einmal umbenennen); keine Migration gebaut.

## 2026-11-25 — fix(db): sechs SQL-Snippets: Demo-Teil in *.demo.sql, nur Wegwerf-Schema
**Was:** Audit 🟠 S-db-12: In `guthaben-ledger-idempotent`, `lueckenlose-nummern-zaehlertabelle`, `soft-delete-und-pseudonymisierung`, `dynamischer-sql-filter-als-reine-funktion`, `keyset-pagination-opaker-cursor` und `partielle-indizes-und-trigram-suche` stand der Demo-Teil (`TRUNCATE`/`DELETE FROM users`) in derselben .sql wie das Schema; in eine echte DB eingespielt (soft-delete: zweiter Lauf) gingen Daten verloren. Jetzt: `<name>.sql` enthält nur Schema (Starten-Zeile ohne Löschen), `<name>.demo.sql` die Demo mit Kopf 'nur Wegwerf-DB' und einer Sperre, die abbricht, wenn nicht im Schema `demo_ledger`/`demo_numbers`/`demo_gdpr`/`demo_filter`/`demo_keyset`/`demo_idx` gearbeitet wird. Aufruf: `psql -c 'CREATE SCHEMA …' -c 'SET search_path …' -f x.sql -f x.demo.sql -c 'DROP SCHEMA … CASCADE'`. Beleg erneut: alle sechs laufen so grün; Tabellen gleichen Namens in public (je 1 Zeile) bleiben unberührt, die Demo direkt in public bricht mit Fehler ab, danach kein Demo-Schema übrig.
**Nicht gebaut:** Ein Fall der Rollen (`CREATE EXTENSION pg_trgm`) landet im Demo-Schema und verschwindet mit ihm; nicht gesondert behandelt.

## 2026-11-25 — fix(db): vier TS-Snippets: Demo nur mit SNIPPET_DEMO=1, eigenes Schema
**Was:** Audit 🟠 S-db-11: `lueckenlose-nummern-zaehlertabelle.ts`, `soft-delete-und-pseudonymisierung.ts`, `keyset-pagination-opaker-cursor.ts` und `typeorm-raw-query-returning-form.ts` führten beim Import eine Demo mit `TRUNCATE` auf generischen Tabellennamen (invoices, users, messages, orders) aus. Jetzt wie in S-db-3/4: `demo()` nur bei Direktaufruf mit `SNIPPET_DEMO=1`, in eigenem Schema (`demo_numbers`, `demo_gdpr`, `demo_keyset`, `demo_typeorm`, am Ende `DROP SCHEMA`); Starten-Zeilen und README angepasst. Beleg erneut: Import aller vier lässt echte Tabellen mit Daten stehen, Demo mit SNIPPET_DEMO=1 grün (typeorm 0.3 in Wegwerfordner), danach kein Demo-Schema übrig.
**Nicht gebaut:** Die zugehörigen .sql-Dateien (S-db-12) folgen im nächsten Schritt.

## 2026-11-25 — fix(db): mandant-anlegen-eigene-db-rolle: Aufräumen nur für selbst angelegte Objekte
**Was:** Audit 🟠 S-db-10: Die Vorabprüfung war nicht atomar mit `CREATE ROLE`; scheiterte ein paralleler zweiter Aufruf mit demselben Slug, rief der `except` `drop_tenant` auf und löschte Datenbank und Rolle des ersten Mandanten. Jetzt Flags `created_role`/`created_db`: der Fehlerfall entfernt nur, was dieser Aufruf selbst angelegt hat; Kommentar und Kopf angepasst. Neuer Demo-Test simuliert das Rennen (Vorabprüfung übergangen): `DuplicateObject`, Mandant a bleibt mit DB und Rolle bestehen. Beleg erneut: Demo grün (PostgreSQL 16.16, psycopg 3.3).
**Nicht gebaut:** Slug mit abschließendem Zeilenumbruch (`$` in SLUG_RE) bleibt Kleinbefund; `drop_tenant` selbst unverändert.

## 2026-11-25 — fix(db): advisory-lock und bestand-abziehen: READ-COMMITTED nennen, Statusübergang nur aus held
**Was:** Audit 🟠 S-db-8, S-db-9. Lock (sql, ts, django.py): Voraussetzung READ COMMITTED im Kopf, mit Begründung (Snapshot vor der Sperre) und Hinweis auf Sperre als erstes Statement. Bestand (sql, ts): `approve` setzt `status='approved'` nur `WHERE status='held'` (in der SQL-Fassung neue Tabelle `orders`); bei 0 Zeilen Abbruch vor dem Abzug (ts: `AlreadyApproved`, Rollback). Neue Gegenproben: zweites `approve` wird abgelehnt und lässt den Bestand stehen. Beleg erneut: Paar-Test 3 Läufe READ COMMITTED `[false,true]` und 1 Match, REPEATABLE READ `[false,false]` und 0 Matches (jetzt dokumentiert); Bestand ts und sql grün, Variante ohne den Guard fällt an der Gegenprobe durch.
**Nicht gebaut:** Kein Retry-Code für höhere Isolationsstufen, nur der Hinweis.

## 2026-11-25 — docs(db): rls-set-local-pinned-connection: Grenze Injection im Kopf
**Was:** Audit 🟠 S-db-7: Die Doku suggerierte Schutz vor SQL-Injection. Wer SQL einschleusen kann, setzt `app.current_user_id` selbst auf eine Admin-id und liest alles. Kopf und Fallstrick sagen jetzt ausdrücklich: Schutz gegen vergessene WHERE-Klauseln, nicht gegen Injection; Härtung (SECURITY-DEFINER-Funktion mit signiertem Wert, SET ROLE) als Hinweis. Beleg erneut: Skript läuft grün, als `ref_rls_app` mit gesetzter Admin-id sind weiter 2 Zeilen sichtbar, die Grenze stimmt also mit der Beschreibung überein.
**Nicht gebaut:** Kein technischer Schutz gegen Injection eingebaut (Doku-Fix).

## 2026-11-25 — fix(algorithmen): duplikate-finden-und-mergen: erst speichern, dann löschen
**Was:** Audit 🔴 S-al-1: `mergeGroups` löschte erst alle Zwillinge und den zu behaltenden Datensatz und speicherte danach; warf `save` (Platte voll), war die ganze Gruppe weg. Jetzt in allen fünf Fassungen (ts, py, java, cs, cpp): zusammengeführten Datensatz speichern, danach die alten Stände löschen, außer ein alter Stand hat denselben Dateinamen (gleiche id und firstSeen) wie der neue. Je Fassung Fehlerfall-Test (save wirft, alle Dateien bleiben) und Gleicher-Name-Test. Beleg erneut: ts `Dateien danach` = alle vier statt `[]`; py, java 21, dotnet 8 (die C#-Fassung lief damit erstmals, Kopfzeile aktualisiert) und g++ -Wall -Wextra grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(testing): sicherheits-regressionstest: Umlaut-Dateinamen, große Dateien, laute Fehler
**Was:** Audit 🔴 S-te-1: Der Test wurde still blind: `ls-files` quotete Umlaut-Namen (oktal), `git show` scheiterte und `catch { continue }` verwarf es; `isIgnored` prüfte den gequoteten Namen; Dateien über 1 MB (maxBuffer) wurden ebenfalls verschluckt. Jetzt `-c core.quotePath=false`, `ls-files -z` (an NUL trennen), `maxBuffer` 1 GiB, `isIgnored` wertet nur Exit 1 als "nicht ignoriert", `foreignAddresses` überspringt nur "not at stage 0", alles andere wirft. Neuer Test mit größe.md, 2-MB-Datei und per `add -f` verfolgter data/ü.json. Beim Test aufgefallen: die Adress-Regex brauchte bei langen Zeilen ohne @ quadratische Zeit, Längen jetzt begrenzt ({1,64}/{1,255}).
**Nicht gebaut:** —

## 2026-11-25 — fix(architektur): backend-proxy-rewrites: Pfad vor dem Regelabgleich prüfen
**Was:** Audit 🔴 S-ar-1: `new URL(req.url, target)` löste `..` auf; `/uploads/../api/v1/orders` passte auf die Regel `/uploads/` und erreichte `/api/v1/orders` am Backend. Jetzt `checkPath`: `..`, `.`, `%2e%2e`, kodierter Schrägstrich, Backslash, `//`-Anfang und doppelte Kodierung → 400, Regeln gegen den geprüften Pfad, Weitergabe unverändert. Hop-by-hop- und Forwarded-Header (`x-forwarded-for` …) werden nicht durchgereicht. Beleg erneut mit rohen Requests: alle Varianten 400, das Backend sieht nur `/uploads/…`.
**Nicht gebaut:** Next-/Vite-Varianten im .md unverändert (nicht betroffen).

## 2026-11-25 — fix(devops): compose-geteilte-infra: Standard-api mit eigener Nicht-Superuser-Rolle
**Was:** Audit 🔴 S-dv-1: Die Standard-`api` lief mit `DB_USER`/`DB_PASSWORD` des Postgres-Admins (Superuser), entgegen dem eigenen Fallstrick. Neuer Einmal-Container `db-init` legt die Rolle `APP_DB_USER` an (NOSUPERUSER, Besitzer der Standard-Datenbank, CONNECT für PUBLIC entzogen, idempotent); die `api` nutzt `APP_DB_USER`/`APP_DB_PASSWORD` (Pflicht in der geteilten .env), der Admin bleibt bei `db-init` und den Mandanten-`init`. Kopf und Fallstrick angeglichen. Beleg erneut mit echtem Postgres: api-Rolle `rolsuper=f`, Besitzer der DB, `CREATE ROLE` abgelehnt, zweiter Lauf grün, fehlende Variable bricht ab.
**Nicht gebaut:** Standard-api-Image selbst nicht gestartet (kein Backend im Repo); Bestandsdatenbanken brauchen einmal REASSIGN OWNED (Hinweis im Kommentar).

## 2026-11-25 — fix(db): trigger-sammlung: Consent-Prüfung mit FOR SHARE gegen Widerruf-Race
**Was:** Audit 🔴 S-db-6: `trigger_check_consent` las die Einwilligung ohne Sperre; ein Widerruf zwischen Prüfung und COMMIT löschte die neue `sensitive_data`-Zeile nicht (DSGVO). Jetzt `FOR SHARE OF c` (nicht `FOR KEY SHARE`, das stört das UPDATE von `withdrawn_at` nicht), der Widerruf wartet. Race-Test mit zwei Sitzungen am Dateiende als Kommentar. Beleg erneut: mit Sperre 0 Zeilen nach Commit, ohne Sperre (Gegenprobe) 1.
**Nicht gebaut:** Race-Test nur von Hand, nicht Teil der automatischen Demo.

## 2026-11-25 — fix(db): append-only: actor_id-Ausnahme nur im FK-Trigger-Kontext
**Was:** Audit 🔴 S-db-5: Die Ausnahme für `ON DELETE SET NULL` ließ jedes `UPDATE ... SET actor_id = NULL` durch, der Akteur ließ sich nachträglich löschen. Jetzt nur bei `pg_trigger_depth() > 1` und wenn der User in `users` nicht mehr existiert. Gegenprobe im SQL (Demo erwartet 6 statt 5 Ablehnungen). Beleg erneut: direktes UPDATE → Exception, User löschen setzt weiter NULL.
**Nicht gebaut:** —

## 2026-11-25 — fix(db): dynamischer-sql-filter: Datenbank-Demo nur mit SNIPPET_DEMO=1, eigenes Schema
**Was:** Audit 🔴 S-db-4: Der Datenbankteil der Demo lief schon, sobald `PGDATABASE` gesetzt war (normale App-Umgebung), und machte `TRUNCATE products`; ein Import von `listProducts` leerte die echte Tabelle. Jetzt beide Demos in `demo()`, nur bei Direktaufruf mit `SNIPPET_DEMO=1`; die DB-Demo arbeitet im Schema `demo_filter` (am Ende `DROP SCHEMA`). Die reine Funktion bleibt ohne Nebenwirkung. Beleg erneut: Import mit `PGDATABASE` lässt `real` stehen, Demo mit und ohne DB grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(db): guthaben-ledger: Demo hinter Direktaufruf und SNIPPET_DEMO=1, eigenes Schema
**Was:** Audit 🔴 S-db-3: Die Demo am Dateiende (`TRUNCATE user_coin_balance, coin_transactions`) lief beim Import von `CoinService`. Jetzt `demo()` nur bei Direktaufruf mit `SNIPPET_DEMO=1`, in einem eigenen Schema `demo_ledger` (search_path, am Ende `DROP SCHEMA`); die Klasse bleibt importierbar. Beleg erneut: Import lässt Konto `real` (500) stehen, Demo grün und echte Tabellen unberührt.
**Nicht gebaut:** Python/SQL-Fassungen unverändert (keine Demo mit TRUNCATE beim Import).

## 2026-11-25 — fix(db): idempotente-demo-seeds: ohne Argument Aufrufhilfe, demo nur in *_demo
**Was:** Audit 🔴 S-db-2: Standardschritt war `demo` mit `DROP TABLE IF EXISTS messages, conversations, users`; ein verlorenes Argument zerstörte die echten Tabellen. Jetzt gibt es keinen Standardschritt (Aufrufhilfe, Exit 2), und `demo` bricht ab, wenn `current_database()` nicht auf `_demo` endet. Beleg erneut: ohne Argument bleiben die User, demo auf nicht-_demo-DB wird abgelehnt, auf `*_demo` grün.
**Nicht gebaut:** —

## 2026-11-25 — fix(db): rls-set-local: Demo läuft nur bei Direktaufruf mit SNIPPET_DEMO=1
**Was:** Audit 🔴 S-db-1: `await demo();` lief beim Import und machte `DROP TABLE IF EXISTS sensitive_data` samt Rollen-Löschung. Jetzt nur wenn `process.argv[1]` die Datei selbst ist UND `SNIPPET_DEMO=1`; Demo-Tabelle heißt `demo_sensitive_data`, die echte Tabelle wird nie angefasst. Beleg erneut: Import mit echter `sensitive_data` lässt sie unberührt, Demo mit Schalter grün.
**Nicht gebaut:** —

## 2026-11-22 — docs(readme): Beschreibungen der gehärteten Snippets
**Was:** Audit: Die Inhaltsverzeichnis-Zeilen der geänderten Snippets nennen jetzt die Sicherheitsprüfungen, die sie mitbringen.
**Nicht gebaut:** —

## 2026-11-22 — fix(git-ci): Actions per SHA, Secret-Hook kennt Stripe, AWS, GitHub-PAT
**Was:** Audit 🟡: Fremde Actions per Tag mit `contents: write` → SHA-Pins (`checkout` v4.4.0, `Platane/snk` v3.5.0, `ghaction-github-pages` v3.1.0), `persist-credentials: false`. Pre-Commit-Hook erkennt zusätzlich `sk_/rk_live|test_`, `whsec_`, `AKIA…`, `github_pat_`.
**Nicht gebaut:** —

## 2026-11-22 — fix(db): Sortier-Lookup ohne Prototyp-Schlüssel, Refresh-Token gehasht
**Was:** Audit 🟡: `ORDER_BY[sort]` mit `__proto__` gab 500, negatives `limit` ebenso → `Object.hasOwn` und `clampInt`. `refresh_tokens` im Pseudonymisierungs-Schema speichert `token_hash` statt Klartext.
**Nicht gebaut:** SQL nicht gelaufen.

## 2026-11-22 — fix(lastschutz): Login fail-closed, Mail-Limit pro Empfänger, Ports lokal
**Was:** Audit 🟡: Rate-Limit war bei Redis-Ausfall überall offen, auch beim Login → `@AuthRoute()` mit eigenem Throttler, der dann 429 liefert. Öffentliches Formular: höchstens 3 Bestätigungen pro Empfänger und Tag. `routenklassen-schotten` und `compose-web-ws-jobs-tools` binden auf 127.0.0.1 (sonst fälschbares X-Forwarded-For an Caddy vorbei).
**Nicht gebaut:** Empfänger-Limit nur im Speicher (Redis-Hinweis).

## 2026-11-22 — fix(auth): kleine Härtungen in Token-, Passwort- und Mail-Snippets
**Was:** Audit 🟡: Gast-Token mit Ablauf (90 Tage) und Hinweis auf `no-referrer`/`replaceState`; Refresh-Rotation erklärt die zweite Abfrage für die Wiederverwendungs-Erkennung; bcrypt lehnt Passwörter > 72 Byte ab (wurden still abgeschnitten); Mail-`button()` nur absolute https/http/mailto-Links.
**Nicht gebaut:** bcrypt-Snippet nicht gelaufen (kein bcrypt lokal).

## 2026-11-22 — fix(db): Ledger nimmt nur positive ganze Beträge, Ausgeben idempotent
**Was:** Audit 🟠: `spendCoins(u, -500)` schrieb 500 gut, kein Idempotency-Key beim Ausgeben. Jetzt `assertAmount` (sichere positive Ganzzahl bis 2^31−1), `spendCoins(…, idempotencyKey)`, Schema `CHECK (amount <> 0)`.
**Nicht gebaut:** nicht gegen Postgres gelaufen.

## 2026-11-22 — fix(devops): Dockerfile endet mit prod, .dockerignore, Backups verschlüsselt
**Was:** Audit 🟠: Letztes Ziel war `dev` (root, `COPY . .` samt `.env`), keine `.dockerignore`, Backups unverschlüsselt im Projektordner. Jetzt build → dev → prod, `Dockerfile.dev-und-prod.dockerignore`, Backups mit `umask 077`, age-Verschlüsselung (ohne Empfänger Abbruch), Zielordner außerhalb des Projekts.
**Nicht gebaut:** Sidecar lädt `age` beim Start per `apk add` (braucht Netz).

## 2026-11-22 — fix(db): RLS mit getrennter Owner- und App-Rolle
**Was:** Audit 🟠: Die App-Rolle besaß die Tabellen (konnte RLS abschalten), Migrationen liefen als App-Rolle, `users.role` war für die App schreibbar (Admin per UPDATE), die Produktions-Compose verband sich als Superuser. Jetzt `ref_rls_owner` besitzt, `ref_rls_app` NOBYPASSRLS mit DML und ohne Schreibrecht auf `role`; Prüfungen erwarten 42501. Compose: `shop` nur für Migrationen (eigener `migrate`-Dienst), API/Worker als `shop_app`, `target: prod`, Caddy mit nosniff und CSP-Grundlinie.
**Nicht gebaut:** SQL nicht gegen psql gelaufen; Compose braucht ≥ 2.23 (Inline-`configs`).

## 2026-11-22 — fix(zahlung): Betrag, Währung, livemode und Bestand vor dem Abbuchen prüfen
**Was:** Audit 🟠: `authorize()` verglich Betrag/Währung nicht, Test-Events wurden in Produktion angenommen, Auto-Capture ohne Bestandsprüfung buchte ein Unikat zweimal ab. Jetzt Abweichung → `held`, `livemode` muss zum Schlüssel passen (sonst 400), `takeStock` (alles oder nichts, `FOR UPDATE`, idempotent) vor dem Capture, bei Fehlschlag zurück.
**Nicht gebaut:** SQL-Geschwister `order_authorized()` im `.sql` prüft Betrag/Währung noch nicht.

## 2026-11-22 — fix(uploads): Roh-Upload privat, sharp begrenzt, Fehlschlag räumt auf
**Was:** Audit 🟠: Der unverarbeitete Upload lag schon unter dem öffentlichen Schlüssel (mit EXIF/GPS), sharp ohne Pixel-Limit (Bild-Bombe), gescheiterte Dateien blieben. Jetzt `raw/<id>` → öffentlich erst nach Verarbeitung, `limitInputPixels: 40e6`, `failOn: 'error'`, Fehlschlag löscht Roh-Datei und markiert. Demo mit gefälschtem PNG und 10000×10000-Bombe.
**Nicht gebaut:** —

## 2026-11-22 — fix(auth): Feldverschlüsselung mit GCM, Such-Hash per HMAC
**Was:** Audit 🟠: AES-256-CBC ohne MAC, Entschlüsselungsfehler wurden zu `null`, Such-Hash `sha256(email + salt)`. Jetzt `0x01 | IV | Chiffrat | Tag` mit AES-256-GCM (wirft bei Manipulation/falschem Schlüssel), Such-Hash HMAC-SHA256 mit eigenem Schlüssel.
**Nicht gebaut:** kein Migrationshelfer für alte CBC-Daten, keine AAD.

## 2026-11-22 — fix(echtzeit): Spiel-Schwärzung gilt auch für Zuschauer
**Was:** Audit 🟠: `join_game` ohne Prüfung, Zuschauer sahen das ungeschwärzte Brett – mit Zweitkonto sah man die Züge des Gegners. Jetzt `canJoin` beim Beitritt, Zuschauer geschwärzt solange das Spiel läuft. Secret als Parameter statt Konstante.
**Nicht gebaut:** —

## 2026-11-22 — fix(auth): keine Secret-Fallbacks, Dev-Login nie in Produktion
**Was:** Audit 🟠: `JWT_SECRET ?? 'demo-secret…'` plus `DEV_LOGIN` stellte 7-Tage-Owner-Tokens aus, auch in Produktion; `JWT_SECRET ?? ''` signierte mit leerem Schlüssel (jeder konnte `role: admin` fälschen). Beide werfen jetzt ohne Secret (≥ 32 Zeichen), Dev-Modul wirft bei `NODE_ENV=production`. Token ohne `exp` gilt als abgelaufen, `/auth/me` für gelöschte Nutzer 401.
**Nicht gebaut:** keine Sperrliste im Cookie-Snippet, nur Verweis.

## 2026-11-22 — fix(echtzeit): Socket.IO-Adapter nimmt die User-ID aus dem JWT
**Was:** Audit 🔴: `socket.join('user:' + handshake.auth.userId)` – jeder Client konnte sich als beliebiger Nutzer ausgeben und dessen Benachrichtigungen lesen. Jetzt `io.use()` mit HS256-Prüfung, Raum nur aus `socket.data.userId`; Demo prüft, dass ein gefälschtes `auth.userId` abgewiesen wird.
**Nicht gebaut:** nicht gegen Redis gelaufen.

## 2026-11-22 — fix(echtzeit): Chat-Gateway prüft Sperren, Ablauf, Mitgliedschaft und drosselt
**Was:** Audit 🔴: Nur das JWT beim Verbinden wurde geprüft; Sperre fehlte (nur Kommentar), Sockets wurden nie getrennt, Entfernte bekamen weiter `new_message`, kein Rate-Limit, JWT-Secret hart im Code. Jetzt: Status-Check beim Handshake, pro Event ID-Regex + `exp` + Token-Bucket (10/5 s) + Mitgliedschaft, `disconnectUser`/`removeMember` mit `socketsLeave`, Secret per `registerAsync` (≥ 32 Zeichen). Django-Variante: `topic_visible` wirft `NotImplementedError` (Platzhalter), Rechte in `deliver` neu geprüft, max. 50 Topics.
**Nicht gebaut:** Django-Variante nur `py_compile`.

## 2026-11-22 — fix(devops): Mandanten-Stacks ohne Superuser und MinIO-Root
**Was:** Audit 🔴: Jede Mandanten-API lief mit dem Postgres-Superuser und den MinIO-Root-Zugangsdaten – eine Lücke bei einem Mandanten öffnete alle Datenbanken und Buckets, RLS war umgangen. Jetzt `tenant_${TENANT_SLUG}` mit eigenem Passwort und ein Bucket-gebundener MinIO-Nutzer, Admin-Zugang nur im `init`-Container. Ports auf `127.0.0.1`, MinIO-Images auf RELEASE-Tags. Das .sh erzeugt die neuen Passwörter. `compose config -q` für beide Dokumente grün.
**Nicht gebaut:** Die Standard-API in Dokument 1 nutzt weiter `DB_USER` (Admin); Image-Tags nicht gegen Docker Hub bestätigt.

## 2026-11-22 — fix(tools): Admin-CLI ohne unquotierten Befehl und ohne Override
**Was:** Audit 🟡: `$cmd` lief unquotiert, `SET_ADMIN_CMD` aus der Umgebung bestimmte, wer das Passwort bekommt. Jetzt Bash-Array, Override entfernt, `ADMIN_CLI_DRY_RUN=1` zeigt nur die Passwortlänge.
**Nicht gebaut:** —

## 2026-11-22 — fix(frontend): Token nur an eigene Origins, Roh-HTML benannt, SRI, Platzhalter-Hash
**Was:** Audit 🟡: `useAuthedMediaSrc` schickte das Bearer-Token an jede URL → nur eigene Origin, sonst einfaches `src`. `html`/`fallback` heißen `trustedHtml`/`trustedFallbackHtml`. Lenis/GSAP-Importmap mit `integrity` für alle sechs Module (in Chromium geprüft, manipulierter Hash blockiert). `passwort-schirm`: committeter SHA-256 durch Hash von "beispiel" ersetzt, Kommentar: Sichtschutz, kein Zugriffsschutz.
**Nicht gebaut:** Git-Historie nicht umgeschrieben, der alte Hash steht weiter drin.

## 2026-11-22 — fix(testing): Lasttest-Modus nie in Produktion
**Was:** Audit 🟡: Mit geleakter `.env` hätte der Lasttest-Schlüssel in Produktion Rate-Limits umgangen und Coins gutgeschrieben. `loadtestEnabled()` ist bei `NODE_ENV=production` immer aus, `checkLoadtestAtStartup()` wirft dort bei `LOADTEST_MODE=true` und warnt sonst.
**Nicht gebaut:** —

## 2026-11-22 — fix(llm): Agent-Tools gegen Prompt-Injection und Schlüssel-Abfluss
**Was:** Audit 🟡: `executePending` nahm jedes Pending-Objekt vom Client → `PendingStore` serverseitig, Lookup per id und Sitzung, einmalig; Change-Tools brauchen `describe()`. `remember`/`forget` sind Change-Tools (eingeschleuster Text würde sonst dauerhaft Teil jedes Prompts). Registry: `envVar` nur `*_API_KEY`, `baseURL` https (http nur localhost), sonst ging z. B. `DATABASE_URL` als Bearer an fremde Hosts. `pkill -f`-Muster escaped. llama-Startskript: `mktemp -d` statt vorhersagbarem `/tmp`.
**Nicht gebaut:** `PendingStore` nur im Speicher (Kommentar: DB/Redis im echten Projekt).

## 2026-11-22 — fix(frontend): CSP mit Nonce als Standard
**Was:** Audit 🟠: Die Vorlage nutzte `script-src 'self' 'unsafe-inline'` und schützte damit auf Seiten mit Nutzerinhalten nicht vor XSS. Standard ist jetzt Variante A: `proxy.ts` (Next 16) mit Nonce pro Anfrage, `'strict-dynamic'`; Variante B nur noch für rein statische Seiten. Hinweis auf `frame-src` für das YouTube-Snippet.
**Nicht gebaut:** Variante A nur typgeprüft, nicht unter `next build` gelaufen.

## 2026-11-22 — fix(architektur): Chat-Tools tragen die Identität des Nutzers
**Was:** Audit 🟠: `httpApi` rief die eigene API ohne Cookie/Token auf; die Routen mussten dafür offen sein, ein per Prompt-Injection gelenktes Tool handelte als Confused Deputy. Jetzt reicht `httpApi(base, auth)` Cookie/Authorization des Chattenden weiter und lehnt fremde Origins ab; Tools haben `kind: 'read' | 'change'`, `start_run` ist `change` mit `describe()` (Bestätigung per tool-calling-agent-loop-mit-bestaetigung). Demo-Server antwortet ohne Cookie 401.
**Nicht gebaut:** —

## 2026-11-22 — fix(frontend): Toast-Link nur http(s)
**Was:** Audit 🟠: `href` aus fremden Daten (Socket-Events) ging ungeprüft ins `<a>` → `javascript:` beim Klick. `safeHref()` lässt nur http/https durch, sonst Toast ohne Link.
**Nicht gebaut:** —

## 2026-11-22 — fix(frontend): safeNext vergleicht Origins statt Präfixe
**Was:** Audit 🟠: `startsWith('/') && !startsWith('//')` ließ `/\evil.com`, Tab/Zeilenumbruch (`/%09/evil.com` nach URLSearchParams) und `/.//evil.com` durch → Open Redirect nach dem Login. Jetzt `new URL(next, 'http://intern.invalid')`, nur gleicher Origin und kein `//`-Pfad, sonst Fallback. Inline-Prüfung in `spa-routen-waechter.tsx` nutzt dieselbe Funktion. Tests für alle Umgehungen.
**Nicht gebaut:** keine gemeinsame Datei für beide Varianten (Top-Level-Checks der .ts liefen beim Import).


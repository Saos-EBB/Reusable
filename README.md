# Nachschlagewerk

- [Datenbank](#db)
- [Backend](#backend)
- [Frontend](#frontend)
- [Software-Architektur](#architektur)
- [DevOps](#devops)
- [Testing](#testing)
- [Algorithmen und Datenstrukturen](#algorithmen)
- [Tools](#tools)
- [Spieleentwicklung](#gamedev)
- [LLM](#llm)

<a id="db"></a>
## Datenbank (`db/`)

### buchungen-nummern

- [Guthaben-Ledger mit Buchungsjournal und Idempotency-Key](db/buchungen-nummern/guthaben-ledger-idempotent/) `py sql ts` – Saldo-Tabelle plus Journal; Idempotency-Key mit Unique-Index (auch beim Abbuchen) verhindert Doppelbuchungen, Zeilensperre bzw. bedingtes UPDATE verhindert Überziehen, Beträge nur als positive ganze Zahlen. Die TS-Demo läuft nur bei direktem Aufruf mit `SNIPPET_DEMO=1` und in einem eigenen Schema `demo_ledger`. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.
- [Fortlaufende Nummern ohne Lücken (Zählertabelle statt Sequenz)](db/buchungen-nummern/lueckenlose-nummern-zaehlertabelle/) `sql ts` – Zähler pro Jahr per Upsert in derselben Transaktion wie die Rechnung hochzählen; Rollback gibt die Nummer zurück. Demo (ts) nur mit `SNIPPET_DEMO=1` bei direktem Aufruf, im eigenen Schema. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.
- [Gutschrift bei Erstattung oder Chargeback zurückholen](db/buchungen-nummern/rueckbuchung-bei-erstattung/) `ts` – Unter `FOR UPDATE` auf der Saldo-Zeile wird höchstens der Rest abgezogen (`max(0, min(saldo, betrag))`), idempotent per Key. Die Rückbuchung wird auch mit 0 gebucht und sperrt als Marker eine verspätete Gutschrift derselben Zahlung.

### dateispeicher

- [Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)](db/dateispeicher/atomares-schreiben-temp-rename/) `cpp cs java py ts` – Temp-Datei mit Zufallssuffix im selben Verzeichnis schreiben und per rename aufs Ziel legen; ein Abbruch hinterlässt nie eine halbe Datei.
- [JSON-Datei-Store: eine Datei pro Datensatz, atomar geschrieben](db/dateispeicher/json-datei-store/) `ts` – Storage-Interface mit Dateisystem-Implementierung: Suche über die volle id (16 Hex) im Dateinamen, exakter Vergleich, Status als Unterordner, update() liest frisch und mischt den Patch ein.
- [SQLite mit bun:sqlite: idempotentes Schema beim Start, drei Query-Helfer, Upsert](db/dateispeicher/sqlite-schema-und-query-helfer/) `sql ts` – Schema per CREATE TABLE IF NOT EXISTS bei jedem Öffnen, one/many/run mit benannten Parametern, Upsert, INSERT OR IGNORE und NULL-sicherer Unique-Index (COALESCE) mit INSERT OR IGNORE.

### datenschutz-loeschung

- [DSGVO über Hooks pro App: Export und Löschung mit Abdeckungstest](db/datenschutz-loeschung/dsgvo-hooks-pro-app/) `py` – Jede App liefert Export- und Lösch-Hooks samt Tabellenlisten; der Privacy-Dienst ruft alle in fester Reihenfolge, ein Test prüft die Abdeckung aller Tabellen mit User-Bezug.
- [DSGVO-Löschung in zwei Stufen: Soft-Delete, dann Pseudonymisierung per DB-Funktion und Cron](db/datenschutz-loeschung/soft-delete-und-pseudonymisierung/) `sql ts` – Löschen setzt nur deleted_at; nach 30 Tagen listet eine View die fälligen Konten und ein nächtlicher Job ruft pseudonymize_user() auf. Demo (ts) nur mit `SNIPPET_DEMO=1` bei direktem Aufruf, im eigenen Schema. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.

### indizes-abfragen

- [Listen-Filter als reine Funktion bauen (WHERE, Parameter, ORDER BY)](db/indizes-abfragen/dynamischer-sql-filter-als-reine-funktion/) `sql ts` – buildProductFilter(query) liefert Bedingungen, Positionsparameter und eine Sortierung aus fester Tabelle; ohne Datenbank testbar. Demo nur mit `SNIPPET_DEMO=1` bei direktem Aufruf, Datenbankteil im Schema `demo_filter`. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.
- [Seitenweise Listen mit Keyset-Cursor (opak, base64url) statt OFFSET](db/indizes-abfragen/keyset-pagination-opaker-cursor/) `sql ts` – Listen liefern { data, nextCursor }; der Cursor ist ein base64url-Paar aus Sortierwert und ID, die nächste Seite fragt per Zeilenvergleich danach. Demo (ts) nur mit `SNIPPET_DEMO=1` bei direktem Aufruf, im eigenen Schema. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.
- [Partielle Indizes, partielle Unique-Indizes und Trigram-Suche](db/indizes-abfragen/partielle-indizes-und-trigram-suche/) `sql` – Indizes auf die Zeilen begrenzen, die Abfragen wirklich treffen; partielles UNIQUE für Teil-Eindeutigkeit; GIN-Trigram-Index für ILIKE-Suche. Demo mit Prüfungen in *.demo.sql (löscht Daten, nur Wegwerf-DB, Schema demo_*); die .sql-Datei ist nur Schema.
- [Fallstrick: dataSource.query liefert bei UPDATE/DELETE … RETURNING [rows, rowCount]](db/indizes-abfragen/typeorm-raw-query-returning-form/) `ts` – TypeORMs Raw-Query gibt bei UPDATE/DELETE … RETURNING ein Tupel aus Zeilen und Anzahl zurück; der Helfer rowsOf normalisiert das. Demo (ts) nur mit `SNIPPET_DEMO=1` bei direktem Aufruf, im eigenen Schema.

### mandanten-rls

- [Mandant anlegen per Kommando: eigene DB, eigene Rolle, erzeugte Schlüssel](db/mandanten-rls/mandant-anlegen-eigene-db-rolle/) `py sql` – Ein Kommando legt Rolle und Datenbank an, entzieht PUBLIC die Rechte, installiert Admin-Extensions, migriert als Mandanten-Rolle und gibt den .env-Block mit erzeugten Schlüsseln aus. Bei Fehler wird nur Selbstangelegtes entfernt (nie ein bestehender Mandant).
- [Row-Level-Security mit SET LOCAL auf einer festgehaltenen Verbindung](db/mandanten-rls/rls-set-local-pinned-connection/) `sql ts` – RLS-Policy liest den User aus app.current_user_id; withRls() setzt ihn transaktionslokal und führt die Abfragen auf genau dieser Verbindung aus; Anwendungs-Rolle ohne Besitz, nur DML, users.role für sie nicht schreibbar. Demo nur mit `SNIPPET_DEMO=1` bei direktem Aufruf (Import löscht nichts). Schutz gegen vergessene WHERE-Klauseln, nicht gegen SQL-Injection.

### migrationen

- [Migrationen als wiederholbares, reines SQL schreiben](db/migrationen/idempotente-sql-migrationen/) `sql` – Jede Migration lässt sich mehrfach einspielen: IF NOT EXISTS, CREATE OR REPLACE, DROP … IF EXISTS vor CREATE TRIGGER, Enum-Typen im DO-Block.
- [Eigener Migrations-Runner für nummerierte SQL-Dateien](db/migrationen/migrations-runner-sql-dateien/) `dockerfile sh sql ts` – Ein kleines Skript spielt alle migrations/NNN_*.sql in Reihenfolge ein und merkt sich Eingespieltes in einer Tabelle; mit Advisory-Lock für parallele Containerstarts oder als Init pro Mandanten-DB.

### postgis-suche

- [Umkreissuche mit PostGIS (ST_DWithin auf geography)](db/postgis-suche/postgis-umkreissuche/) `sql ts` – Profile tragen eine geography-Punkt-Spalte; gesucht wird mit ST_DWithin in Metern über einen GiST-Index, wahlweise mit Entfernungs- und Interessen-Score in einer Query.
- [Profilsuche ohne Privatsphäre-Orakel](db/postgis-suche/suche-ohne-privatsphaere-orakel/) `ts` – Jeder Suchfilter trägt die Freigabe des Felds im WHERE (`show_age = true AND …`), sonst lässt sich ein verborgener Wert durch Abtasten zurückrechnen. Die Umkreissuche hängt an der Freigabe der Stadt, die Entfernung geht nur in Stufen raus.

### seeds

- [Demo-Daten per YAML, idempotente Seeds und "Alter" der Daten nachstellen](db/seeds/idempotente-demo-seeds/) `sh ts yml` – Demo-User und Beziehungen stehen in YAML, die Seeds überspringen Vorhandenes, und ein letzter Schritt staucht Zeitstempel auf das gewünschte Alter der Installation. Ohne Argument nur Aufrufhilfe; `demo` (löscht Tabellen) läuft nur in Datenbanken, die auf `_demo` enden.
- [Seed-Skript: CSV in 500er-Batches mit generierten Platzhaltern einfügen](db/seeds/seed-batch-insert-mit-platzhaltern/) `sql ts` – CSV lesen, in Blöcke zu 500 teilen und pro Block ein INSERT … VALUES ($1,…),($7,…) ON CONFLICT DO NOTHING schicken; dazu unnest- und COPY-Variante.

### sperren-nebenlaeufigkeit

- [Transaktions-Advisory-Lock pro Schlüssel oder Paar](db/sperren-nebenlaeufigkeit/advisory-lock-pro-schluessel/) `py sql ts` – pg_advisory_xact_lock auf einen Schlüssel oder ein sortiertes Paar lässt parallele Buchungen bzw. Likes nacheinander laufen. Paar-Sperre setzt READ COMMITTED voraus.
- [Bestand atomar abziehen (CTE, FOR UPDATE, nie unter 0)](db/sperren-nebenlaeufigkeit/bestand-abziehen-mit-cte-und-sperre/) `sql ts` – Ein Statement summiert die Mengen, sperrt die Bestandszeilen, zieht mit GREATEST ab und liefert die Fehlmenge per RETURNING. Statusübergang nur aus `held`, doppelter Aufruf zieht nichts ab. Die Bestandsprüfung läuft unter sortierter `FOR UPDATE`-Sperre in derselben Transaktion wie der Capture, so bekommt beim letzten Stück nur einer den Zuschlag.
- [Zeile beim ersten Zugriff anlegen, ohne dass parallele Requests kollidieren](db/sperren-nebenlaeufigkeit/erstanlage-parallel-on-conflict/) `sql ts` – INSERT … ON CONFLICT DO NOTHING RETURNING: nur wer die Zeile wirklich angelegt hat, bucht die Folgeaktion.
- [Frist und Nutzeraktion konkurrieren: Zeile sperren, Frist atomar einlösen](db/sperren-nebenlaeufigkeit/frist-unter-sperre-einloesen/) `ts` – Bestätigen und Verfallen (Timer plus Cron auf mehreren Instanzen) sperren zuerst dieselbe Zeile; der Verfall löst die Frist per `UPDATE … WHERE deadline <= now()` ein, nur ein Lauf gewinnt. Events gehen erst nach dem Commit raus. Beispiel: Reservierung mit Frist.
- [Freie Einträge an parallele Käufer verteilen mit FOR UPDATE SKIP LOCKED](db/sperren-nebenlaeufigkeit/skip-locked-zuteilung/) `sql ts` – Freie Lizenz-Keys werden per FOR UPDATE SKIP LOCKED zugeteilt, sodass parallele Annahmen verschiedene Keys bekommen.
- [Statusübergang im SQL absichern: UPDATE … WHERE status = erwartet](db/sperren-nebenlaeufigkeit/sql-guarded-statusuebergang/) `sql ts` – Der erwartete Ausgangsstatus steht im WHERE des UPDATE … RETURNING; wer keine Zeile trifft, hat das Rennen verloren (409).
- [FOR UPDATE über den externen Aufruf halten und Fehler außerhalb protokollieren](db/sperren-nebenlaeufigkeit/zeilensperre-ueber-externen-aufruf/) `sql ts` – Die Bestellzeile bleibt über den Aufruf des Zahlungsdienstes gesperrt; ein Dienstfehler rollt zurück und wird danach außerhalb der Transaktion protokolliert.

### trigger-constraints

- [Append-only-Protokolltabelle per Trigger erzwingen](db/trigger-constraints/append-only-tabelle-per-trigger/) `sql` – Ein BEFORE UPDATE OR DELETE-Trigger macht eine Protokolltabelle unveränderbar; einzige Ausnahme ist das SET NULL beim Löschen des Akteurs (nur im FK-Trigger-Kontext, ein direktes `UPDATE ... SET actor_id = NULL` wird abgelehnt).
- [Geschäftsregeln als CHECK-, partielle Unique- und EXCLUDE-Constraints](db/trigger-constraints/check-constraints-als-geschaeftsregeln/) `sql` – Wertelisten, Summen, Wenn-dann und Genau-dann-wenn als CHECK, höchstens-eine-Zeile als partieller Unique-Index, eine offene Anfrage pro Paar als EXCLUDE.
- [Durchschnitt und Anzahl per Trigger mitführen](db/trigger-constraints/denormalisierter-aggregatwert-per-trigger/) `sql` – rating_avg und rating_count stehen am Produkt und werden von einem AFTER-Trigger auf der Bewertungstabelle neu berechnet.
- [Trigger für Regeln, die nie umgangen werden dürfen](db/trigger-constraints/trigger-sammlung-geschaeftsregeln/) `sql` – Sammlung: updated_at, Audit bei Flag-Änderung, nur eine aktuelle Version pro Typ, Daten nur mit Einwilligung, Widerruf löscht (Prüfung mit `FOR SHARE`, Race-Test am Dateiende), Paar sortieren; dazu der Preis doppelt geführter Regeln.

<a id="backend"></a>
## Backend (`backend/`)

### auth

- [Admin-Eingriffe: Audit-Zeile mit Ergebnis, Übernahme-Regel am Zielkonto](backend/auth/admin-eingriffe-audit-und-uebernahmeschutz/) `sql ts` – Owner-Konten nie, Admin-Konten nur durch den Owner ändern (Mail, Passwort-Reset, Sperre). Jede Aktion schreibt best-effort eine Audit-Zeile mit dem Ergebnis im Namen (`…_sent`/`…_failed`); fehlt die Tabelle, bleibt die Aktion gültig und der Fehler steht im Log.
- [API-Auth als Standard "eingeloggt", offene Routen ausdrücklich, Rollen mit Rangfolge](backend/auth/auth-default-login-und-csrf/) `py` – Die API verlangt für jede Operation eine Session; offene Routen wählen ausdrücklich `auth=None` oder `auth=require_csrf`.
- [bcrypt in eigenem Worker-Thread-Pool (piscina) mit Rehash beim Login](backend/auth/bcrypt-worker-thread-pool/) `ts` – Passwort-Hashing läuft in einem eigenen Thread-Pool, damit es weder den Event-Loop noch den libuv-Pool (DNS, fs, zlib) belegt; Passwörter über 72 Byte werden abgelehnt statt abgeschnitten.
- [Verschlüsselte E-Mail-Spalte mit Hash für die Suche](backend/auth/feldverschluesselung-mit-such-hash/) `py ts` – Die E-Mail steht nie im Klartext in der DB (AES-256-GCM, Manipulation wirft); gesucht wird über eine zweite Spalte mit HMAC-SHA256 und eigenem Schlüssel. Die TS-Fassung liest Altbestand (CBC ohne Präfix `v2:`) weiter und stellt ihn beim Lesen auf GCM um.
- [Login für eine kleine Serverless-Seite: Passwort pro Person aus env, HMAC-signiertes Cookie](backend/auth/hmac-cookie-session-serverless/) `js` – Passwörter kommen als `Name:Passwort`-Liste aus einer env-Variablen; die Sitzung steckt in einem signierten Cookie. Passwörter ohne Kommas; ein Eintrag ohne `Name:Passwort` bricht laut ab.
- [Signierter Link-Token für Zugriff ohne Konto](backend/auth/hmac-token-fuer-gastzugang/) `ts` – Gäste bekommen Zugang zu genau einer Bestellung über einen Token aus Ablaufdatum und HMAC-SHA256 der Bestell-ID (kein Speichern nötig, läuft nach 90 Tagen ab).
- [JWT im httpOnly-Cookie, ohne cookie-parser](backend/auth/httponly-session-cookie/) `ts` – Login setzt das JWT in ein `httpOnly`, `SameSite=Lax` Cookie; die Antwort enthält nur Anzeige-Daten. JWT_SECRET ist Pflicht. Secure ist Standard (nur `COOKIE_INSECURE_DEV=1` schaltet es für lokales http ab); JSON-Body höchstens 1 MB.
- [JWT-Guard mit Redis-Cache für Rolle und Sitzungsstand und sofort wirkender Sperrliste](backend/auth/jwt-guard-redis-user-cache-banliste/) `ts` – Der Guard prüft das Token und fragt dann in einem Redis-Roundtrip (`MGET`) Rolle/`session_version` und die Sperrliste ab; die Rolle kommt nie aus dem Token. Bei Redis-Ausfall liefert eine DB-Abfrage auch den Bann, ein Passwortwechsel beendet alte Sitzungen, der WebSocket-Handshake nutzt dieselbe Prüfung.
- [Login per E-Mail-HMAC ohne Zeitunterschied und sparsame Session-User-Abfrage](backend/auth/login-ohne-timing-leck/) `py sql` – Unbekannte Adressen kosten genauso einen Passwort-Hash wie bekannte; der Session-User kommt samt Profil aus einer ausgeschriebenen SQL-Abfrage.
- [Refresh-Token-Rotation mit gehashtem Token und httpOnly-Cookie](backend/auth/refresh-token-rotation-cookie/) `ts` – Login gibt ein kurzes Access-Token (15 min) und ein zufälliges Refresh-Token aus; in der DB liegt nur dessen SHA-256.
- [Registrierung ohne Konto-Enumeration](backend/auth/registrierung-ohne-konto-enumeration/) `ts` – Neue und bestehende Adresse bekommen dieselbe Antwort in etwa derselben Zeit (Passwort-Hash vor der Existenzprüfung). Der Inhaber einer bestehenden Adresse erhält eine Hinweis-Mail; Mailfehler und Unique-Rennen ändern die Antwort nicht.
- [Rollen-Guard über Metadaten-Decorator (`@Roles`) mit Vererbung owner → admin](backend/auth/rollen-guard-mit-decorator/) `ts` – `@Roles('admin')` legt Metadaten an Handler oder Controller, der `RolesGuard` liest sie mit dem Reflector und vergleicht mit `req.user.role`.
- [Passwort-Hash mit scrypt aus der Node-Standardbibliothek](backend/auth/scrypt-passwort-hash-ohne-abhaengigkeit/) `ts` – `hashPassword` erzeugt Salt, rechnet scrypt und speichert alles in einem selbstbeschreibenden String `scrypt$N$salt$hash`. Hash-N höchstens 2^16, Passwort höchstens 1024 Zeichen.
- [Ein globales JWT-Modul mit Secret als `KeyObject`](backend/auth/shared-jwt-module-keyobject/) `ts` – Statt die JWT-Registrierung in 14 Modulen zu kopieren, gibt es ein `@Global()`-Modul; das Secret ist ein KeyObject statt String.
- [Zwei-Faktor-Login mit TOTP, Replay-Schutz und einmaligen Backup-Codes](backend/auth/totp-2fa-mit-backup-codes/) `py` – Ein Code gilt nur, wenn sein Zeitschritt neuer ist als der zuletzt benutzte; Backup-Codes liegen nur als HMAC in der DB und werden im prüfenden UPDATE entfernt.
- [Zustandslose Mail-Tokens mit eigener Laufzeit auf Basis von Djangos Token-Generator](backend/auth/zeitlich-begrenzte-tokens-ohne-tabelle/) `py` – Tokens für Passwort-Reset und E-Mail-Bestätigung kommen aus Djangos `PasswordResetTokenGenerator` mit eigenem Höchstalter und eigenem Salt.

### bots-integrationen

- [Schlanke API-Clients: GraphQL per fetch, Login-Token im Modul cachen](backend/bots-integrationen/api-clients-graphql-und-token-login/) `ts` – Eine Funktion postet GraphQL als JSON; ein REST-Client meldet sich einmal an, cached das Token und loggt sich bei 401 neu ein.
- [Discord-Bot: Prefix-Kommandos als Objekte in einer Registry-Map](backend/bots-integrationen/discord-bot-command-registry/) `ts` – Jedes Kommando ist ein Objekt in einer Map; der Message-Handler schneidet das Prefix ab, schlägt nach und fängt Fehler, die Hilfe entsteht aus der Map.
- [Discord-Embeds: Längenlimits einhalten, DM mit Fallback](backend/bots-integrationen/discord-embed-limits-und-dm-fallback/) `ts` – Feldwerte zeilenweise auf 1024 Zeichen kürzen, Embeds in Zehnerblöcken per DM senden, bei geschlossenen DMs (Code 50007) im Kanal antworten.
- [Discord-Musik: yt-dlp als Kindprozess, Warteschlange pro Server](backend/bots-integrationen/discord-musik-mit-yt-dlp/) `ts` – yt-dlp schreibt Audio auf stdout in den Voice-Player; Zustand pro Guild in einer Modul-Map, bei Idle startet der nächste Titel.
- [Release-Polling: Source-Interface, Registry, „nur Neues speichern“, Fehler pro Quelle sammeln](backend/bots-integrationen/quellen-interface-und-polling/) `ts` – Quellen mit gemeinsamem Interface in einer Map; der Lauf speichert nur Unbekanntes (UNIQUE-Index) und sammelt Fehler pro Quelle statt abzubrechen.
- [Pipeline fetch → analyze → format → deliver mit Quellen aus einer Fabrikfunktion](backend/bots-integrationen/quellen-pipeline-mit-source-fabrik/) `ts` – Eine Fabrikfunktion erzeugt gleichartige Quellen, eine Map registriert sie; das Kommando läuft die Stufen durch und cached das teure Analyse-Ergebnis.

### caching

- [Teure Rangliste einmal rechnen, cachen und pro Aufruf nur nachprüfen](backend/caching/rangliste-cachen-und-nachpruefen/) `sql ts` – Die besten N Kandidaten pro Nutzer kurz in Redis halten; jeder Aufruf prüft nur mit einer billigen Query, welche Plätze noch zulässig sind.
- [Redis-Cache mit Sentinel für "gibt es nicht"](backend/caching/redis-cache-mit-miss-sentinel/) `ts` – Werte kurz in Redis cachen und auch „nicht vorhanden“ als Platzhalter merken, beim Schreiben löschen, bei Redis-Ausfall direkt zur DB.
- [Ein Redis-Verbindungspool pro Prozess statt pro Thread/Task](backend/caching/redis-pool-pro-prozess-teilen/) `py` – Eine Pool-Klasse mit Cache auf Modulebene gibt Djangos Cache-Objekten für dieselbe URL immer denselben Redis-Pool.
- [Häufige Schreibzugriffe bündeln: last_active_at über Redis und Minuten-Flush](backend/caching/schreib-batching-last-active/) `sql ts` – Der Guard schreibt den Zeitstempel nur nach Redis; ein Minuten-Job überträgt alles mit einem UPDATE … FROM unnest(...).
- [Sessions in DB + Cache, die bei Redis-Ausfall aus der DB weiterlaufen](backend/caching/session-store-redis-tolerant/) `py` – cached_db-Sessions mit einem Cache-Wrapper, der Fehler bei set, delete und in abfängt, damit ein toter Cache keine Requests bricht.

### echtzeit

- [Live-Ereignisse erst nach Commit senden, über einen dauerhaften Event-Loop pro Prozess](backend/echtzeit/push-nach-commit-eigener-event-loop/) `py` – push() hängt das Senden an transaction.on_commit und schickt über einen Event-Loop im Daemon-Thread; der Request wartet höchstens 1 s.
- [Socket.IO über mehrere Instanzen: Redis-Adapter und Sticky-Routing im Proxy](backend/echtzeit/socketio-redis-adapter-sticky/) `conf ts` – Der Redis-Adapter verteilt Raum-Ereignisse an alle Instanzen; nginx schickt /socket.io/ per hash $remote_addr immer zur selben Instanz; die User-ID für den Raum kommt aus dem geprüften JWT.
- [Server-Sent Events ohne Library: Kanal mit Client-Set und broadcast](backend/echtzeit/sse-kanal-im-node-http-server/) `js ts` – Response offen halten, in ein Set eintragen und bei close austragen; broadcast schreibt data-Frames an alle, der Browser liest mit EventSource.
- [Raum-Nachricht pro Empfänger zuschneiden (verdeckte Spielzüge)](backend/echtzeit/websocket-nachricht-pro-empfaenger-schwaerzen/) `ts` – Das Gateway holt die Sockets des Raums und sendet jedem eine eigene Fassung: Spieler sehen die Züge des Gegners nicht, Zuschauer erst nach Spielende; Beitritt nur nach Berechtigungsprüfung.
- [WebSocket-Server mit Auth im Handshake und Zustellung pro User](backend/echtzeit/websocket-server-auth-und-raeume/) `py ts` – Beim Verbinden prüft der Server Token bzw. Session und Banliste, trennt ungültige Verbindungen und ordnet den Socket Räumen zu (user:<id>, Unterhaltung, admin); pro Ereignis Token-Ablauf, Rate-Limit und Payload geprüft, Bann/Entfernen trennt sofort; Django-Variante prüft Session und Themenrecht vor jeder Zustellung.

### http-server

- [Vom Client mitgeschickten Chat-Auszug serverseitig prüfen](backend/http-server/client-auszug-serverseitig-pruefen/) `ts` – Jede Zeile `[Name]: Text` muss zu einer echten Nachricht derselben Person aus der Unterhaltung der beiden Beteiligten passen; bis zur Freigabe sehen den Auszug nur Beteiligte und Admins.
- [Globaler Exception-Filter mit Postgres-Fehlercodes, Request-ID und abgestuften Log-Leveln](backend/http-server/exception-filter-pg-codes/) `ts` – Ein Filter fängt alles, ordnet bekannte Postgres-Fehler HTTP-Status zu (23505/23503/23P01 → 409, 22P02 → 400, 57014 → 503), macht zu große Bodys zu 413 und 429 zu festem Text, und loggt eine Zeile mit Request-ID, Route, Status und User.
- [Formular-CSRF trotz SameSite=Lax schließen](backend/http-server/formular-csrf-trotz-samesite/) `ts` – Global nur der JSON-Parser (urlencoded nur auf der einen Formular-Route), schreibende Requests mit fremdem `Sec-Fetch-Site` bzw. Origin bekommen 403, `x-powered-by` ist aus. Der Schlüssel des Admin-Cookies enthält das Passwort, ein Passwortwechsel beendet alle Sitzungen.
- [Sauberes Herunterfahren und Keep-Alive-Zeiten hinter einem Proxy](backend/http-server/graceful-shutdown-keepalive/) `ts` – Bei SIGTERM schließt der Server sauber; ab dem Signal bekommt jede Antwort Connection: close, und keepAliveTimeout liegt über dem des Proxys.
- [Öffentliche Kunden-Dateien nur aus einem Unterordner](backend/http-server/kundendateien-nur-aus-unterordner/) `ts` – Nur `<kunde>/public/` ist erreichbar, der Name muss zu einer engen Regex passen (kein Punkt am Anfang, kein Schrägstrich, bekannte Endung), `sendFile` mit `dotfiles: 'deny'` als zweite Schranke. Jede Antwort trägt eine eigene CSP, damit ein direkt geöffnetes SVG kein Script ausführt.
- [Lokale Web-UI absichern: nur 127.0.0.1, Host-Header, eigener Header + JSON, Body vor dem Ablehnen lesen](backend/http-server/lokale-web-ui-loopback-absichern/) `py` – Standardbibliothek-Server für ein lokales Tool: Host-Prüfung gegen DNS-Rebinding, POST nur mit X-LocalAI-Header und JSON (fremde Seiten bräuchten einen Preflight, der nie erlaubt wird), Body erst lesen, dann ablehnen (sonst Verbindungsabbruch unter Windows).
- [Reiner node:http-Server: Routenmodule als Handler-Kette, JSON-Helfer, Whitelist für statische Dateien](backend/http-server/node-http-server-ohne-framework/) `ts` – Jedes Routenmodul ist eine Funktion (req, res, url, ctx) => Promise<boolean> und meldet, ob es die Anfrage bedient hat; der Dispatcher probiert sie der Reihe nach.
- [Zentrale Liste von Fehlercodes; jede Antwort hat dieselbe Form](backend/http-server/zentrale-fehlercodes/) `py` – Alle Fehler stehen in einer Tabelle code → (HTTP-Status, Bedeutung); jede Fehlerantwort ist {error, detail}, die Doku wird aus der Tabelle erzeugt.

### konfiguration

- [Schreibbare Konfigdateien über feste Namensliste statt Pfad aus der Anfrage](backend/konfiguration/config-schreiben-per-whitelist/) `ts` – Die Route nimmt nur einen Schlüssel aus einer festen Map, ein Type-Guard prüft ihn, geschrieben wird atomar mit einstufigem Backup und Wiederherstellen.
- [Gefährliche Dev-Module nur per Umgebungsvariable laden](backend/konfiguration/dev-only-modul-per-env-flag/) `ts` – Der passwortlose Demo-Login ist ein eigenes Modul, das nur in die imports-Liste gespreizt wird, wenn DEV_LOGIN=true gesetzt ist; ohne Flag existieren die Routen nicht, mit NODE_ENV=production startet die App gar nicht. Start-Notbremsen hängen an `PUBLIC_URL` statt an `NODE_ENV`: Testkasse nur auf localhost, Stripe-Testkey online bricht den Start ab, Test-Webhooks werden online mit 200 ignoriert.
- [Konfiguration laden: env mit Defaults, cwd-relative Pfade, JSON-Loader mit eigener Fehlermeldung, Example-Fallback](backend/konfiguration/konfig-laden-cwd-relativ/) `ts` – Ein config-Objekt liest env-Variablen mit ??-Defaults, Pfade hängen am Arbeitsverzeichnis, ein JSON-Loader meldet fehlende Dateien verständlich und fällt auf <name>.example.json zurück.
- [Konfig-JSON prüfen: JSON-Schema mit Ajv plus Querverweise und SKU-Kollisionen](backend/konfiguration/konfigdatei-ajv-mit-querverweisen/) `ts` – Ajv mit `allErrors` sammelt alle Schema-Fehler, danach prüft Code die Verweise (Produkt, Option, Schritt, Theme-Token) und SKU-Kollisionen über alle Produkte; Varianten entstehen als Kreuzprodukt der Optionen. Ein Test hält Schema-Enum und TS-Konstante synchron.
- [Konfiguration beim Start validieren und laut scheitern](backend/konfiguration/konfigdatei-beim-start-validieren/) `py ts` – Die Konfigdatei wird beim Start gegen ein Schema und Regeln über mehrere Felder geprüft; bei Fehlern startet das Backend nicht und listet alle Fehler mit Pfad auf.
- [Live verstellbare Werte dauerhaft speichern: Defaults im Code, JSON in XDG-Konfig, Werte einzeln prüfen](backend/konfiguration/python-einstellungen-mit-sanitize/) `py` – Ein Config-Objekt startet mit den Konstanten aus dem CONFIG-Block und überlagert sie mit ~/.config/<app>/settings.json; jeder Wert geht einzeln durch sanitize, gespeichert wird atomar.
- [Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen](backend/konfiguration/query-schema-pruefung-an-der-grenze/) `cpp cs java py ts` – Jeder Adapter beschreibt seine erlaubten Felder; checkQuery liefert typisierte Probleme (missing / unknown), beim Lauf werden fehlerhafte Einträge mit Warnung übersprungen, beim Speichern abgelehnt.

### lastschutz-robustheit

- [Bot-Schutz per Proof-of-Work (ALTCHA), jede Lösung nur einmal gültig](backend/lastschutz-robustheit/altcha-proof-of-work-einmalig/) `py` – Der Server gibt eine signierte Rechenaufgabe mit Ablaufzeit aus; beim Prüfen merkt er die Signatur per cache.add, eine zweite Verwendung scheitert.
- [Automatische Sperre nach Meldungen, die sich nicht mit Zweitkonten auslösen lässt](backend/lastschutz-robustheit/auto-sperre-nach-meldungen/) `sql ts` – Zählt nur `DISTINCT` Melder mit bestätigter Adresse und reifem Konto über offene Meldungen, sperrt nur auf Zeit und nie Owner oder Admins. Ein Retry übernimmt die vorhandene Frist.
- [Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern](backend/lastschutz-robustheit/fehlerbremse-circuit-breaker/) `cpp cs java py ts` – Higher-Order-Funktion um eine Funktion: zählt Fehler in Folge, setzt bei Erfolg zurück und wirft ab dem Limit sofort, ohne den Aufruf zu versuchen.
- [Lastabwurf: 503 statt Warteschlange bei Überlast](backend/lastschutz-robustheit/lastabwurf-503/) `conf py ts` – Middleware bzw. gunicorn-Worker zählt laufende Requests pro Instanz und antwortet über der Grenze sofort mit 503 + Retry-After; nginx stempelt die Ankunftszeit für die Deadline.
- [Öffentliche Endpunkte: Honeypot, Drosselung pro Route, strikte Validierung](backend/lastschutz-robustheit/oeffentliches-formular-absichern/) `sql ts` – Verstecktes Köderfeld (Server antwortet mit Erfolg und speichert nichts), globales Rate-Limit plus strengere @Throttle-Grenzen pro Route, ValidationPipe verwirft unbekannte Felder, Bestätigungsmails pro Empfänger begrenzt. Die SQL-Datei setzt Gesamtlimit, Cooldown je Adresse (`ON CONFLICT … WHERE`) und Tageslimit im schreibenden Statement um, gültig über alle Instanzen.
- [Rate-Limiting mit Redis, das den Redis-Ausfall einplant](backend/lastschutz-robustheit/rate-limit-mit-redis/) `py ts` – Zähler in Redis, damit das Limit über alle Instanzen gilt; bei Redis-Ausfall lässt der NestJS-Wrapper durch (und überspringt Redis 5 s), Login-Routen (@AuthRoute) sperren dagegen (fail-closed), strenge Limits (≤ 5 pro 60 s) zählen lokal im Prozess weiter (fail-local); die Django-Fassung entscheidet je Route.
- [Schotten für teure Routen: Kontingent pro Routenklasse und eigene Instanzen](backend/lastschutz-robustheit/routenklassen-schotten/) `conf ts yml` – Decorator @RouteClass markiert teure Routen, ein globaler Interceptor erlaubt pro Klasse nur N gleichzeitige Requests je Instanz (sonst 503); nginx und Compose trennen dieselben Klassen zusätzlich auf eigene Instanzen. nginx-Regexe: `~*` und `/?$`, Schrägstrich und Großschreibung umgehen die Schotten nicht.
- [Tageskontingent atomar: erst INCR, über dem Limit DECR zurück](backend/lastschutz-robustheit/tageskontingent-incr-mit-rueckbuchung/) `ts` – INCR ist Prüfen und Eintragen in einem Schritt, parallele Requests kommen nicht über das Limit. Abgelehnte Versuche geben ihren Schritt per DECR zurück; bei Redis-Ausfall entscheidet die DB-Zählung der letzten 24 h.

### mail-dokumente

- [Batch über viele Datensätze: Pausen, eine Suche pro Firma, eine DNS-Abfrage pro Domain](backend/mail-dokumente/batch-pruefung-mit-pausen-und-memoisierung/) `ts` – Der Lauf merkt sich pro Firma das Suchergebnis (auch null = erfolglos gesucht, auch aus früheren Läufen) und pro Domain das Promise der Prüfung; feste Pause zwischen externen Suchen, teure Ressource erst bei Bedarf.
- [Mailadresse per DNS prüfen (MX, Null-MX, A/AAAA-Fallback), dreiwertiges Ergebnis](backend/mail-dokumente/dns-mx-pruefung/) `ts` – Syntax prüfen, MX auflösen (Null-MX = tot), ohne MX gilt A/AAAA; DNS-Fehler wie Timeout zählen als unklar statt tot.
- [Doppelklick-Schutz: prozessweites Set laufender Schlüssel plus frisches Nachlesen](backend/mail-dokumente/doppelversand-sperre/) `ts` – Vor dem Versand wird ein Schlüssel (id/art) in ein Set eingetragen, ein zweiter Aufruf scheitert sofort; zusätzlich wird der Status frisch gelesen, bevor gesendet wird.
- [Gmail: senden per nodemailer, Entwurf per IMAP-APPEND](backend/mail-dokumente/gmail-senden-und-entwurf/) `ts` – Senden über nodemailer mit App-Passwort; ein Entwurf entsteht, indem die rohe MIME-Nachricht (MailComposer) per IMAP mit Flag \\Draft in den Entwürfe-Ordner gehängt wird.
- [IMAP nur lesend: Gesendet-Ordner finden, Envelopes holen, Textteil gezielt nachladen](backend/mail-dokumente/imap-postfach-nur-lesend/) `ts` – Ordner mit readOnly öffnen, Gesendet-Ordner über das SPECIAL-USE-Flag finden, erst nur Envelopes/Labels/UIDs holen und den Text nur für zugeordnete Mails über bodyStructure nachladen.
- [HTML-Mails aus Bausteinen, ohne API-Key als Datei-Vorschau](backend/mail-dokumente/mail-layout-und-lokale-vorschau/) `html ts` – Mails entstehen aus kleinen String-Bausteinen (layout, p, small, button, facts) mit Tabellen und Inline-Styles, Button-Links nur mit http(s)/mailto; ohne API-Key wird nichts verschickt, HTML und Anhänge landen als Dateien in einem Vorschau-Ordner.
- [Mail-Outbox: in der Transaktion einreihen, per Job senden, SKIP LOCKED](backend/mail-dokumente/mail-outbox-skip-locked/) `py` – Mails werden nur in eine Tabelle geschrieben, ein Job sendet sie stapelweise mit SELECT FOR UPDATE SKIP LOCKED; nach zu vielen Fehlversuchen bleibt die Zeile liegen und Health meldet stuck.
- [Mail-Transport als Naht: echter Adapter und Trockenlauf-Adapter, Auswahl an einer Stelle](backend/mail-dokumente/mail-transport-seam-mit-trockenlauf/) `ts` – MailTransport mit draft/send über eine fertig zusammengesetzte Nachricht; der Trockenlauf-Adapter loggt nur (lokal mit Empfänger und erstem Link, online ohne beides), eine Funktion wählt den Adapter, dispatch() kapselt bauen, zustellen, Status, Log.
- [Newsletter-Double-Opt-in: Bestätigen und Abmelden per POST-Knopf](backend/mail-dokumente/newsletter-double-opt-in-per-knopf/) `ts` – Die Links in der Mail führen auf eine Seite, die beim Laden nichts tut; erst der Knopf schickt POST mit dem Token. So lösen Link-Scanner der Mail-Programme weder Bestätigung noch Abmeldung aus.
- [PDF erzeugen](backend/mail-dokumente/pdf-erzeugen/) `ts` – Zwei Wege: HTML mit Print-CSS bauen und von Headless-Chromium als A4 drucken lassen (Playwright), oder mit pdfkit direkt in einen Buffer zeichnen (Rechnung mit Seitenumbruch und Fußzeilen).

### queues-jobs

- [Aufräumen ohne Scheduler](backend/queues-jobs/aufraeumen-ohne-scheduler/) `ts` – Der ohnehin laufende Kassen-Aufruf stößt das Löschen alter offener Bestellungen an, höchstens einmal pro Stunde und Prozess, ohne darauf zu warten; Fehler landen nur im Log.
- [Geplante Jobs auf mehreren Instanzen: genau ein Lauf pro Termin über Redis-Sperre](backend/queues-jobs/cron-lock-redis-mehrere-instanzen/) `lua ts` – Alle Instanzen planen die Cron-Jobs, vor dem Lauf holt sich jede die Sperre SET cron:<name> <token> PX … NX; nur wer sie bekommt, läuft, und die Sperre bleibt bis kurz vor dem nächsten Termin stehen.
- [DSGVO-Datenexport als Hintergrund-Job mit PDF per Mail](backend/queues-jobs/dsgvo-export-als-queue-job/) `ts` – Der Request prüft nur die Sperrfrist (einmal pro 30 Tage) und reiht einen Job ein; der Worker baut das PDF, mailt es und setzt erst dann den Zeitstempel.
- [Queue-Job so bauen, dass ein Retry nichts doppelt macht](backend/queues-jobs/idempotenter-queue-job/) `sql ts` – Beleg-Job prüft vor dem Erzeugen, ob der Beleg schon existiert, verschickt getrennt über sent_at IS NULL; mehrstufige Jobs sichern jeden Schritt einzeln ab, Unique-Constraints als zweite Sicherung.
- [Eigener Job-Runner: Registry per Decorator, Minuten-Tick, Postgres-Advisory-Lock](backend/queues-jobs/job-runner-registry-advisory-lock/) `py` – Module melden Jobs mit @job(every_minutes=…) an; ein eigener Dienst tickt jede Minute, sperrt jeden Job mit pg_try_advisory_lock und protokolliert Start, Erfolg und Fehler in einer Tabelle.
- [Lang laufende Aktion per HTTP: synchroner Lock, sofortige Antwort, Status pollen](backend/queues-jobs/lauf-zustand-fire-and-poll/) `ts` – createRunState hält idle / running / done / error / stopped plus runId; start() ist synchron und liefert null, wenn schon ein Lauf läuft (→ 409), die Arbeit läuft nach der Antwort im Hintergrund weiter.
- [Nachfass-Cron für Fristen: Überlappschutz und "nur einmal" per SQL](backend/queues-jobs/nachfass-cron-ohne-doppelte-aktionen/) `sql ts` – Ein Minuten-Cron erinnert vor Fristablauf einmal, lässt Abgelaufenes verfallen und meldet überfällige Fälle gedrosselt; ein running-Flag verhindert gestapelte Läufe, INSERT … WHERE NOT EXISTS … RETURNING ersetzt die Merkspalte.
- [Pipeline-Sperre: bestimmte Läufe schließen sich gegenseitig aus](backend/queues-jobs/pipeline-lock/) `ts` – Jede Route registriert ihren Lauf-Zustand unter einem Namen; blockedBy(name) liefert den Lauf, der den Start verhindert (Sammellauf gegen Einzelläufe).
- [Stopp-Knopf: ein AbortController pro Lauf, Signal bis in jede Schleife durchreichen](backend/queues-jobs/stoppbarer-lauf-mit-abortcontroller/) `ts` – Beim Start wird ein AbortController angelegt, die Stop-Route ruft abort(); der Runner prüft das Signal vor jedem Element und meldet stopped statt done.

### scraping

- [Firmenverzeichnis per Playwright durchsuchen (Cookie-Banner, Formular, Treffer abgleichen)](backend/scraping/browser-suche-per-formular/) `ts` – Erst Adresse per Regex aus dem Text, sonst Startseite laden, Cookie-Banner wegklicken, Suchformular absenden, Treffer per normalisiertem Firmennamen abgleichen und auf der Detailseite den mailto:-Link lesen.
- [Detail-Abrufe in Serie: bei 429 sofort aufhören, Basisdaten behalten, in Blöcken melden](backend/scraping/detail-phase-mit-rate-limit-abbruch/) `ts` – Pro Kandidat wird die Detailseite geholt; scheitert sie, bleibt der Basis-Eintrag, bei RateLimitedError werden alle weiteren Details übersprungen, ein Batcher meldet feste Blöcke.
- [Eingebetteten Seitenzustand lesen (Vue-State, Remix-Context, JSON-LD) und die __name-Falle bei Playwright](backend/scraping/eingebettete-seitendaten-statt-dom/) `ts` – Statt CSS-Selektoren liest der Scraper den Zustand, den die Seite selbst mitliefert: Zuweisung im HTML per String-Schnitt, JSON-LD, window-Global per Playwright-Poll; Callbacks für page.evaluate ohne benannte Hilfsfunktionen.
- [fetch-Wrapper mit Timeout, Browser-Headern und finaler URL](backend/scraping/fetch-mit-timeout-und-final-url/) `ts` – Ein kleiner Wrapper liefert immer { ok, status, html, finalUrl } und wirft nie; finalUrl entlarvt Weiterleitungen abgelaufener Seiten.
- [Verschwundene Einträge erkennen: billige Kandidatenwahl, teure Bestätigung, dreiwertiges Urteil](backend/scraping/offline-erkennung-zweistufig/) `ts` – Nicht mehr Gefundenes ist nur Kandidat; ein gedeckelter Einzelabruf liefert offline, online oder unknown, und nur ein geprüftes offline archiviert.
- [Scraper-Adapter-Interface mit Registry im Code](backend/scraping/scraper-adapter-interface/) `ts` – Jedes Portal ist ein Objekt mit name, kind (fetch oder browser), querySchema und scrape(options); die Registry steht im Code, die JSON-Konfiguration schaltet nur ein und aus.
- [HTML-Scraper mit dokumentierten Selektor-Annahmen und Fallback-Quelle](backend/scraping/scraper-mit-fallback-quelle/) `ts` – Die Quelle versucht zuerst eine gut lesbare Spiegelseite und fällt bei Fehler, Bot-Schutz-Seite oder null Links auf die offizielle Seite zurück; die Selektor-Annahmen stehen als Block im Dateikopf.
- [Vercel-Serverless-Funktion, die fremde Daten holt, parst und per CDN-Cache aktuell hält](backend/scraping/serverless-funktion-scrape-mit-cdn-cache/) `ts` – Eine GET-Route holt serverseitig ein fremdes HTML-Fragment, liest es per Regex zu JSON und lässt das CDN eine Stunde cachen (stale-while-revalidate ein Tag).
- [Fremdes JSON als `unknown` lesen: readPath, asString, firstText](backend/scraping/unknown-json-sicher-lesen/) `ts` – Kleine Leser navigieren durch unbekannte Strukturen und geben `undefined` statt zu werfen; `firstText` liefert das erste nicht-leere Feld aus mehreren Kandidaten.

### uploads-medien

- [Medien über das Backend ausliefern: Stream aus S3 mit Prüfung des Freigabe-Status](backend/uploads-medien/media-proxy-mit-freigabestatus/) `ts` – Der Bucket ist nie öffentlich; das Backend streamt freigegebene Dateien öffentlich und cachebar, wartende nur an Besitzer und Admins, sonst 404.
- [Datei-Upload nach Inhalt prüfen (Magic Bytes) und sicher ausliefern](backend/uploads-medien/upload-pruefung-magic-bytes/) `py ts` – Der Dateityp wird aus den ersten Bytes bestimmt (JPEG, PNG, WebP), nicht aus Name oder Browser-Header; drei Varianten: Platte + DB, Storage + Worker (Rohdatei privat unter raw/, öffentlich erst nach Neukodierung mit Pixel-Limit), Neukodieren + ffprobe + Bildhash.

### zahlung

- [Extern ausgelöste Erstattungen mit dem eigenen Protokoll abgleichen](backend/zahlung/externe-erstattungen-abgleichen/) `sql ts` – Der Webhook liefert alle Erstattungen einer Zahlung, auch die selbst ausgelösten; unter Zeilensperre werden nur die verbucht, deren Refund-ID das Protokoll noch nicht kennt.
- [Idempotency-Keys aus Fachzustand ableiten](backend/zahlung/idempotency-keys-fuer-zahlungsaufrufe/) `ts` – Jeder Zahlungsaufruf bekommt einen deterministischen Schlüssel aus Aktion und Bestell-ID; bei Teil-Erstattungen zusätzlich aus dem Stand vorher, damit Wiederholungen nicht doppelt erstatten.
- [Stripe Checkout: bezahlt nur bei `payment_status=paid`, Abo-Verlängerung per `invoice.paid`](backend/zahlung/stripe-checkout-bezahlt-und-abo/) `sql ts` – `completed` ohne `paid` (Lastschrift unterwegs) schaltet nichts frei, das Geld kommt als `async_payment_succeeded`, Fehlschlag und Ablauf als eigene Events. Abo-Zeile UNIQUE je Checkout-Session, Verlängerung mit `GREATEST` auf das neue Periodenende.
- [Zahlung erst reservieren (manual capture), bei Annahme abbuchen](backend/zahlung/stripe-reservieren-dann-abbuchen/) `ts` – Der Checkout legt die Bestellung als `pending` an und öffnet eine Session mit `capture_method: 'manual'`; erst die Annahme zieht den Bestand ab und bucht dann ab (Bestand fehlt → angehalten), Ablehnen oder Fristablauf gibt die Reservierung frei.
- [Stripe-Webhook mit Raw-Body in neutrale Zahlungs-Events übersetzen](backend/zahlung/stripe-webhook-neutrale-events/) `ts` – Der Webhook prüft die Signatur über den rohen Body und `livemode` gegen den Schlüssel und übersetzt Stripe-Events per reiner Funktion in eine eigene Union (mit Betrag und Währung), die über `metadata.kind` an das zuständige Modul geht. Body über 1 MB wird mit 413 abgelehnt, nur POST.
- [Event-Handler, die doppelte und vertauschte Zustellung aushalten](backend/zahlung/webhook-handler-duplikat-und-reihenfolge-tolerant/) `sql ts` – Jeder Zweig des Zahlungs-Event-Handlers sperrt die Bestellung, prüft den aktuellen Status und tut beim zweiten Mal nichts; falscher Betrag oder Währung → `held`; Mails und Alarme nur beim echten Übergang nach dem Commit.

<a id="frontend"></a>
## Frontend (`frontend/`)

### animation-scroll

- [Mehrstufige Animations-Sequenz mit Abbruch-Token (Laden, dann Schuss pro Icon)](frontend/animation-scroll/animations-sequenz-abbruch-token/) `js ts` – Klick startet eine Kette aus Timeouts und rAF-Schleifen; ein Token-Objekt wird beim Schließen ersetzt, und jeder Schritt prüft es und hört auf. Die TS-Fassung zielt mit einer außermittigen Mündung (Winkel-Offset) und startet den Strahl dort.
- [Ein-Punkt-Perspektive nur mit CSS-3D (vier Wände, um ihre Kante gedreht)](frontend/animation-scroll/css-3d-korridor/) `css html ts` – Ein Korridor aus vier flachen Panels, jedes so tief wie der Schacht und 90° um die Kante gedreht, die es mit der Vorderebene teilt; der Fluchtpunkt wird beim Scrollen mitgeführt.
- [Keyframe-Animationen: Puls, Schweben, Blinken, per JS injizierte Keyframes](frontend/animation-scroll/css-keyframes-sammlung/) `css js` – Kleine, wiederverwendbare Keyframes (Halte-Puls, Status-Punkt, Cursor-Blinken, Leucht-Puls, Schwebe-Reihe) und ein Script, das seine Keyframes selbst als <style> einfügt.
- [Einblenden beim Scrollen mit IntersectionObserver](frontend/animation-scroll/einblenden-beim-scrollen/) `css html js ts` – Elemente mit einer Marker-Klasse werden beobachtet; sobald sie sichtbar werden, bekommen sie eine Klasse (CSS-Transition) und werden nicht weiter beobachtet.
- [Zoom mit gleichmäßig wirkender Geschwindigkeit (exponentieller Scale als Custom-Ease)](frontend/animation-scroll/exponentieller-zoom-ease/) `ts` – Ein linearer Scale-Tween wirkt am Anfang schnell und am Ende langsam; mit scale = S ** t als Custom-Ease wächst das Bild pro Zeitschritt um denselben Faktor.
- [FLIP für einen SVG-Baum: neu zeichnen, Knoten gleiten vom alten Platz, Geister für Entferntes](frontend/animation-scroll/flip-svg-baum/) `ts` – Der Baum wird bei jedem Auf- und Zuklappen neu gezeichnet; Web Animations schieben jeden Knoten von seiner alten Bildschirmposition an die neue, neue wachsen aus dem Vorfahren, entfernte laufen als Geister hinein. Nur transform und opacity, Abbruch bei schnellem Zweitklick.
- [Ladebildschirm: Flüssigkeit füllt die Buchstaben, danach zerspringt das Standbild in Scherben](frontend/animation-scroll/ladebildschirm-fluessigkeit-scherben/) `ts` – Wort als Maske, die Flüssigkeit per source-in hineingemalt; der Füllstand folgt dem echten Fortschritt, aber nie schneller als die Mindestdauer. Voll zerfällt der Bildschirm in vorberechnete Scherben (je eine kleine Canvas mit clip-path), die per Web Animations fallen.
- [Smooth Scroll (Lenis) mit GSAP ScrollTrigger: angepinnte, scroll-gekoppelte Szenen](frontend/animation-scroll/lenis-gsap-scrolltrigger/) `css html ts` – Lenis übernimmt das Scrollen, ScrollTrigger wird bei jedem Lenis-scroll aktualisiert und Lenis läuft auf dem GSAP-Ticker; darauf eine angepinnte, gescrubbte Timeline und ein Overlay mit lenis.stop(). Startup-Gate (erst nach load und Intro starten) und eine Fassung ohne GSAP, deren Schleife im Leerlauf schläft. Importmap mit SRI-Hashes, für Kundenseiten selbst hosten.
- [Phone-Mockup aus CSS-3D-Platten mit Per-Frame-Disziplin](frontend/animation-scroll/phone-mockup-css-3d/) `ts` – Gestapelte Platten mit translateZ geben dem Handy Tiefe, es neigt sich zum Zeiger; die Farbwelle auf dem Bildschirm misst alle Elemente vor dem ersten Schreiben, jedes nur jedes dritte Frame, schreibt per WeakMap-Cache nur Änderungen und läuft nur, solange das Handy sichtbar ist.
- [`prefers-reduced-motion` ernst nehmen: laufend beobachten, Bewegung nur auf Anfrage, Test-Schalter](frontend/animation-scroll/reduced-motion-im-griff/) `css html ts tsx` – Die Canvas-Animation beobachtet die Einstellung laufend; bei „reduzieren“ steht ein Standbild, bis der Nutzer selbst einen Knopf drückt, und eine Klasse force-motion schaltet die CSS-Regeln zum Testen ab.
- [Liste auf einem „Rad": Einträge kippen beim Scrollen über die Bildschirmkante weg](frontend/animation-scroll/scroll-rad-liste/) `css html ts` – Mobile Liste, bei der ein Eintrag in der Bildschirmmitte flach liegt und nach oben/unten wegkippt; nur transform und opacity, einmal pro Frame und nur während gescrollt wird.
- [Alle Animations-Zeiten in einer Datei, Reihenfolge wie die Seite](frontend/animation-scroll/scroll-zeiten-zentral/) `css ts` – Jede JS-Dauer steht in einem TIMINGS-Objekt, sortiert wie die Sektionen; die CSS-Hälfte als Custom Properties im :root.
- [Hohe Scroll-Strecke mit `position: sticky`-Bühne statt ScrollTrigger-Pin (wegen Handys)](frontend/animation-scroll/sticky-buehne-statt-pin/) `css html ts` – Die Sektion ist eine hohe Scroll-Spur mit bildschirmhoher Sticky-Bühne; der Fortschritt durch die Spur treibt die Szene, ab 80 % läuft der Rest von selbst.
- [Tastenanschläge als Impuls: Hintergrund dreht sich mit Schwung und Reibung](frontend/animation-scroll/tippen-treibt-animation/) `html js` – Jeder Tastendruck in einem Formularfeld addiert Geschwindigkeit; ein rAF-Loop bremst sie mit Reibung ab und dreht das Element, bis es steht.

### api-auth

- [Geschützte Seiten im Client: Umleiten auf Login mit sicherem Rücksprung](frontend/api-auth/auth-redirect-client-next/) `css html ts tsx` – Das Layout kennt die Pfade, die ein Konto brauchen, leitet nach der Hydration auf /login?next=… um und übernimmt next nach dem Login nur, wenn es ein interner Pfad ist.
- [Erreichbarkeit des Backends prüfen und sonst eine Offline-Seite zeigen](frontend/api-auth/backend-health-gate/) `html ts tsx` – Alle 30 s wird /health mit 4 s Timeout (AbortController) gefragt; bei unhealthy erscheint eine Ersatzseite, bei checking bleibt der Inhalt stehen.
- [Einmal-Seite (Ersteinrichtung): Status auf dem Server prüfen und umleiten, bevor HTML rausgeht](frontend/api-auth/einrichtungsseite-server-redirect/) `tsx` – Server Component mit force-dynamic fragt das Backend intern, ruft redirect() außerhalb von try/catch; ist das Backend weg, bleibt das Formular (die Sperre liegt im Backend).
- [fetch-Wrapper mit Bearer-Token, einmaligem Refresh bei 401 und geteiltem Refresh-Promise](frontend/api-auth/fetch-wrapper-401-refresh/) `ts` – request() hängt das Access-Token an, erneuert es bei 401 genau einmal über das Refresh-Cookie und wiederholt die Anfrage; gleichzeitige 401 teilen sich ein Refresh-Promise. Das Token liegt nur im Speicher, nach F5 holt ensureSession() ein neues.
- [fetch-Wrapper für Session-Cookie: CSRF-Header, Fehlercodes als Klasse, austauschbare 401-Behandlung](frontend/api-auth/fetch-wrapper-cookie-csrf-fehlercodes/) `ts` – Wrapper schickt bei schreibenden Methoden den CSRF-Token aus dem Cookie mit (einmal vorab geholt), macht aus {error, detail} eine ApiError-Klasse und überlässt 401 einem Handler der App.
- [Bilder, Audio und Downloads mit Login laden und als Blob-URL anzeigen](frontend/api-auth/geschuetzte-medien-blob-url/) `html ts tsx` – img und audio schicken keinen Authorization-Header: Datei per fetch laden, als Blob-URL setzen und wieder freigeben; Download über unsichtbaren Link. Das Token geht nur an die eigene Herkunft.
- [Passwort-Schirm im Browser, nur der SHA-256-Hash liegt im Code, Seiten-Code lädt erst danach](frontend/api-auth/passwort-schirm-sha256/) `ts` – Eingabe wird normalisiert, mit crypto.subtle gehasht und verglichen; erst dann lädt die Variante zum URL-Hash per dynamischem import(). Nur Sichtschutz.
- [Auth-Umleitung am Server-Rand (Next.js proxy.ts, früher Middleware) anhand des Refresh-Cookies](frontend/api-auth/proxy-cookie-redirect/) `ts` – Vor dem Rendern prüft proxy(), ob das Session-Cookie da ist: geschützte Pfade ohne Cookie gehen zum Login, Login mit Cookie zur Startseite; matcher begrenzt die Pfade.
- [Login per httpOnly-Cookie: im Browser nur merken, wer angemeldet ist](frontend/api-auth/session-cookie-nur-anzeige-im-store/) `ts tsx` – Das Token setzt das Backend als httpOnly-Cookie; der Store hält nur id, Rolle und Name für die Anzeige, ein 401 leert ihn, /auth/me prüft beim Laden.
- [Verschachtelte React-Router-Routen mit Auth-Wächter und Modul-Wächter als Layout-Routen](frontend/api-auth/spa-routen-waechter/) `ts tsx` – Pfadlose Layout-Routen prüfen Anmeldung (unknown/in/out) und Modul-Schalter; ein 401 der API führt über einen Handler zum Login mit next-Parameter.

### audio-medien

- [Audio im Browser aufnehmen mit MediaRecorder](frontend/audio-medien/audio-aufnahme-mediarecorder/) `html js ts tsx` – record(maxSeconds) holt das Mikrofon, stoppt nach Höchstdauer selbst und liefert den Blob; Versand als Base64 an eine Mail-Funktion oder als FormData aus einem React-Hook.
- [Audio im Browser: Hintergrundschleife als Modul-Singleton, eigener Player mit Fortschritt](frontend/audio-medien/audio-steuerung/) `ts tsx` – Eine Modulvariable hält die eine Hintergrundschleife; der Player leitet seinen Zustand aus den Audio-Ereignissen ab und zeichnet den Fortschritt per requestAnimationFrame; Hinweiston über einen Zähler.
- [Vorlese-Knopf mit der Sprachausgabe des Browsers](frontend/audio-medien/vorlesen-web-speech/) `css html ts tsx` – Ein Knopf startet speechSynthesis.speak() mit Text und passender Sprache, wird solange zum Stopp-Knopf und erscheint nur, wenn der Browser es kann.
- [Eine Audiodatei laden und daraus Ausschnitte abspielen, robust gegen gesperrten AudioContext](frontend/audio-medien/webaudio-ausschnitte-einer-datei/) `js` – Die Datei wird einmal geholt und dekodiert; playSegment(start, dauer) spielt Teile über BufferSource.start, und ohne laufenden AudioContext geht der Klick ohne Ton weiter.
- [YouTube IFrame API nachladen, einen Player wiederverwenden, Video unsichtbar halten](frontend/audio-medien/youtube-iframe-api-player/) `css ts` – Nach Zustimmung wird die IFrame API geladen und genau ein Player erzeugt, der Knopf schaltet nur Play/Pause; das Video liegt außerhalb des Bildes, eine CSS-Figur tanzt per Zustandsautomat.

### bausteine-widgets

- [Kleines Ausgabe-Terminal im Browser, das ANSI-Farbcodes versteht und die Schrift einpasst](frontend/bausteine-widgets/ansi-terminal-im-browser/) `ts` – Text wird pro Frame gebündelt an ein pre angehängt, SGR-Farbcodes werden zu Spans, und die Schrift schrumpft, bis die breiteste Zeile passt.
- [Fotos im Browser verkleinern und neu kodieren, bevor sie hochgeladen werden](frontend/bausteine-widgets/bild-verkleinern-vor-upload/) `ts tsx` – createImageBitmap liest die Datei mit EXIF-Drehung, ein Canvas skaliert auf höchstens 1600 px, toBlob kodiert als WebP mit JPEG-Rückfall; das Ergebnis geht als FormData an die API.
- [Detailpanel unter der aktuellen Grid-Zeile](frontend/bausteine-widgets/detailpanel-unter-grid-zeile/) `html ts` – Ein ResizeObserver misst die Spaltenzahl (Karten mit gleicher Oberkante), das Panel wandert hinter die letzte Karte der gewählten Zeile und nimmt mit grid-column: 1 / -1 die volle Breite; ändert sich die Spaltenzahl, rutscht es mit.
- [Doppelregler von–bis ohne Bibliothek (React), mit Pointer Events, Tastatur und ARIA](frontend/bausteine-widgets/doppelregler-von-bis/) `tsx` – Zwei Griffe als role="slider", die sich gegenseitig begrenzen (aria-valuemin/-max); Ziehen per setPointerCapture für Maus, Finger und Stift, Klick auf die Spur bewegt den näheren Griff, Pfeile/Bild/Home/End; ein live-Ref gegen veraltete Closures.
- [Dropdown und Autocomplete: außen klicken schließt, Suche mit Verzögerung](frontend/bausteine-widgets/dropdown-klick-daneben-und-suche/) `css html ts tsx` – Auswahlmenü nach ARIA-Muster (menuitemradio, aria-checked, Pfeiltasten), ein Klick daneben wird in der Capture-Phase geschluckt, Escape fokussiert den Knopf; beim Suchfeld schließt ein mousedown daneben; die Suche hält den sichtbaren Text und eine um 300 ms verzögerte Abfrage getrennt und verwirft überholte Antworten.
- [Foto-Wechsel im Seitenkopf mit Pause bei Hover, Fokus und Hintergrund-Tab](frontend/bausteine-widgets/foto-wechsel-mit-pause/) `html ts` – Bilder übereinander, .on blendet über, Punkte mit aria-pressed; der Autowechsel steht bei Hover, Fokus und document.hidden still und entfällt bei reduzierter Bewegung.
- [Galerie: Tabs plus scroll-snap-Spur, Bilder je Tab erst beim Öffnen](frontend/bausteine-widgets/galerie-tabs-scroll-snap/) `css html ts` – Statisches Markup, ohne JS ist die erste Reihe seitlich scrollbar; das Skript ergänzt Tabs mit Roving tabindex (Pfeile, Home/End), Zurück/Weiter mit Zähler und setzt data-src erst beim Öffnen eines Tabs um.
- [Verstecktes Ziel durch 3 Sekunden Gedrückthalten (Maus und Touch)](frontend/bausteine-widgets/gedrueckt-halten-ausloeser/) `css html js` – mousedown/touchstart startet Timer und Puls-Animation, Loslassen oder Verlassen bricht ab, nach Ablauf wird navigiert.
- [Geschichteter Graph ohne Bibliothek: ein DOM für Graph und Baum, Zoom zum Cursor](frontend/bausteine-widgets/geschichteter-graph-ohne-bibliothek/) `css html ts` – Rang per längstem Pfad, Schichten mit Barycenter-Sortierung und Umbruch; Knoten als Buttons über einer gestreckten SVG, unter 700 px derselbe DOM als eingerückter Baum. Für große Graphen Zoom/Pan zum Mauszeiger, Einpassen und Minimap.
- [Inhalte als Daten, type wählt den Renderer (Präsentations-Engine)](frontend/bausteine-widgets/inhalte-als-daten-renderer-registry/) `js ts` – Eine Folie ist ein Objekt mit type; eine Registry bildet type auf eine Render-Funktion ab, Mobil fällt auf den Desktop-Renderer zurück.
- [Kompilierte Java-Konsolenprogramme im Browser laufen lassen (CheerpJ) mit eigenem stdin/stdout](frontend/bausteine-widgets/java-im-browser-cheerpj-stdin/) `ts` – Ein JAR läuft per CheerpJ im Browser; die interne Funktion für die Dateideskriptoren wird ersetzt, damit Ein- und Ausgabe am eigenen Terminal hängen.
- [Kontaktformular ohne eigenes Backend (Formspree) mit Budget-Buttons und mitwachsender Textarea](frontend/bausteine-widgets/kontaktformular-formspree/) `css html js` – Formular postet direkt an Formspree; Buttons füllen ein verstecktes Input, die Textarea wächst bis 15 Zeilen, das Select wechselt nach der Auswahl die Farbe.
- [Listenfilter mit Rückfall ohne JS: Kategorie, Merkmale, „ohne Allergene“](frontend/bausteine-widgets/listenfilter-ohne-js-fallback/) `html ts` – Die Liste steht fertig im HTML mit Sprungmarken; mit JS erscheint ein Filter-Panel (aria-pressed-Knöpfe, Zähler als role="status"). Ausschluss-Filter behandeln fehlende Angaben als unbekannt: der Eintrag fällt weg.
- [„Mail kopieren“-Button mit Rückmeldung](frontend/bausteine-widgets/mail-kopieren-button/) `js ts` – navigator.clipboard.writeText, Beschriftung wechselt für 2 Sekunden; Rückfall: Text markieren, wenn die Clipboard-API fehlt oder ablehnt.
- [Mehrstufiges Formular mit Fortschritt und Validierung erst nach Berührung](frontend/bausteine-widgets/onboarding-wizard-formular/) `css html ts tsx` – Seitenzustand hält Schritt und Daten; Fehler erst nach Berührung (touched), reine Prüf-Funktionen, Speichern in fester Reihenfolge.
- [Schreibmaschinen-Effekt, der eine Liste von Namen tippt, hält und wieder löscht](frontend/bausteine-widgets/schreibmaschine-namen-rotation/) `ts` – Schleife tippt Zeichen für Zeichen, hält, löscht rückwärts, nimmt den nächsten Eintrag; Schriftgröße einmal auf den längsten Namen angepasst.
- [Diagramme als reines SVG: Linie/Fläche, Säulen, Funnel, Heatmap, Sparkline](frontend/bausteine-widgets/svg-diagramme-ohne-bibliothek/) `css html ts tsx` – Kleine Bausteine zeichnen Diagramme direkt als SVG, Breite am Container gemessen, Umschalter zur Tabellenansicht, Farben aus CSS-Variablen.
- [Schwebender, verschiebbarer Taschenrechner mit gemerkter Position und eigenem Ausdrucks-Parser](frontend/bausteine-widgets/verschiebbares-schwebefenster/) `css html ts tsx` – Knopf in einer Ecke öffnet ein Panel, das sich mit Maus oder Finger ziehen lässt; Position gespeichert und ins Fenster zurückgeholt; Rechnen mit rekursivem Parser ohne eval.
- [Eingebettetes Widget bekommt Mausrad und Tasten erst nach einem Klick](frontend/bausteine-widgets/widget-erst-nach-klick-aktiv/) `html ts` – Vor dem Klick scrollt das Rad die Seite; danach (is-engaged) gehört es dem Widget, mit stopPropagation gegen Smooth-Scroller. Escape oder Maus raus geben es zurück; das pointerleave nach einer Pointer Capture wird über die Zeigerposition ausgefiltert.

### build-auslieferung

- [Daten zur Build-Zeit doppelt nutzen: virtuelles Vite-Modul fürs Bundle und fertiges HTML ohne JS](frontend/build-auslieferung/build-daten-virtuelles-modul/) `html ts` – Ein Plugin liest eine JSON-Datei, lässt nur freigegebene Felder durch und liefert sie als `virtual:items`; transformIndexHtml schreibt dieselben Daten escaped als Liste und als JSON-Block (mit \u003c) ins HTML. Dazu `virtual:git-log` mit fester Zeitzone.
- [Content-Security-Policy als Absicherung der Zusage „nichts von Dritten“](frontend/build-auslieferung/csp-und-sicherheits-header/) `conf ts` – Standard: proxy.ts setzt pro Anfrage eine CSP mit Nonce und 'strict-dynamic', alles andere auf 'self' begrenzt; Variante mit 'unsafe-inline' nur für rein statische Seiten. API- und WebSocket-Origins kommen aus der Env (https auch als wss), ein Zahlungsanbieter nur bei Bedarf. Dazu Referrer-Policy, nosniff, Permissions-Policy und poweredByHeader: false, jede Ausnahme begründet, und dieselbe Richtlinie für nginx.
- [Große Datenmodule erst bei Bedarf laden (Namensliste + dynamischer import)](frontend/build-auslieferung/dynamischer-import-per-namensliste/) `js` – Eine Datei enthält nur die Namen; importModel(name) prüft gegen die Liste und lädt ./models/<name>.js per import().
- [React-UI mit einem esbuild-Skript bündeln, vom Node-Server ausgeliefert](frontend/build-auslieferung/esbuild-build-skript/) `ts` – Ein Zehnzeiler ruft build() mit Entry, bundle, outfile, jsx automatic, format esm, target; der Server liefert das Bundle und ein Minimal-HTML mit script type=module.
- [Schwere oder interne Teile nicht ausliefern: Dev-Werkzeug per Build-Konstante, Widgets erst auf Klick](frontend/build-auslieferung/nur-im-dev-und-erst-auf-klick-laden/) `tsx` – Entwickler-Panel nur in der Entwicklung per dynamic(import) eingebunden, in Produktion () => null; schwere Widgets über eine Registry erst nach Klick auf Start geladen.
- [Vorschaukarte (Open-Graph-Bild) zur Bauzeit aus JSX erzeugen](frontend/build-auslieferung/og-bild-generieren/) `tsx` – renderOg({ name, headline, facts }) gibt eine ImageResponse (1200×630) zurück; jede Route hat eine kleine opengraph-image.tsx, Schriften als TTF vom Dateisystem.
- [Webfonts im Build: @font-face auf die benutzten Zeichen kürzen, Preload für die erste Ansicht](frontend/build-auslieferung/schriften-kuerzen-und-preload/) `ts` – Ein Vite-Plugin wirft aus Fontsource-CSS jeden @font-face-Block, dessen unicode-range kein Zeichen aus den eigenen Quellen trifft (bei CJK 124 → 25); ein zweites setzt Preload-Tags für die gehashten woff2 der ersten Ansicht.
- [SEO in Next.js: Metadaten, Open Graph, JSON-LD, Sitemap, robots](frontend/build-auslieferung/seo-metadaten-jsonld-sitemap/) `html ts tsx` – Meta-Tags, Open Graph, schema.org-JSON-LD (sicher escapet), paginierte Sitemap und robots: als Next-Metadata-API, als reine Funktionen und als statisches HTML.
- [Server Component lädt vor, Client-Ansicht übernimmt und lädt nach](frontend/build-auslieferung/server-prefetch-client-refetch/) `ts tsx` – Server holt öffentliche Daten kurz gecacht und gibt sie als initial weiter; der Client überspringt den ersten identischen Abruf und lädt danach selbst; 404 wird von Backend-Ausfall getrennt.
- [Vercel-Redirects, Rewrites und API-Routen im Vite-Dev-Server nachbauen](frontend/build-auslieferung/vite-dev-middleware-wie-vercel/) `ts` – Zwei Vite-Plugins hängen Middleware in Dev- und Preview-Server: Redirects/Rewrites wie in vercel.json und eine lokale API-Route mit demselben Kern wie die Vercel-Funktion.
- [Ganzes Spiel als eine einzige HTML-Datei bauen, zweiter Build über --mode](frontend/build-auslieferung/vite-eine-html-datei-und-modes/) `ts` – vite-plugin-singlefile inlined JS und CSS in eine HTML-Datei; --mode wählt einen zweiten Einstieg mit eigenem Ausgabeordner.
- [Vite mit mehreren HTML-Einstiegen (Multi-Page ohne Router)](frontend/build-auslieferung/vite-mehrere-html-einstiege/) `ts` – Eine Tabelle URL-Name → Ordner liefert die Einstiege; ein Plugin legt jede Seite nach dem Build als dist/<name>.html ab (saubere URLs), eine Middleware bildet dieselben URLs in Dev und Preview nach; preserveEntrySignatures strict hält geteilten Code aus fremden Einstiegs-Chunks heraus.

### canvas-3d-physik

- [Bild in Punkte oder ASCII-Zeichen zerlegen, jedes Teilchen an einer Feder](frontend/canvas-3d-physik/bild-zu-partikeln-federn/) `ts` – Bild mit Transparenz im Raster abtasten, jede Probe wird ein Teilchen an einer Feder; der Zeiger stößt es weg, und in Ruhe läuft kein Frame.
- [Buchstaben als Physik-Körper fallen lassen (Schwerkraft, Abprallen, Stöße, Maus-Schub)](frontend/canvas-3d-physik/buchstaben-physik/) `css html ts` – Zustandsautomat IDLE → SHAKING → BREAKING → OPEN; jeder Buchstabe ist ein Körper mit Schwerkraft, Wand- und Bodenabprall, Kreis-Kollision und Maus-Schub, bewegt per Transform.
- [3D-Drahtgitter auf 2D-Canvas: Rotation, Perspektiv-Division, Kantenliste, Tiefen-Shading](frontend/canvas-3d-physik/drahtgitter-3d-auf-2d-canvas/) `html ts tsx` – Punkte drehen, durch z teilen, eindeutige Kanten in 16 Tiefen-Töpfen von fern nach nah zeichnen; mit Schnittebene, typisierten Arrays und Zeichnen nur bei Änderung.
- [Maus-/Rad-Eingaben aufsummieren und nur einmal pro Frame anwenden](frontend/canvas-3d-physik/eingaben-sammeln-einmal-pro-frame/) `js` – Event-Handler addieren nur Winkel, Zoomfaktor und Radschritte; die teure Arbeit läuft einmal pro Frame. Dazu die Browser-Eigenheiten für Ziehen, Rad, rechte Taste und Daumentasten.
- [Produkt-Etikett als CanvasTexture: Wortmarke per measureText eingepasst, nach dem Schriftladen neu gezeichnet](frontend/canvas-3d-physik/etikett-als-canvastexture/) `ts` – Canvas 2D zeichnet das abgerollte Etikett je Sorte, die Marke wird auf die sichtbare Breite verkleinert; nach document.fonts.load wird mit der Webfont neu gezeichnet, ein Sortenwechsel gibt einen abklingenden Dreh-Impuls.
- [Foto live im Fragment-Shader zur Tusche-Zeichnung (Sobel-Linien, Schraffur, zerrissener Rand, Aufdecken in Flecken)](frontend/canvas-3d-physik/foto-zu-tusche-shader/) `ts` – Helligkeitsgradient wird zu Strichen, dunkle Stellen bekommen Schraffur und Kreuzschraffur; ein fbm-Feld deckt das Bild Fleck für Fleck auf, mit nassem Saum in der Akzentfarbe. Foto und Farben bleiben austauschbar.
- [Ein gemeinsamer rAF-Loop, jede Canvas zeichnet nur, solange sie im Bild ist](frontend/canvas-3d-physik/gemeinsamer-raf-loop-nur-sichtbar/) `ts` – Alle animierten Canvas melden sich mit watch(el, tick) an; ein einziger rAF-Loop ruft nur die laut IntersectionObserver sichtbaren auf, dt gedeckelt.
- [Greifen und Werfen: Zeiger-Feder, Wurf oder Klick bei Links, Schlaf mit Aufwecken nur bei echtem Stoß](frontend/canvas-3d-physik/greifen-und-werfen/) `ts` – Das Gehaltene folgt dem Zeiger als Feder, seine Geschwindigkeit beim Loslassen ist der Wurf; mehr als 6 px Weg macht aus dem Klick auf einen Link einen Wurf. Ruhende Dinge schlafen, wachen nur bei hartem Stoß auf, und die Schleife hält an.
- [Kopf aus einem Foto freistellen im Browser (MediaPipe Selfie-Segmentierung) und als Duoton einfärben](frontend/canvas-3d-physik/mediapipe-kopf-freistellen/) `ts` – Multiclass-Segmenter liefert Klassen- und Konfidenzmasken; Haare, Haut und Accessoires bleiben, dann zuschneiden und Helligkeit auf einen Farbverlauf abbilden, alles im Browser.
- [Teile einer Punktwolke per Uniform-Arrays steuern (Farbe, Größe, Versatz, Ausblenden)](frontend/canvas-3d-physik/punktwolke-regionen-per-uniform/) `ts` – Region als Vertex-Attribut, je Region ein Eintrag in uniform vec4/float/vec3-Arrays; Ausblenden über die Clip-Position, Highlight und Auseinanderziehen sind nur Uniform-Updates mit weichem Übergang.
- [Hintergrund-Shader im Worker per OffscreenCanvas, Rückfall auf die Seite, Bremse für Software-Renderer](frontend/canvas-3d-physik/shader-im-worker-offscreencanvas/) `ts` – Die DOM-freie WebGL2-Schleife läuft im Worker; ohne WebGL2 dort spielt die Seite die letzte Nachricht je Typ auf einer frischen Canvas nach. Bei SwiftShader/llvmpipe 2/3 Auflösung und 20 fps.
- [Teure 3D-Szene in Häppchen aufbauen (requestIdleCallback mit Timeout), nur ein Teil im Voraus](frontend/canvas-3d-physik/szene-in-haeppchen-bauen/) `ts` – Zwischen den teuren Bauschritten wartet der Aufbau auf den Leerlauf, damit der Browser weiterzeichnet; Teile auf Klick stehen als gemerkte Promise bereit und werden eine Sekunde nach dem letzten Klick einzeln vorgebaut.
- [Mesh-Look: Füllung plus Linien, schnelles Drahtgitter, 16 Tiefenstufen](frontend/canvas-3d-physik/three-mesh-look-fuellung-und-linien/) `ts` – Füllmesh in Hintergrundfarbe mit polygonOffset verdeckt die Rückseiten-Linien; Kanten aus dem Index mit Zahl-Schlüsseln statt WireframeGeometry (rund 17-mal schneller); Deckkraft nach Sichttiefe in 16 Stufen per onBeforeCompile.
- [three.js nur bei Änderung rendern (dirty-Flag, höchstens ein rAF)](frontend/canvas-3d-physik/three-nur-bei-aenderung-rendern/) `ts` – Jede Änderung ruft requestRender(), das höchstens einen Frame bestellt; tick(dt) meldet, ob noch etwas gleitet, und nur dann läuft die Schleife weiter. Im Stillstand wird gar nicht gerendert.
- [three.js-Produktszene: Studio-Licht, Scroll-gesteuerte Explosionsansicht, lazy pro Tab](frontend/canvas-3d-physik/three-studio-szene-produktseite/) `ts` – Renderer mit RoomEnvironment und Schattenboden, Teile fahren per Scroll-Fortschritt auseinander und werden einzeln hervorgehoben; Szenen entstehen erst beim Öffnen ihres Tabs.
- [3D-Teil mit HTML beschriften: Anker-Punkt per `project(camera)` in CSS-Pixel](frontend/canvas-3d-physik/three-teil-beschriften-per-project/) `ts` – Ein leeres Object3D im Teil ist der Anker; nach dem Rendern wird er auf CSS-Pixel projiziert, die Beschriftung (auch ein echter Link) klappt am rechten Rand um, auf schmaler Bühne sitzt nur der Punkt am Teil. Für Punktwolken der kameranächste Kandidat.
- [Schwere Geometrie im Web Worker bauen und typisierte Arrays ohne Kopie zurückgeben](frontend/canvas-3d-physik/web-worker-transferables/) `ts` – Reine Rechenfunktion läuft im Worker, das Ergebnis geht per Transfer-Liste (Buffers in einem Set) ohne Kopie zurück; Fallback auf dem Hauptthread.

### echtzeit

- [Chat-Liste: „nach unten“-Knopf per Sentinel, Ältere nachladen ohne Sprung, optimistisches Senden](frontend/echtzeit/chat-scroll-und-optimistisches-senden/) `css html ts tsx` – Sentinel am Listenende steuert den Knopf „nach unten“, ältere Nachrichten kommen per Cursor und werden ohne Sprung vorangestellt, gesendete Nachrichten erscheinen sofort als pending und werden über eine clientId bestätigt.
- [Echtzeit-Spiel: erst Listener anmelden, dann „bereit“ melden; Phasen über Ref gegen veraltete Closures](frontend/echtzeit/socket-bereit-handshake/) `tsx` – Die Spielkomponente registriert zuerst den Listener für das Startsignal und meldet erst danach dem Server, dass sie bereit ist; die Phase liegt zusätzlich in einem Ref, damit Socket-Callbacks den aktuellen Stand sehen.
- [Ein Hook als Socket-Verteiler: Ereignistabelle schreibt in Stores](frontend/echtzeit/socket-event-bus-hook/) `ts tsx` – useSocketBus verbindet einmal, registriert eine Tabelle Ereignisname → Handler, die nur in Stores schreibt; Seiten lesen aus den Stores, ein Tick-Zähler löst Nebenwirkungen aus.
- [socket.io-Verbindung als Modul-Singleton mit Token im Handshake](frontend/echtzeit/socket-singleton/) `ts` – Ein Modul hält genau eine Socket-Instanz je Namespace; connect() gibt sie zurück oder baut sie mit frisch gelesenem Token neu.
- [Eigener WebSocket-Client: Listener je Ereignistyp, Ping, Reconnect mit wachsendem Abstand](frontend/echtzeit/websocket-reconnect-backoff/) `ts` – Eine Klasse kapselt einen nativen WebSocket: on(type) mit Abmelde-Funktion, start/stop, Ping und Neuverbinden nach 1 s, 2 s, 4 s … bis höchstens 30 s.

### i18n-barrierefreiheit

- [Schriftgröße, hoher Kontrast und Leichte Sprache als Nutzereinstellung](frontend/i18n-barrierefreiheit/barrierefreiheit-schrift-kontrast/) `css html ts tsx` – Attribute am <html>-Element schalten Schriftgröße (Prozent + rem) und Kontrast-Tokens um; Leichte Sprache ist eine eigene UI-Sprache, die vorherige wird gemerkt.
- [t(nav.feed) mit JSON-Wörterbuch, und ein Test, der Fehlercodes aus der Doku gegen die Texte prüft](frontend/i18n-barrierefreiheit/i18n-punkt-schluessel-und-doku-test/) `ts` – t(key, params) läuft den Punkt-Pfad durch ein JSON-Objekt und füllt {platzhalter}; ein Test zieht die Fehlercodes aus der erzeugten Doku und verlangt für jeden einen Text.
- [i18n ohne Bibliothek: typisierte Wörterbücher je Sprache](frontend/i18n-barrierefreiheit/i18n-typisierte-woerterbuecher/) `ts` – Jede Sprache ist ein TS-Objekt; ein gemeinsamer Typ erzwingt alle Schlüssel. Zwei Varianten: Sprache im persistierten Store (React) und Sprache einmal beim Laden (Vanilla).
- [Mehrsprachige statische Rechtsseiten: alle Sprachen im HTML, ohne JS bleibt die erste lesbar](frontend/i18n-barrierefreiheit/mehrsprachige-rechtsseiten/) `html ts` – Ein Vite-Plugin schreibt Impressum oder Datenschutz in jeder Sprache als eigenen `[data-legal]`-Block ins HTML (nur der erste sichtbar) und lässt Abschnitte pro Seite weg; ein kleines Skript zeigt danach die gewählte Sprache.
- [Eigene Texte eines Mandanten über typisierte Standardtexte legen](frontend/i18n-barrierefreiheit/standardtexte-ueberschreiben/) `ts` – applyTexts(base, { "bereich.name": "…" }) ersetzt nur Schlüssel, die es in den Standardtexten gibt (Object.hasOwn), überspringt unbekannte still und kopiert nur geänderte Bereiche.

### navigation-scroll

- [Klappmenü am Handy über data-open und reines CSS, wichtigster Knopf bleibt immer sichtbar](frontend/navigation-scroll/burger-menue-data-attribut/) `css html ts tsx` – Die Navigation hängt unter 768 px absolut unter dem klebenden Kopf und wird nur mit [data-open] gezeigt; JS setzt nur das Attribut, der Hauptknopf liegt außerhalb der Klappliste.
- [Eigener Scroll-Fortschrittsbalken statt nativer Scrollbar](frontend/navigation-scroll/eigener-scrollbalken/) `css html ts` – Die native Scrollbar wird per CSS versteckt; ein eigener Balken liest nur die Scrollposition und schiebt den Daumen per translateY, nur das Ziehen schreibt zurück.
- [Header beim Scrollen aus- und einblenden](frontend/navigation-scroll/header-ausblenden-beim-scrollen/) `css html ts` – Ein per Skript in jede Seite eingefügter fixer Header merkt sich die letzte Scrollposition, fährt beim Runterscrollen per translateY(-100%) weg und kommt beim Hochscrollen zurück.
- [Stabile Viewport-Höhe am Handy: 100vh-Sonde und Resize-Filter](frontend/navigation-scroll/mobile-viewport-hoehe/) `css ts` – Eine unsichtbare 100vh-Sonde liefert die Höhe, die sich beim Ein- und Ausfahren der Adressleiste nicht ändert; ein Filter erkennt Resize-Ereignisse, bei denen sich auf Touch-Geräten nur die Höhe geändert hat.
- [Eine Navigationsliste für Sidebar, Topbar und Bottom-Tabs](frontend/navigation-scroll/navigation-eine-liste/) `ts` – Alle Ziele stehen in einer Liste; eine reine Funktion liefert je Platzierung (main oder bottom) die passende Teilmenge: abgeschaltete Module raus, unten höchstens fünf Tabs, Profil immer am Ende.
- [Icons auf einem Kreisbogen um einen Button anordnen (cos/sin)](frontend/navigation-scroll/radiale-icons-trigonometrie/) `css html ts` – N Icons werden gleichmäßig auf einem Viertelkreis verteilt: winkel = start + i/(n-1) * (ende - start), Position = Mittelpunkt + Radius · (cos, sin); der Radius hängt an der kürzeren Fensterseite.
- [Header und Footer als Rand-Leisten, die nur am Seitenrand oder bei Maus an der Kante erscheinen](frontend/navigation-scroll/rand-leisten-header-footer/) `css html ts` – Auf einem langen One-Pager sind Header und Footer fix und unsichtbar; sichtbar werden sie in den ersten/letzten 10 % des Scroll-Fortschritts oder wenn der Zeiger nahe der oberen/unteren Fensterkante steht.
- [Mobile-Version der Leisten: folgen der Scroll-Richtung, mit Hysterese gegen Flackern](frontend/navigation-scroll/rand-leisten-mobil-mit-hysterese/) `css html ts` – Header und Footer gleiten am Handy beim Runterscrollen weg und kommen beim Hochscrollen zurück; die Richtung kippt erst nach 12 px Weg.
- [Next.js Route Groups: ein Layout je Bereich (App, Auth, Onboarding, Public)](frontend/navigation-scroll/route-groups-layouts/) `tsx` – Ordner in Klammern gruppieren Seiten ohne URL-Anteil; jede Gruppe hat ihr eigenes layout.tsx, das Root-Layout hält nur das Gemeinsame.
- [Aktiven Nav-Link per IntersectionObserver setzen (Scrollspy)](frontend/navigation-scroll/scrollspy-aktiver-nav-link/) `css html js` – Ein schmales Band in der Bildschirmmitte (rootMargin) bestimmt, welche Sektion aktiv ist; die Sektionen werden aus den Link-Ankern abgeleitet.
- [Sichtbare Stelle halten, wenn ein Schalter Inhalte ein- oder ausblendet](frontend/navigation-scroll/sichtbare-stelle-beim-umschalten-halten/) `html ts` – Der Abschnitt in der Bildschirmmitte wird vor und nach dem Umschalten über die offsetTop-Kette gemessen, die Differenz per scrollBy ausgeglichen; overflow-anchor: none verhindert die doppelte Korrektur, danach z. B. ScrollTrigger.refresh().
- [Klebender Shop-Header mit Safe-Area und zweiter klebender Filterleiste darunter](frontend/navigation-scroll/sticky-header-safe-area-gestapelt/) `css html ts tsx` – Header klebt mit Safe-Area oben, die Filterleiste klebt direkt darunter; ihr top ist die Header-Höhe, die am Handy wegen der zweiten Zeile größer ist.
- [Mobile App-Hülle: klebender TopNav oben, fixer BottomNav unten, Sidebar am Desktop](frontend/navigation-scroll/topnav-bottomnav-mobil/) `css html ts tsx` – Ein Layout rendert drei Navigationen gleichzeitig und schaltet sie nur per Breakpoint; der Inhalt bekommt unten Abstand für die fixe Leiste.
- [Vollbild-Menü per Button ein-/ausblenden, mit erzwungenem Reflow für die Start-Transition](frontend/navigation-scroll/vollbild-menue-reflow-trick/) `css html js` – Vor dem Setzen von open wird ein Layout-Wert gelesen, damit der Browser den Ausgangszustand kennt und die Transition wirklich läuft.

### overlays-dialoge

- [Bestätigungsdialog als Hook mit Promise: `if (!(await confirm({...}))) return`](frontend/overlays-dialoge/confirm-dialog-als-hook/) `css html ts tsx` – Ein Provider hält die Frage und den Resolver in einem Ref; useConfirm() liefert eine Funktion, die ein Promise zurückgibt. Vanilla-Fassung mit <dialog>.
- [Versteckter Modus: Klickfolge aufs Logo, Passwort-Overlay mit Schreibmaschinen-Zitat, eigener Zustand](frontend/overlays-dialoge/easter-egg-modus/) `css html ts tsx` – Sechs schnelle Klicks aufs Logo öffnen ein Overlay, in dem sich ein Zitat tippt; das Lösungswort schaltet einen gemerkten Modus frei.
- [Einwilligung direkt am Feature, bevor etwas von Dritten geladen wird](frontend/overlays-dialoge/einwilligung-vor-drittanbieter/) `ts` – Jedes Feature fragt an seiner Stelle beim ersten Benutzen; vorher ist kein iframe/Script im DOM; Zustimmung pro Feature in localStorage, widerrufbar. Die Rückfrage ist ein Promise (askBeforeLoad): Escape und Klick daneben (geschluckt) brechen ab, der Hinweis bleibt am Bildschirmrand im Bild.
- [Ein geteiltes Overlay für alle Karten, schwere Widgets erst beim ersten Öffnen laden und nie neu erzeugen](frontend/overlays-dialoge/geteiltes-overlay-lazy-widgets/) `ts` – Alle Karten öffnen dasselbe Overlay; Widgets werden beim ersten Öffnen nachgeladen, ihr Host wird nur hinein- und herausbewegt, damit der Zustand bleibt.
- [Info-Karte mit drei Zuständen: Tooltip, angepinnter Dialog, Sprechblase](frontend/overlays-dialoge/info-karte-tooltip-dialog-sprechblase/) `css html ts` – Eine Karte: bei Hover/Fokus role="tooltip" ohne Tab-Ziele, per Klick ein nicht-modaler Dialog mit Fokus darin, auf Touch-Geräten eine Blase mit Pfeil zur Knotenmitte; klappt an Viewport-Rändern um, Escape gibt den Fokus zurück.
- [Bildbetrachter (Lightbox) mit `<dialog>`: Pfeiltasten, Wischen, Fokus zurück](frontend/overlays-dialoge/lightbox-dialog/) `css html ts` – showModal() bringt Fokusfalle und Escape mit; dazu Blättern mit Umlauf per Pfeiltaste und Wischen, Klick auf die dunkle Fläche schließt, danach liegt der Fokus wieder auf dem Vorschaubild.
- [Vollbild-Sheet auf dem Handy, das die Zurück-Geste schließt](frontend/overlays-dialoge/mobil-sheet-zurueck-geste/) `css html ts` – Ein Sheet-Element für alle Einträge; Öffnen setzt einen History-Eintrag, popstate schließt, Scroll dahinter gesperrt, Fokus zurück an den Öffner.
- [Seite neu laden, ohne dass man es sieht (Abdeckung vor und nach dem Reload)](frontend/overlays-dialoge/neuladen-hinter-vorhang/) `ts` – Vor dem Reload deckt eine Fläche in der Seitenfarbe alles ab; ein Flag in sessionStorage lässt die neue Seite abgedeckt starten und die Fläche wegziehen.
- [Overlays über den URL-Hash statt eigener Seiten oder Router](frontend/overlays-dialoge/overlays-ueber-url-hash/) `ts` – Versteckte Panels auf dem One-Pager; #impressum öffnet, Schließen leert den Hash mit replaceState; Deep-Links und Zurück gehen ohne Router.
- [Dialog, der am Handy von unten kommt und am Desktop Karte bzw. Seitenpanel ist](frontend/overlays-dialoge/sheet-und-dialog-responsiv/) `css html ts tsx` – Dasselbe Markup ist per Breakpoint Bottom-Sheet, rechtes Panel oder zentrierte Karte; mit <dialog>: Esc, Hintergrund-Klick, Scroll-Sperre, Fokus im ersten Feld.

### state

- [Aktive Zeit auf einer Seite messen und Hinweise nach X Minuten auslösen](frontend/state/aktive-zeit-messen-localstorage/) `js` – Aktive Zeit wird alle 10 s und beim Verlassen in localStorage aufsummiert (Hintergrund-Tab zählt nicht), Schwellen lösen einmalige Hinweise aus, Zusatzskripte hängen sich über ein Befehls-Register ein.
- [Benachrichtigungs-Store: eingehende Ereignisse zusammenfassen statt stapeln](frontend/state/benachrichtigungen-zusammenfuehren/) `ts` – Eine reine Funktion mergeNotification zählt eine vorhandene ungelesene Zeile hoch oder fügt vorn an; der Store leitet den Ungelesen-Zähler immer aus der Liste ab und behält lokale Einträge beim Nachladen.
- [Signal zwischen zwei Komponenten ohne gemeinsamen Zustand: Fensterereignis](frontend/state/fensterereignis-zwischen-baeumen/) `ts tsx` – Sender ruft dispatchSignal(NAME), Empfänger hängt sich per onSignal bzw. useSignalListener ein; der Ereignisname steht in einer neutralen Stelle, damit keine Seite von der anderen abhängt.
- [Filter, Sortierung und Seite in der URL halten](frontend/state/filter-in-der-url/) `css html ts tsx` – Kategorie, Sortierung und Seite stehen als Query-Parameter; update() ersetzt die URL ohne Scrollen, jede Filteränderung setzt die Seite zurück, überholte Antworten werden verworfen.
- [Browser-Zustand erst nach dem Mount zeigen (kein Hydration-Mismatch)](frontend/state/hydration-sicher-localstorage/) `tsx` – useHydrated() liefert erst nach dem ersten Frame true, useSyncExternalStore mit Server-Snapshot deckt Browser-Fähigkeiten ab; localStorage-Zugriffe in try/catch, geschützte Bereiche rendern bis dahin null.
- [Todo-Liste mit localStorage: Laden mit Fallback, Sortieren, Filtern, Drag and Drop](frontend/state/localstorage-todo-liste/) `html js` – Aufgaben als JSON unter einem Key; Laden fängt kaputtes JSON ab, Sortieren und Filtern auf einer Kopie, Priorität rotiert durch eine Liste, Zeilen per Drag and Drop umsortieren.
- [Poll-Hook mit selbstplanendem setTimeout und wake()](frontend/state/react-poll-hook-selbstplanend/) `ts` – Ein Tick fragt alle Status-Routen in einem Promise.all ab und plant sich nur neu, solange etwas läuft; wake() weckt die Kette sofort, stop() beendet sie.
- [Alle localStorage-Keys und Zugriffe in einem Modul, Lesen und Schreiben dürfen fehlschlagen](frontend/state/storage-keys-ein-modul/) `ts` – Eine Tabelle KEYS mit Kommentar je Key und abgeleitetem Typ, dazu read/write/readRaw/writeRaw/remove/keysWith, die nie werfen: Lesen liefert den Fallback, Schreiben false und eine einzige Warnung.
- [Toast-Warteschlange: Store mit Liste, Komponente mit Auto-Schließen](frontend/state/toast-queue/) `css html ts tsx` – Der Store hält nur die Liste mit show/dismiss; die Anzeige stapelt die Meldungen, jedes Element hat seinen eigenen 5-s-Timer, der über die feste ID an ihm hängt. Links nur relativ oder http(s).
- [Warenkorb im Browser: persistiert, an den Nutzer gebunden, Mengen begrenzt](frontend/state/warenkorb-store/) `ts tsx` – Persistierter Store mit owner und items: fremder Korb fängt neu an, gleiche Zeilen (Produkt:Variante) werden zusammengeführt, Menge durch Bestand und Obergrenze gedeckelt, konstante leere Liste für fremde Körbe.
- [Zustand-Stores mit `persist`: nur Teile speichern, Format versionieren](frontend/state/zustand-persist-partialize-migrate/) `ts` – persist schreibt den Store unter einem Namen in localStorage; partialize wählt die gespeicherten Felder, version + migrate verwerfen oder wandeln alte Formate, onRehydrateStorage wendet Geladenes nach außen an.

### theme-css

- [Stimmungsbild nur mit CSS: Wandbild, ziehender Nebel, gestaffeltes Einblenden](frontend/theme-css/atmosphaere-css-animation/) `css html tsx` – Ein Vollbild-Hintergrund zoomt beim Laden leicht heraus, zwei unscharfe Gradient-Schichten driften gegenläufig als Nebel, Texte blenden über .atmo-in plus animation-delay nacheinander ein; reduced-motion zeigt alles sofort.
- [CSS-Regeln für ein statisches Projekt: BEM-light, ein Token-Modell, nummerierte Sektionen](frontend/theme-css/bem-light-token-css/) `css` – Eine einzige Stylesheet-Datei in nummerierten Abschnitten; Namen als .block, .block__element, .block--modifier ohne zweites __, Farben und Abstände nur über Tokens, zwei Themes über data-theme, mobile-first.
- [Fotos mit CSS-Maske zuschneiden (Spitzbogen) und Bilderrahmen als Overlay](frontend/theme-css/css-maske-spitzbogen-rahmen/) `css html tsx` – .arch schneidet ein Bild mit einer Inline-SVG-Maske zum Spitzbogen, die mit der Box skaliert; ein Rahmenbild liegt klickdurchlässig über einer prozentual eingerückten Fotofläche, der Rahmen je Stück ergibt sich aus einem Hash der ID.
- [CSS in Module aufteilen mit einer Einstiegsdatei (`@import`) und Body-Klasse pro Seite](frontend/theme-css/css-module-mit-einstiegsdatei/) `css` – Eine Einstiegsdatei importiert die Module in fester Reihenfolge; Seitenlayout hängt an einer Klasse am body.
- [Eine Media Query ändert den Charakter: am Handy rund, am Desktop eckig](frontend/theme-css/desktop-eckig-mobil-rund/) `css` – Ab 768 px überschreibt ein Block die Rundungsklassen mit kleinen Radien; rounded-full bleibt rund, data-radius schaltet auf Variablen um.
- [Dev-Schriftwerkzeug im Shadow DOM: Schriftrollen tauschen, Element anklicken, CSS kopieren](frontend/theme-css/dev-schriftwerkzeug-shadow-dom/) `html ts` – Ein Panel im Shadow Root (vom Seiten-CSS unberührt) tauscht Schrift-Variablen, wählt per geschlucktem Klick ein Element und ändert Familie/Größe/Gewicht, lädt lokale Schriftdateien per FontFace; „CSS kopieren“ gibt das Ergebnis ohne !important. Nur im Dev-Server geladen.
- [Eigene Schriften per `@font-face`, Font-Rollen als Custom Properties, 62.5%-rem-Trick](frontend/theme-css/eigene-schriften-font-face-tokens/) `css` – Lokale Schriftdateien per @font-face mit font-display, Schrift-Rollen als Variablen, 1rem = 10px und clamp() für große Überschriften.
- [White-Label: Farben, Schrift, Rundung und Navigation aus einer Server-Config, schon im ersten HTML](frontend/theme-css/mandanten-theme-server-css/) `css ts tsx` – Das Root-Layout lädt die Mandanten-Config serverseitig, schreibt geprüfte Token-Overrides als <style> und data-Attribute auf <html>; ein Context reicht die Config an Client-Komponenten weiter.
- [Farb-Tokens in Tailwind v4 `@theme`, Light-Modus und Sonderbereiche als Klassen-Overrides](frontend/theme-css/tailwind-theme-tokens/) `css` – Semantische Farb-Tokens im @theme-Block; .light, ein Sonder-Theme und ein immer dunkler Abschnitt überschreiben dieselben Variablen.
- [Text exakt auf Breite einpassen (einzeilige Überschrift füllt die Zeile)](frontend/theme-css/text-auf-breite-einpassen/) `html ts` – Bei Probegröße 100 px messen und linear hochrechnen; erst alle Blöcke setzen, dann alle lesen (ein Layout), optional mit Höhengrenze. Bei wechselnden Texten auf den breitesten nach gerenderter Breite einpassen, neu bei resize und nach document.fonts.ready.
- [Sonder-Theme einschalten und das vorherige Theme sauber zurückholen](frontend/theme-css/theme-klassen-tausch-mit-merken/) `css html ts` – Beim Betreten des Sonderbereichs wird dark/light in html.dataset.savedTheme gemerkt und entfernt, beim Verlassen nur dann zurückgesetzt, wenn etwas gemerkt war.
- [Dark/Light ohne Aufblitzen: Inline-Script vor dem ersten Zeichnen](frontend/theme-css/theme-ohne-flackern/) `css html js ts tsx` – Ein winziges blockierendes Script setzt das gespeicherte Theme auf <html>, bevor gezeichnet wird; drei Varianten: Next.js mit zustand, Vanilla mit themechange-Event, Vite-SPA mit eigenem Store.
- [Theme-Wechsel als animierte Enthüllung mit der View Transitions API und clip-path-Keyframes](frontend/theme-css/theme-wechsel-view-transition/) `css ts` – document.startViewTransition macht ein Standbild; das neue Bild wird über generierte clip-path: polygon()-Keyframes enthüllt, ohne API läuft eine Abdeckung in der neuen Farbe mit denselben Keyframes darüber, darunter wird umgeschaltet.
- [Mehrere Themes oder ganze UI-Looks über ein data-Attribut und CSS-Variablen](frontend/theme-css/themes-per-data-attribut/) `css html ts tsx` – Looks stehen als CSS-Blöcke [data-theme=…]; ein gegen die Liste geprüftes Inline-Script setzt das Attribut vor dem ersten Zeichnen, einzelne Bausteine können einen anderen Look tragen.
- [Webfonts selbst hosten](frontend/theme-css/webfonts-selbst-hosten/) `css py ts` – Schriften lokal ausliefern: mit fonttools auf die gebrauchten Zeichen zuschneiden (Lizenzfelder bleiben, @font-face mit unicode-range) oder als Fontsource-Pakete in Vite ohne Base64-Inlining.

<a id="architektur"></a>
## Software-Architektur (`architektur/`)

### entscheidungen

- [Entscheidung: Freitext als eigene Datei neben dem Datensatz, Zugriff nur über das Storage-Interface](architektur/entscheidungen/adr-brief-als-eigene-datei/) `md ts` – Langer, von Hand editierbarer Text bleibt eine eigene .md neben dem JSON-Datensatz; gefunden wird er nur über das id-Präfix hinter getBrief/saveBrief.
- [Ein Origin für Browser und Backend: Rewrites (Next) bzw. Dev-Proxy (Vite)](architektur/entscheidungen/backend-proxy-rewrites/) `md ts` – Der Browser spricht nur relative Pfade am Frontend an, der Frontend-Server leitet sie per Regelliste an das Backend weiter (TS-Beispiel prüft den Pfad vorher: `..`, `%2e%2e`, `//` werden abgelehnt).
- [Agent-Tools rufen die eigene HTTP-API auf statt die Bibliotheken direkt](architektur/entscheidungen/chat-tools-ueber-eigene-http-api/) `md ts` – Chat-Werkzeuge bekommen eine injizierte api(path, init) und nutzen mit der Anmeldung des Nutzers dieselben Routen wie die Oberfläche, damit dieselben Rechte, Sperren und Prüfungen gelten; ändernde Tools nur nach Bestätigung.
- [Reihenfolge: prüfen, extern abbuchen, dann transaktional festschreiben, dann Job](architektur/entscheidungen/externer-aufruf-und-transaktion-reihenfolge/) `md ts` – Aktion mit Geldfluss: erst billige Prüfungen, dann der externe Aufruf mit Idempotency-Key, dann eine Transaktion mit guarded UPDATE, Event und Bestandsabzug, zuletzt der Job außerhalb der Transaktion.
- [Module pro Mandant abschalten: bedingter Import plus globaler Guard als zweite Linie](architektur/entscheidungen/feature-gating-module-pro-mandant/) `md ts` – Abgeschaltete Module werden gar nicht importiert; für Module, die geladen bleiben müssen, antwortet ein globaler FeatureGuard über @RequiresModule mit 404.
- [Desktop- oder Lite-/Mobile-Modus einmal beim Laden entscheiden, bei Wechsel neu laden](architektur/entscheidungen/geraetemodus-einmal-entscheiden/) `md ts` – Eine matchMedia-Abfrage beim Laden entscheidet, ob die schwere Desktop-Fassung oder eine leichte gebaut wird; kippt die Query später, lädt die Seite neu.
- [Maschinenlokale Erweiterungen: gitignorierter Ordner, beim Start importiert, Selbstanmeldung](architektur/entscheidungen/lokale-zusatzmodule-per-seiteneffekt/) `md ts` – Beim Start wird jede .ts aus einem gitignorierten local/ dynamisch importiert; die Module melden sich über eine Anmeldefunktion selbst an, der Kern kennt sie nicht.
- [Wiederverwendbares Modul als eigenes Paket im selben Repo und als eigenes Repo](architektur/entscheidungen/modul-als-paket-im-repo/) `md ts` – Ein Paketordner mit eigener package.json (Einstieg direkt auf src/index.ts, peerDependencies) im Repo der Seite; alles Seitenspezifische steckt in einer Adapter-Datei.
- [Mandantentrennung als Silo: eigene DB, eigener Bucket, eigener Redis-Präfix pro Mandant](architektur/entscheidungen/silo-multitenancy-entscheidung/) `md ts` – Jeder Mandant bekommt dasselbe Image, aber eigene Datenbank, eigenen Bucket und eigenen Redis-Namensraum auf geteilter Infrastruktur; alle Namen folgen aus dem Slug.
- [Kaufdaten kopieren statt referenzieren (Aufbewahrungspflicht)](architektur/entscheidungen/snapshot-statt-fremdschluessel/) `md sql` – Bestellpositionen speichern Titel, SKU, Preis und MwSt-Satz zum Kaufzeitpunkt; Löschregeln pro Fremdschlüssel bewusst gewählt (CASCADE für Kinder, SET NULL für Akteure, RESTRICT für Belege).
- [Ein zod-Schema als einzige Quelle für Typ, Validierung und Formular, mit Herkunft an jedem Eintrag](architektur/entscheidungen/zod-schema-als-einzige-wahrheit/) `md ts` – Formen als zod-Schemas, Typen per z.infer, Fehler als lesbare Pfadliste; jeder Eintrag trägt eine Herkunft und nur bestätigte Einträge dürfen in generierte Texte.

### entwurfsmuster

- [Abstrakte Basisklasse, Unterklassen, Polymorphie](architektur/entwurfsmuster/abstrakte-klasse-und-vererbung-formen/) `cpp cs java py ts` – Eine abstrakte Form gibt Fläche und Umfang vor, Kreis und Rechteck füllen sie aus, das Quadrat erbt vom Rechteck; der Aufrufer arbeitet nur mit dem Basistyp.
- [Eigene Ausnahmeklassen: geprüft gegen ungeprüft](architektur/entwurfsmuster/eigene-exceptions-geprueft-und-ungeprueft/) `cpp cs java py ts` – Ungeprüfte Ausnahme (RuntimeException) neben geprüfter (Exception mit throws), catch-Reihenfolge speziell vor allgemein, Ursache mitgeben; in den anderen Sprachen das jeweilige Gegenstück (Result-Typ, Try-Muster, optional).
- [Enum mit Feldern und Parser aus Freitext](architektur/entwurfsmuster/enum-mit-daten-und-parser/) `cpp cs java py ts` – Jeder Enum-Wert trägt eigene Daten (Chance, Dauer, Schaden); ein Parser leitet den Wert über eine geordnete Stichworttabelle aus Freitext ab.
- [Erweiterbare Spiele über Handler-Interface, Registry und JSONB-Zustand](architektur/entwurfsmuster/handler-interface-mit-registry/) `cpp cs java py ts` – Jede Spielvariante implementiert dasselbe Interface und meldet sich in einer Registry an; der Zustand liegt als JSON-Dokument in einer Tabelle mit Typ-Spalte.
- [Konstruktoren verketten und Eingaben im Setter prüfen](architektur/entwurfsmuster/konstruktor-verkettung-und-pruefende-setter/) `cpp cs java py ts` – Kurze Konstruktoren delegieren mit Vorgabewerten an einen Hauptkonstruktor; Konstruktor und Setter teilen dieselbe Prüfroutine (trimmen, Regex, eigene Ausnahme).
- [Rückwege ohne Import-Kreis: ein Modul ohne Imports mit Kanälen (viele Abonnenten, fester Rang) und Plätzen (eine Umsetzung)](architektur/entwurfsmuster/rueckwege-kanaele-und-plaetze/) `cpp cs java py ts` – Untere Module rufen obere nie direkt: ein importfreies Hooks-Modul bietet Kanäle mit Rang-Reihenfolge und Plätze mit No-op-Ersatz.
- [Objekt aus einer Textzeile bauen (statische Fabrikmethode)](architektur/entwurfsmuster/statische-fabrikmethode-aus-csv-zeile/) `cpp cs java py ts` – Eine statische parse(zeile)-Methode in der Modellklasse zerlegt die Zeile, prüft Spaltenzahl und Zahlen und ruft den privaten Konstruktor auf.
- [Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil](architektur/entwurfsmuster/strategie-mit-vorgelagerten-gates/) `cpp cs java py ts` – Billige Gates entscheiden klare Fälle vorab, danach liefert eine austauschbare Strategie (Regex oder Modell) dasselbe Dreiwert-Urteil; Fehler führen nie zur Ablehnung.
- [Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen](architektur/entwurfsmuster/verwaltung-crud-mit-register/) `cpp cs java py ts` – Ein Register hält benannte Verwaltungen in einer Map (anlegen nur bei freiem Namen), jede Verwaltung kapselt ihre Liste mit Anlegen, Suchen und Löschen und gibt nur Kopien heraus.
- [Zustandsautomat als typisierte Übergangstabelle](architektur/entwurfsmuster/zustandsautomat-als-uebergangstabelle/) `cpp cs java py ts` – Erlaubte Statuswechsel stehen in einer Tabelle Status → Ereignis → Folgestatus; transition() schlägt nach, ein bedingtes Update schützt vor Rennen, ein Zeitgeber löst Ablauf-Ereignisse aus.

### stile

- [Ein Codebase, zwei Prozesse: API und Queue-Worker mit getrennten Root-Modulen](architektur/stile/ein-codebase-api-und-worker-prozess/) `md ts` – Die API reiht Jobs nur ein, ein zweiter Prozess aus demselben Code mit eigenem Root-Modul verarbeitet sie; gleiches Image, anderer Startbefehl.
- [Modul-Broker: Module kennen sich nur über eine Vermittlung von Fähigkeiten](architektur/stile/modularer-monolith-mit-broker/) `md ts` – Feature-Module importieren sich nie gegenseitig: Anbieter melden Fähigkeiten beim Broker an, Nutzer fragen ihn; fehlt ein Modul, gibt es einen gezielten Fehler statt eines Absturzes.
- [Reine Logik in eigener Datei, Service sammelt nur Fakten](architektur/stile/reine-logik-neben-dem-service/) `md ts` – Entscheidungslogik liegt als reine Funktion (Fakten rein, Gründe raus) neben dem Service, der nur Schwellen und Fakten beschafft; Tests brauchen weder DB noch Framework.
- [Aufteilung in drei Pakete: Oberfläche, Logik, Daten](architektur/stile/schichten-ui-logik-daten/) `java md` – Ein-/Ausgabe, Spielablauf und Datenhaltung liegen in drei Paketen mit Abhängigkeiten nur nach unten; die Logik meldet über ein Interface an die Oberfläche.
- [Typisierter Event-Bus zwischen Modulen statt direkter Service-Injection](architektur/stile/typisierter-event-bus-zwischen-modulen/) `md ts` – Eine Typ-Tabelle bindet Event-Namen an Payload-Typen; Fachmodule senden nur über den Bus, das Gateway hört zu und schickt an Sockets.

<a id="devops"></a>
## DevOps (`devops/`)

### backup

- [Nächtliches Datenbank-Backup mit gpg, Passwort über fd 3](devops/backup/backup-gpg-passphrase-fd/) `sh` – `pg_dump` (optional plus Medien-tar) wird mit AES-256 verschlüsselt, das Passwort geht über einen Dateideskriptor statt in die Prozessliste. `pipefail`, `umask 077`, Schreiben nach `.part` mit Umbenennen; die Rotation löscht nur die eigenen Namensmuster.
- [Backup eines laufenden Servers: Speichern pausieren, tar, die neuesten N behalten](devops/backup/backup-mit-save-off-und-rotation/) `sh` – Läuft der Server, schickt das Skript save-off und save-all flush in die tmux-Konsole, wartet im Log auf die Bestätigung, packt mit tar, schaltet per trap das Speichern wieder ein und behält nur die neuesten N Archive.
- [Nächtliches Backup als kleiner Sidecar-Container](devops/backup/backup-sidecar-container/) `sh yml` – Ein Container aus dem Postgres-Image führt ein Shell-Skript in Endlosschleife aus: bis 3 Uhr schlafen, pg_dump -Fc und Uploads als tar.gz, mit age verschlüsselt (umask 077, Ablage außerhalb des Projekts), alles älter als 14 Tage löschen.

### betrieb-monitoring

- [Wachsende Logdateien inkrementell lesen (fd + Byte-Offset pro Datei)](devops/betrieb-monitoring/csv-tailer-inkrementell/) `js` – Pro Tick listet der Tailer das Verzeichnis, öffnet neue Dateien und liest von jeder nur die seit dem letzten Mal angehängten Bytes; eine unvollständige letzte Zeile bleibt als Rest für den nächsten Tick.
- [Verbindungsbudget beim Start prüfen: Worker × Pool + Jobs ≤ Budget](devops/betrieb-monitoring/db-verbindungsbudget-beim-start/) `py` – Beim Laden der Settings rechnet eine reine Funktion, ob Worker × Poolgröße + Job-Runner in das erlaubte Budget der Datenbank passen; wenn nicht, startet die App nicht und nennt die Rechnung.
- [Container-CPU/RAM per `docker stats --no-stream` als JSON-Zeilen](devops/betrieb-monitoring/docker-stats-abfragen/) `js` – Erst docker ps --filter name= für Namensteile (findet auch skalierte Replikas), dann docker stats --format '{{json .}}' --no-stream und jede Zeile einzeln parsen.
- [Kindprozess als Gruppenführer starten und die ganze Gruppe stoppen](devops/betrieb-monitoring/prozessgruppe-starten-und-stoppen/) `js` – spawn(..., { detached: true }) macht das Skript zum Führer einer eigenen Prozessgruppe; Stop sendet SIGTERM an die negative PID und nach einer Schonfrist SIGKILL.

### compose-deploy

- [Betriebs-Gate: Ports lokal nur auf 127.0.0.1, offen erst nach geprüfter .env](devops/compose-deploy/betriebs-gate-bind-addr/) `sh yml` – Ports als `${BIND_ADDR:-127.0.0.1}:…`; nur das Deploy-Skript setzt `BIND_ADDR=0.0.0.0`, und zwar erst, wenn die .env alle Betriebsregeln erfüllt (Domain, https, Mail, keine Platzhalter- oder Testkeys). Variante mit `ports: !reset []` in der Betriebs-Datei.
- [Docker Compose: geteilte Infrastruktur plus ein Compose-Projekt pro Mandant](devops/compose-deploy/compose-geteilte-infra-plus-mandanten-stacks/) `sh yml` – Eine Compose-Datei startet Postgres, Redis, MinIO und den Standard-Stack (mit eigener Nicht-Superuser-Rolle, Admin nur im Einmal-Container `db-init`) in einem Netz mit festem Namen; eine zweite beschreibt einen Mandanten-Stack, der sich als externes Netz anhängt (eigene DB-Rolle und eigener MinIO-Benutzer pro Mandant, Ports nur auf 127.0.0.1), und ein Skript vergibt Ports und Secrets. MinIO-Images gepinnt und ziehbar (eingefrorenes Archiv, Hinweis); Mandanten-Rollen kommen weder in `app` noch in `postgres`.
- [Produktions-Compose für einen Server: Caddy, API, Worker, Frontend, DB, Redis](devops/compose-deploy/compose-produktion-ein-server/) `conf yml` – Eine Compose-Datei startet alles auf einem kleinen Server; Caddy holt das Zertifikat selbst und verteilt nach Pfad an API und Next.js, API und Worker teilen Image (Ziel prod) und Env-Block und laufen als eigene DB-Rolle ohne Besitzrechte, migriert wird vorher als Besitzer.
- [Compose mit getrennten Diensten für HTTP, WebSocket, Jobs und Admin-Werkzeuge](devops/compose-deploy/compose-web-ws-jobs-tools/) `sh yml` – Dasselbe Image läuft als gunicorn (HTTP), uvicorn (WebSocket) und Job-Runner; ein tools-Dienst mit eigenem Profil startet nie mit up und hat als einziger die Admin-Zugangsdaten.
- [Kundenordner nie ganz in den Container mounten](devops/compose-deploy/kundenordner-nicht-ganz-mounten/) `mjs yml` – Nur die Dateien, die das Backend liest, als read-only Einzeldatei-Binds mit YAML-Ankern, oder ein Deploy-Skript kopiert sie vor jedem `up` in einen Staging-Ordner. `.env` und `backups/` liegen nie im Container.
- [Render-Blueprint (render.yaml) für einen Node-Webservice](devops/compose-deploy/render-blueprint-yaml/) `yml` – Eine render.yaml beschreibt den Webservice (Region, Plan, Build- und Startbefehl) und alle Umgebungsvariablen; Secrets sind mit sync: false markiert, die Datenbank wird per fromDatabase verwiesen.

### docker

- [Dockerfile für NestJS: Build getrennt von Laufzeit](devops/docker/dockerfile-nestjs-mehrstufig/) `dev-und-prod dockerignore laufzeit-schlank sh` – Mehrstufiges Dockerfile in zwei Varianten (schlankes Laufzeit-Image mit Migration vor dem Start; ein Dockerfile mit den Zielen dev und prod, prod als Standard) samt .dockerignore und Entrypoint-Skript mit Seeds und exec. Ziel `dev` bringt dist/ (Seeds) aus der Build-Stufe mit.

### git-ci

- [CI mit Postgres/PostGIS- und Redis-Diensten, festgenagelten Actions und Abbruch alter Läufe](devops/git-ci/ci-github-actions-mit-diensten/) `yml` – GitHub-Actions-Workflow mit Postgres- und Redis-Service-Containern samt Healthchecks, Actions auf Commit-Hash, Nur-Lese-Token, concurrency und Zeitlimit.
- [CI-Smoke ohne Docker: vite preview mit /api-Proxy statt nginx, Lint nur als Bericht](devops/git-ci/ci-smoke-ohne-docker/) `ts yml` – API und gebautes Frontend starten direkt mit Node. `vite preview` übernimmt per `mergeConfig` die Build-Einstellungen und reicht /api weiter, gewartet wird auf /api/health über den Proxy. Lint läuft mit `continue-on-error`.
- [Git-Hooks in .githooks/: Geheimnisse und private Dateien blocken, Commit-Nachricht prüfen](devops/git-ci/git-hooks-gegen-geheimnisse/) `sh` – Ein Skript als pre-commit und commit-msg: blockt ignorierte Dateien im Index, .env, echte Konfig und Schlüsselmuster (u. a. Stripe, AWS, GitHub) im Zuwachs sowie Abbinder und private Adressen in der Nachricht; Aktivierung über core.hooksPath. Zeilen mit `++` und `.githooks/` werden mitgeprüft.
- [GitHub Action, die stündlich ein Profil-SVG erzeugt, nachbearbeitet und in einen Ausgabe-Branch schiebt](devops/git-ci/github-action-profil-svg/) `yml` – Workflow mit Cron, manuellem Start und Push, der SVGs erzeugt, per Python nachbearbeitet und dist/ in den Branch output veröffentlicht, den die Profil-README einbindet; Actions per Commit-Hash festgelegt.
- [SVG per Python nachbearbeiten: Game of Life auf dem Beitragsraster, Commit-Statistik per GraphQL, getippter Text mit eingebetteter Schrift](devops/git-ci/svg-nachbearbeiten-game-of-life/) `py` – Python-Skript, das ein animiertes Raster-SVG um ein vorberechnetes Game of Life als CSS-Keyframes und eine getippte Textzeile erweitert; Commit-Zahlen kommen in Jahresfenstern aus der GitHub-GraphQL-API.

### lokale-umgebung

- [Lokale App vorübergehend öffentlich zeigen (Cloudflare Quick Tunnel)](devops/lokale-umgebung/demo-per-cloudflare-quick-tunnel/) `sh` – demo.sh startet einen Quick Tunnel ohne Konto, liest die zufällige https-URL aus dem Log und startet die App mit dieser URL als APP_URL/CORS_ORIGIN und ohne Dev-Login, alles nur per Umgebungsvariable.
- [Ein Bash-Skript für die ganze lokale Umgebung](devops/lokale-umgebung/dev-sh-lokale-umgebung/) `sh` – dev.sh mit Unterbefehlen: erzeugt .env mit frischen Secrets, startet Postgres und Redis als benannte Container, wartet auf Bereitschaft, spielt Migrationen ein und startet App-Prozesse im Hintergrund mit PID- und Logdateien.

### proxy-lastverteilung

- [nginx als Load-Balancer, der unter Überlast nicht zum Totalausfall wird](devops/proxy-lastverteilung/nginx-lb-ueberlast-fest/) `conf` – nginx-Konfiguration, die Servicenamen alle 10 s neu auflöst, keine Instanz wegen Timeouts aus dem Pool wirft, nur bei Verbindungsfehlern und nie schreibende Requests wiederholt und eine öffentliche Route 1 s cached.

### server-betrieb

- [Spielserver per Skript in tmux starten, Konfig vorher anpassen](devops/server-betrieb/minecraft-server-start-in-tmux/) `py sh` – Startskript, das per pgrep prüft, ob der Server läuft, ein Resource-Pack-Zip zusammenführt, URL und SHA1 in server.properties einträgt und Java in einer abgekoppelten tmux-Sitzung startet; dazu newworld mit Schutz vor laufendem Server.

### shell-skripte

- [Bash-Grundgerüst: strikter Modus, Skriptverzeichnis, usage aus dem Kopfkommentar, Temp-Aufräumen](devops/shell-skripte/bash-skript-grundgeruest/) `sh` – Wiederkehrende Bash-Bausteine in einem lauffähigen Skript: set -euo pipefail, Skriptverzeichnis über BASH_SOURCE, usage aus dem Kopfkommentar, case-Dispatch mit exec, mktemp -d mit trap, Parameter per ${VAR:-default}.

<a id="testing"></a>
## Testing (`testing/`)

### frontend-tests

- [Minimaler Browser-Ersatz für Node-Tests: „alles geht"-Proxy als `document`, Map als localStorage](testing/frontend-tests/browser-ersatz-proxy-fuer-node-tests/) `ts` – Module, die beim Laden DOM oder localStorage anfassen, lassen sich in Node testen, wenn vorher Globals gesetzt werden: ein Proxy, der bei jedem Zugriff, Aufruf und `new` wieder sich selbst liefert, und ein Map-basierter Storage.
- [React-Hooks unter node:test: eigenes renderHook, flushAsync, FakeEventSource](testing/frontend-tests/react-hooks-testen-ohne-testing-library/) `ts` – Ein handgebautes `renderHook` auf Basis von `react-test-renderer` liefert `result.current`, `rerender`, `unmount`; dazu flushAsync und ein globaler EventSource-Ersatz.
- [Frontend-Logik ohne Browser testen: `fetch`/`document` stubben, Fake-Socket, Fake-Timer](testing/frontend-tests/vitest-globale-stubs-und-fake-timer/) `ts` – Tests in der Node-Umgebung: `vi.stubGlobal` ersetzt `fetch` und `document.cookie`, eine Fake-Socket-Fabrik und Fake-Timer prüfen Requests, Fehlerklassen und Reconnect-Abstände.

### integration

- [Integrations- und Nebenläufigkeitstests gegen echtes Postgres, nur mit Env-Schalter](testing/integration/integrationstest-gegen-echtes-postgres/) `sh ts` – Echte Services von Hand gegen eine frische Postgres-DB verdrahtet (nur Außengrenzen ersetzt) und N parallele Aufrufe gegen dieselbe Zeile; läuft nur mit gesetztem IT_DB.
- [Live-Tests gegen echte APIs, automatisch übersprungen, wenn nicht erreichbar](testing/integration/live-api-tests-ueberspringen/) `ts` – Vor der Suite prüft ein Top-Level-`await`, ob die API erreichbar ist; `describe.skipIf(!reachable)` überspringt sonst alles.
- [Smoke-Test gegen einen laufenden Stack: API per fetch, Browser per Chromium](testing/integration/smoke-test-gegen-laufenden-stack/) `mjs` – Je eine Einzeldatei. Die API-Variante kommt ohne Pakete aus: Fehlerzähler, Warten auf den Stack, verständliche Meldung bei Nicht-JSON und eine laute Warnung, wenn der Login-Test übersprungen wird. Die Browser-Variante sammelt pageerror, eigene 4xx und fehlende Sicherheits-Header (CSP auch als Report-Only) und scrollt einmal.

### lasttest

- [C++-Lastgenerator: pro Thread eine epoll-Schleife mit keep-alive-Verbindungen und festem Sendetakt](testing/lasttest/cpp-epoll-lastgenerator/) `cpp` – Jeder Thread hat eigene nicht-blockierende Sockets und eine epoll-Instanz, sendet im festen Takt, liest Antworten bis sie vollständig sind und verbucht nach einem Drain Offenes als 000.
- [HTTP-Request in Bash messen: Status und Body trennen, Dauer, CSV-Zeile, Fehlerlog](testing/lasttest/curl-request-messen-in-bash/) `sh` – `do_request` ruft curl mit `-w $'\n%{http_code}'`, trennt Body und Status per Parameter-Expansion, misst Millisekunden, schreibt eine CSV-Zeile und hält Body/Status für Folgeaktionen in Variablen.
- [Lasttest als Regel: fester Lauf, Grenzwerte aus dem Profil, Exit-Code](testing/lasttest/lasttest-als-bestanden-check/) `js sh` – Ein Befehl fährt einen festen Lauf gegen die eigene Anwendung, liest die CSVs und vergleicht p95 je Routenklasse, 503-Anteil, 5xx und Timeouts mit Grenzwerten aus dem Profil; Exit 0 = bestanden.
- [Lasttest mit Bash/curl: Engine, austauschbare Ziel-Profile, Live-Dashboard](testing/lasttest/lasttest-engine-und-zielprofile/) `js sh` – Ein Einstieg `lt <ziel> <modus>` lädt ein Ziel-Profil (Shell-Datei mit Variablen und Funktionen) und startet die allgemeine Engine; ein Node-Dashboard ohne Pakete startet die Skripte, liest ihre CSV-Zeilen mit und zeigt den Verlauf per SSE.
- [Lasttest-Stack als Compose-Override mit Replikas, getuntem Postgres und nginx-Load-Balancer](testing/lasttest/lasttest-stack-compose-override/) `conf yml` – Eine Override-Datei ergänzt den Demo-Stack um eigene DB, Redis, Objektspeicher, Worker und mehrere Backend-Gruppen (schnell, schwer, Auth) hinter nginx; Postgres ist für Last eingestellt, die Replikas laufen kompiliert.
- [Lasttest für WebSockets und CPU-Profiling im Container](testing/lasttest/lasttest-websocket-und-profiling/) `js py sh yml` – Ein Node-Skript ohne Pakete öffnet N WebSockets mit Session-Cookies, hält sie und misst Verbindungs- und Zustellzeit; dazu eine Rampe je Verbindungszahl, Störlast-Messung des Hosts und Compose-Overrides für Load Balancer, getuntes Postgres und ein Backend-Image mit py-spy.
- [Lasttest-Modus der App nur mit geteiltem Schlüssel im Header](testing/lasttest/loadtest-modus-per-schluessel/) `sh ts` – Der Lastgenerator schickt bei jedem Request `X-Loadtest-Key`; die App schaltet Sonderverhalten (keine Rate-Limits, langlebige Tokens, Test-Endpunkte) nur frei, wenn ihr eigener Schlüssel gleich ist, und nie mit NODE_ENV=production.
- [Gestufte Raten-Rampe: N Requests pro Sekunde als Hintergrundjobs, pro Stufe auswerten](testing/lasttest/raten-rampe-in-bash/) `sh` – Pro Stufe werden `RATE` Requests je Sekunde gestartet und der Rest der Sekunde geschlafen; danach wird auf alle PIDs gewartet und mit awk zu Versuchen, Erfolgen, avg/p95/max aggregiert, bis die Erfolgsquote unter die Schwelle fällt.
- [Tokens vor dem Lasttest einmal holen und als Pool wiederverwenden](testing/lasttest/token-pool-vorab-holen/) `sh` – Ein gedrosselter Vorlauf loggt jeden Test-User einmal ein und schreibt email,token in eine CSV; Worker i nutzt Token i % Zahl der erfolgreich geholten Tokens; Lücken (fehlgeschlagene Logins) stehen beim Start im Log.

### spiel-tests

- [Spiellogik als reine Funktionen mit injizierbarem Zufall, ein Kampf als Liste von Aktionen testbar](testing/spiel-tests/kampflogik-rein-und-testbar/) `ts` – resolveRound(state, action, rng) gibt einen neuen Zustand zurück und schreibt ins Log statt zu drucken; ein Kampf läuft im Test als Aktionsliste durch.
- [Snapshot-Test, der garantiert: gleicher Seed ergibt dieselbe Karte](testing/spiel-tests/seed-snapshot-test/) `ts` – Für feste Seeds, Themes und Layouts wird die Karte auf eine Signatur (Kennzahlen + Hash) reduziert und gegen einen gespeicherten Snapshot verglichen.

### strukturtests

- [Test-Suite, die das Repo selbst prüft (gitignore, verfolgte Dateien, Historie)](testing/strukturtests/sicherheits-regressionstest-im-repo/) `ts yml` – Tests fragen git direkt (check-ignore, ls-files, show :datei, log), ob heikle Pfade ignoriert, der Index sauber und die Historie frei von Abbindern und privaten Adressen ist; Umlaut-Dateinamen (`-z`, `core.quotePath=false`) und Dateien über 1 MB werden mitgeprüft, git-Fehler lassen den Test scheitern.
- [Strukturtest: jeder Fremdschlüssel mit löschbarem Elternteil hat einen Index](testing/strukturtests/test-fk-braucht-index/) `py sql` – Eine Abfrage auf pg_constraint und pg_index findet Fremdschlüssel ohne Index auf den FK-Spalten; Ausnahmen stehen mit Begründung in einer Tabelle, die SQL-Datei legt fehlende Indizes an.
- [Strukturtest: jede API-Route braucht Login, außer sie steht mit Grund auf einer Liste](testing/strukturtests/test-jede-route-braucht-login/) `py` – Der Test läuft über alle registrierten Operationen der API, prüft ihre Auth-Callbacks und verlangt für offene Routen einen begründeten Listeneintrag.

### test-doubles

- [Fake-Zahlungsanbieter für lokale Entwicklung](testing/test-doubles/fake-payment-gateway-lokal/) `ts` – Ein Umgebungsschalter lädt statt des echten Gateways ein Fake samt Test-Route, das beim Bezahlen dasselbe neutrale authorized-Ereignis (mit Betrag und Währung) verschickt wie der Webhook. Testkassen laufen ab, der Empfänger gleicht Betrag und Währung mit der Bestellung ab.
- [Fake-LLM: vorgegebene Antworten in Reihenfolge, Errors werden geworfen, Aufrufe aufgezeichnet](testing/test-doubles/fake-provider-als-test-double/) `ts` – fakeProvider([...]) erfüllt das Provider-Interface ohne Netz, spielt Antworten und Fehler der Reihe nach ab und zeichnet alle Requests auf.
- [Test-Nähte per Parameter: Default = echt, Test reicht Fake herein](testing/test-doubles/injizierbare-abhaengigkeiten-als-test-naht/) `ts` – Funktionen nehmen ihre Seiteneffekte (Fetcher, DNS, Browser-Fabrik, Uhr, Umgebung) als optionale Parameter oder deps-Objekt mit echtem Default; Tests laufen ohne Netz, Browser und Uhr.
- [ESM-only-Paket in Jest (CommonJS) per moduleNameMapper stubben](testing/test-doubles/jest-esm-paket-per-stub-umgehen/) `ts` – Ein ESM-only-Paket wird für Unit-Tests per moduleNameMapper auf einen Stub mit No-op-Dekoratoren umgelenkt; der Processor wird im Test direkt instanziiert.

### unit-grundlagen

- [Ausnahmen und Kommazahlen testen](testing/unit-grundlagen/junit-ausnahmen-und-gleitkomma/) `cpp cs java py ts` – assertThrows mit Lambda prüft die erwartete Ausnahme und gibt sie für die Nachrichtenprüfung zurück; Kommazahlen werden mit Toleranz verglichen.
- [JUnit 5: Aufbau, frisches Objekt je Test, Grundzusicherungen](testing/unit-grundlagen/junit5-grundgeruest/) `cpp cs java py ts` – Testklasse mit @BeforeEach, das vor jedem Test ein neues Objekt anlegt, und je einem Test pro Verhalten samt Randfällen (leer, null, unbekannt, Groß-/Kleinschreibung).
- [Tests mit node:test: Temp-Verzeichnis pro Test und In-Process-Mock-Server auf Port 0](testing/unit-grundlagen/node-test-mit-mock-http-server-und-tmpdir/) `ts` – Helfer legen je Test ein Temp-Verzeichnis an und starten einen node:http-Mock auf Port 0, der Antworten der Reihe nach liefert (JSON oder SSE) und jede Anfrage aufzeichnet; aufgeräumt wird per t.after().

<a id="algorithmen"></a>
## Algorithmen und Datenstrukturen (`algorithmen/`)

### datenstrukturen

- [Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)](algorithmen/datenstrukturen/baum-layout-mit-konturen/) `cpp cs java py ts` – Jeder Teilbaum kennt je Zeile seine linke und rechte Ausdehnung samt Beschriftung; Geschwister rücken so nah, wie jede gemeinsame Zeile erlaubt, der Elternknoten steht mittig darüber. Ohne DOM, Textbreite geschätzt.
- [Dynamisches Array mit Verdopplung (eigene ArrayList)](algorithmen/datenstrukturen/dynamisches-array-verdopplung/) `cpp cs java py ts` – Liste auf einem Array fester Länge: Kapazität und Größe getrennt, bei vollem Speicher verdoppeln und umkopieren.
- [Queue als Hülle um die verkettete Liste (Komposition)](algorithmen/datenstrukturen/queue-auf-verketteter-liste/) `cpp cs java py ts` – FIFO-Queue hält die Liste als privates Feld statt zu erben; dequeue(n) prüft erst und entnimmt dann (alles oder nichts).
- [Stack auf wachsendem Array](algorithmen/datenstrukturen/stack-auf-array/) `cpp cs java py ts` – Stapel (LIFO) mit push, pop, peek und peek(indexFromTop); leer und falscher Index sind zwei verschiedene Fehlerarten.
- [Verkettete Liste (generisch)](algorithmen/datenstrukturen/verkettete-liste/) `cpp cs java py ts` – Zwei Varianten: doppelt verkettet mit head/tail (O(1) an beiden Enden) und einfach verkettet als Vorstufe mit den typischen Fehlern als so nicht / so richtig.

### geometrie-3d

- [DICOM-CT-Serie per Schwellwert in eine STL-Oberfläche wandeln (nur Standardbibliothek)](algorithmen/geometrie-3d/ct-serie-zu-oberflaeche/) `cpp cs java py ts` – CT-Serie lesen, per Hounsfield-Schwelle ein Volumen bilden, größte Struktur behalten, mit Marching Tetrahedra eine STL-Oberfläche erzeugen.
- [Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe, Nähte per Jump Flooding](algorithmen/geometrie-3d/folie-aus-maske-distanzfeld-poisson-jfa/) `cpp cs java py ts` – Exaktes Distanzfeld (Felzenszwalb) verbreitert die Maske zur Naht, SOR löst Δh = -1 für die Wölbung, Jump Flooding findet je Pixel den nächsten Randpunkt; Rauschen dort gelesen ergibt Falten quer zur Naht.
- [Gitterkarte: Wände als Kanten-Set, Koordinaten als Template-Literal-Typen](algorithmen/geometrie-3d/gitter-mit-kanten-als-waenden/) `cpp cs java py ts` – Wände gehören zur Kante zwischen zwei Feldern (sortierter Schlüssel in einem Set), move liefert ein Ergebnis als Union statt Exception.
- [Mesh verkleinern durch Vertex-Clustering auf einem Gitter](algorithmen/geometrie-3d/mesh-dezimierung-per-vertex-clustering/) `cpp cs java js py ts` – STL-Netz verkleinern: Gitter aus der eigenen Ausdehnung, Ecken je Zelle zu ihrem Mittel zusammenfassen, zusammengefallene Dreiecke entfernen.
- [Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos²](algorithmen/geometrie-3d/rillen-an-regionsgrenzen-mesh-bfs/) `cpp cs java py ts` – Eckpunkte mit Nachbarn anderer Region sind Saat, eine Breitensuche innerhalb der eigenen Region misst den Abstand in Kanten; bis zur Breite wird entlang der Normale weich eingedrückt.

### hashing-abgleich

- [Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen](algorithmen/hashing-abgleich/duplikate-finden-und-mergen/) `cpp cs java py ts` – Gruppiert nach frisch berechnetem Schlüssel, plant den Merge rein funktional (neuester bleibt, ältestes Erstdatum) und führt ihn über injizierte Speicher- und Anhang-Operationen aus (erst speichern, dann die alten Stände löschen; bei Fehler bleibt alles erhalten).
- [Mails Datensätzen zuordnen: Adresse, rekonstruierter Betreff, mehrdeutig heißt nichts setzen](algorithmen/hashing-abgleich/mail-zuordnung-heuristik/) `cpp cs java py ts` – Gesendete Mails und Antworten per Adresse, rekonstruiertem Betreff und Domain zuordnen; Mehrdeutiges wird nicht geraten, sondern als Kandidatenliste angeboten.
- [Stabile ID aus normalisierten Feldern per SHA-256](algorithmen/hashing-abgleich/stabile-id-per-hash/) `cs java py ts` – ID aus normalisiertem Titel und Firma (Gender-Marker, Rechtsform, Diakritika, Interpunktion), als JSON-Array gehasht und auf 16 Hex-Zeichen gekürzt.
- [Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden](algorithmen/hashing-abgleich/verlustfreier-merge-mit-konflikten/) `cpp cs java py ts` – Ein zweiter Import füllt nur Lücken; zwei verschiedene gefüllte Werte werden als Konflikt gemeldet, der bestehende Wert bleibt.

### nebenlaeufigkeit

- [C++-Threads ohne Mutex: eigener Kontext pro Thread, zwei Atomics, Auswertung nach join](algorithmen/nebenlaeufigkeit/cpp-threads-ohne-locks/) `cpp cs java py ts` – Jeder Thread bekommt eigenen Kontext, eigene Datei und eigene Messwerte; geteilt sind nur Stopp-Flag und Zähler als Atomics, gelesen wird erst nach join.
- [Ein Scheduler für zwei gekoppelte Limits ohne Verhungern](algorithmen/nebenlaeufigkeit/scheduler-mit-zwei-limits/) `cpp cs java py ts` – Ein Scheduler prüft Gesamt- und Sortenlimit in einem Schritt und belegt nur, wenn beide frei sind; release weckt alle Wartenden, Ergebnisse werden erst danach der Reihe nach zusammengeführt.

### parser-formate

- [Großes 3D-Modell als kompaktes Binärformat: Int16, Delta-Kodierung, gzip, Entpacken im Browser](algorithmen/parser-formate/binaeres-modellformat-delta-gzip/) `cpp cs java py ts` – Modell als Kopf plus Int16-Positionen und Uint16-Indizes, jeweils als Differenz zum Vorgänger, gzipped; Lesen per DecompressionStream und Präfixsumme, Lader mit Promise-Cache und Wiederholung nach Fehler. Beim Lesen wird der Kopf geprüft (Anzahlen, Länge, Zip-Bombe, Indizes), beim Schreiben NaN und Indizes.
- [CSV-Import: eigener RFC-4180-Parser, Zeilenfehler, Probelauf, sicheres Geld-Parsing](algorithmen/parser-formate/csv-import-eigener-parser/) `cpp cs java py sql ts` – Zustandsautomat für CSV mit erkanntem Trenner, Fehler mit Excel-Zeilennummer, Geldbeträge eindeutig in Cent, Import alles oder nichts mit Probelauf und Upsert nur der Spalten aus der Datei.
- [HTTP/1.1-Antwort inkrementell erkennen: Content-Length, chunked, bis Verbindungsende](algorithmen/parser-formate/http-antwort-parser-inkrementell/) `cpp cs java py ts` – Prüft nach jedem gelesenen Stück, ob eine HTTP-Antwort fertig, unvollständig oder kaputt ist, und liefert Status und keep-alive. 1xx (außer 101) werden übersprungen, Body höchstens 64 MiB, widersprüchliche Content-Length ist kaputt.
- [Datensätze aus Textdatei lesen und per Prüfziffer aussortieren](algorithmen/parser-formate/pruefziffer-zeilen-validieren/) `cpp cs java py ts` – Liest Zeilen aus einer Datei, prüft je Zeile die Prüfziffer (Summe der Zeichencodes modulo 10) und trennt gültige von ungültigen Datensätzen.
- [Rechner in umgekehrter polnischer Notation](algorithmen/parser-formate/rpn-rechner-mit-stack/) `cpp cs java py ts` – Zahlen kommen auf den Stack, ein Befehl prüft seine Stelligkeit, rechnet auf den obersten Werten und lässt den Stack bei Fehlern unverändert.
- [STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln](algorithmen/parser-formate/stl-lesen-und-vertices-verschweissen/) `cpp cs java js py ts` – Liest binäres und ASCII-STL, fasst identische Eckpunkte über einen Schlüssel zusammen und schreibt die Dreiecke auf Indizes um.

### raetsel-spiellogik

- [Suchraum einschränken über Abstands-Rückmeldung](algorithmen/raetsel-spiellogik/kandidaten-eliminierung-ratespiel/) `cpp cs java py ts` – Zahlenraten mit Kandidatenliste: nach jeder Abstandsklasse werden zu nahe und zu ferne Zahlen gestrichen, getippt wird die Mitte der verbliebenen.
- [MasterMind: schwarze und weiße Stifte korrekt zählen](algorithmen/raetsel-spiellogik/mastermind-bewertung/) `cpp cs java py ts` – Bewertet einen Tipp in zwei Durchgängen (erst exakte Treffer, dann falsche Stelle) und markiert verbrauchte Stellen, damit doppelte Zahlen nicht doppelt zählen.

### simulation-physik

- [Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe](algorithmen/simulation-physik/kollision-raster-kreise-boxen/) `cpp cs java py ts` – Hindernisse liegen in einem Raster, sodass nur nahe geprüft werden; niedrige Oberkanten sind begehbar, höhere schieben die Figur heraus.
- [Interaktives Stoffgitter mit Verlet-Integration und Distanz-Constraints](algorithmen/simulation-physik/verlet-stoff/) `cpp cs html java py ts` – Knoten merken sich ihre vorige Position statt einer Geschwindigkeit; Abstands-Constraints lassen die Nachbarn eines gezogenen Knotens folgen. In der TS-Fassung liegt eine Überschrift als Textur auf dem Stoff (affine Dreiecke, je 4 % größer gegen Nahtlinien).

### sortieren

- [Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde](algorithmen/sortieren/bubble-sort-fruehabbruch/) `cpp cs java py ts` – Vergleicht und tauscht Nachbarn; ein Durchlauf ohne Tausch beendet das Sortieren vorzeitig, und jeder Durchlauf hört eine Stelle früher auf.
- [Mergesort (rekursiv, Teile-und-herrsche)](algorithmen/sortieren/merge-sort-rekursiv/) `cpp cs java py ts` – Teilt den Bereich in der Mitte, sortiert beide Hälften rekursiv und führt sie stabil über zwei Lesezeiger zusammen.
- [Radixsort über Countingsort je Dezimalstelle](algorithmen/sortieren/radix-sort-counting-sort/) `cpp cs java py ts` – Sortiert nicht-negative ganze Zahlen ohne Vergleiche: je Dezimalstelle ein stabiler Countingsort mit zehn Zählfächern.

### suchen-sammlungen

- [Nachschlagen in beide Richtungen mit zwei HashMaps](algorithmen/suchen-sammlungen/bidirektionale-map/) `cpp cs java py ts` – Jedes Paar steht über Kreuz in zwei Maps; Einfügen und Löschen pflegen immer beide, damit sie nicht auseinanderlaufen.
- [Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen](algorithmen/suchen-sammlungen/datei-laden-in-hashmap-index/) `cpp cs java py ts` – Liest eine Textdatei zeilenweise, baut je Zeile ein Objekt und legt dasselbe Objekt in zwei Maps ab (nach Nummer und nach vereinheitlichtem Namen).
- [Ein Schlüssel, viele Werte: HashMap mit HashSet als Wert](algorithmen/suchen-sammlungen/map-von-sets/) `cpp cs java py ts` – Autor → Menge seiner Titel: Menge beim ersten Wert anlegen, leere Mengen wieder entfernen, Rückwärtssuche per Durchlauf oder über eine zweite Map.
- [Vereinigung, Schnitt und Differenz mit HashSet](algorithmen/suchen-sammlungen/mengenoperationen-hashset/) `cpp cs java py ts` – Vereinigung, Schnitt und Differenz als Funktionen, die eine neue Menge liefern, statt die Eingabe zu verändern.
- [Suche per Stream: filter, findFirst, orElseThrow](algorithmen/suchen-sammlungen/stream-suche-mit-optional/) `cpp cs java py ts` – Suchbegriff prüfen, Liste per Prädikat filtern, ersten Treffer nehmen und bei leerem Ergebnis eine eigene Ausnahme werfen; dazu removeIf als Gegenstück.
- [Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern](algorithmen/suchen-sammlungen/zwei-zeiger-treffer-zaehlen/) `cpp cs java py ts` – Zählt Übereinstimmungen zweier sortierter Felder in einem Durchlauf (O(n+m)) statt jedes mit jedem, mit Vorher/Nachher-Vergleich und dem Fallstrick unsortierter Eingabe.

### text-verarbeitung

- [HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt)](algorithmen/text-verarbeitung/html-zu-text-normalisieren/) `cpp cs java py ts` – Script/Style samt Inhalt entfernen, Struktur-Tags in Textmarker übersetzen, restliche Tags strippen, Entities genau einmal dekodieren, Zeilen trimmen und Leerzeilen kollabieren. Kommentare, `</script >` und offenes `<script>` werden mit entfernt.
- [Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern](algorithmen/text-verarbeitung/regex-filter-satzbasiert/) `cpp cs java py ts` – Der Text wird in Sätze zerlegt; eine Jahreszahl zählt nur mit Kontextwort im selben Satz und wird durch Optional-/Negationsmarker im selben Satz entschärft.
- [Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten)](algorithmen/text-verarbeitung/slug-und-dateinamen/) `cpp cs java js py ts` – Gemeinsame Normalisierung (Umlaute ausschreiben, alles Nicht-Alphanumerische zu Bindestrich), darüber ein gekürzter Slug für Dateinamen und ein ungekürzter für URL-Pfade.
- [Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung](algorithmen/text-verarbeitung/wortfilter-mit-leetspeak-normalisierung/) `cpp cs java py ts` – Vor der Wortlisten-Prüfung werden Ziffern/Sonderzeichen auf Buchstaben abgebildet und gesperrt geschriebene Einzelzeichen zusammengezogen; geprüft wird Original und Normalform.

### zahlen-statistik

- [Beträge centgenau verteilen (Methode des größten Rests)](algorithmen/zahlen-statistik/cent-verteilung-groesster-rest/) `cpp cs java py ts` – Verteilt einen ganzzahligen Betrag proportional auf Gewichte, sodass die Summe exakt aufgeht; darauf aufbauend MwSt-Aufteilung mit anteiligem Versand.
- [Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen](algorithmen/zahlen-statistik/elo-aus-ereignissen-mit-wasserzeichen/) `cpp cs java py sql ts` – Ein Job liest alle Ereignisse seit dem letzten Lauf, rechnet die Änderungen je Empfänger nach der Elo-Formel aus den Wertungen zu Beginn und schreibt sie in einem Stapel; das Wasserzeichen wird in derselben Transaktion gesperrt und weitergeschoben. Läuft die Zeit rückwärts, rechnet ein Lauf nichts und das Wasserzeichen bleibt.
- [Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich](algorithmen/zahlen-statistik/perzentile-und-fehlerklassen/) `cpp cs java js py sh ts` – Dauern sortieren, Perzentil = Element bei Index floor(n·p/100) (geklemmt); 2xx Erfolg, 4xx erwartete Ablehnung, alles andere Fehler; dieselbe Regel und dieselbe Summary-Zeile in allen Sprachen. Fehlerquote ganzzahlig (Promille, halb auf) in allen Fassungen, Status nur mit genau drei Ziffern.
- [Gewichteter Ablaufplan: Smooth Weighted Round-Robin](algorithmen/zahlen-statistik/smooth-weighted-round-robin/) `cpp cs java py ts` – Aus Gewichten je Ziel wird ein Plan gebaut: je Slot jedem Zähler sein Gewicht addieren, der größte gewinnt und wird um die Gewichtssumme verringert; Anteile stimmen und sind gleichmäßig verstreut.

### zufall-prozedural

- [Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu"](algorithmen/zufall-prozedural/karten-wuerfeln-pruefen-wiederholen/) `cpp cs java py ts` – Der Generator wirft ein Layout aufs Raster und prüft per BFS Erreichbarkeit und Abstände; bei Problemen neuer Versuch mit abgeleitetem Seed, nach der Obergrenze eine Notlösung. Zwei Varianten: Zellen-Raster und Wände als Kanten.
- [Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken](algorithmen/zufall-prozedural/labyrinth-ein-pfad-mindestkurven/) `cpp cs java py ts` – Zufällige Tiefensuche mit Schrittdeckel und Neustart, bis der Weg zum Ziel lang und kurvig genug ist; Gegenstände je ein paar Ecken auseinander, Nischen von einem Feld als Schein-Abzweige.
- [Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)](algorithmen/zufall-prozedural/punkte-gleichmaessig-streuen/) `cpp cs java py ts` – scatter() wirft Punkte flächenproportional auf Dreiecke und behält nur die, die zu allen bisherigen auf derselben Seite den Mindestabstand halten (Hash-Gitter); mit festem Seed sitzen sie bei jedem Lauf gleich.
- [Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL](algorithmen/zufall-prozedural/seed-rng-mulberry32/) `cpp cs java py ts` – Kleiner deterministischer Generator mit range, int, pick, chance; mixSeed leitet per FNV-1a aus Text und Zahl weitere Seeds ab, seedFromUrl liest ?seed=. Alle Sprachfassungen liefern dieselben Zahlen.
- [Zufallszahlen ohne Wiederholung ziehen](algorithmen/zufall-prozedural/zufallsziehung-ohne-duplikate/) `cpp cs java py ts` – Neu würfeln, bis eine noch nicht gemerkte Zahl kommt (HashSet als Merkliste), daneben die Variante per Mischen; darauf aufgebaut 6 aus 45, Bingo-Karte mit Zahlenbereich je Spalte und „irgendein Index außer diesem“ ohne Schleife.

<a id="tools"></a>
## Tools (`tools/`)

### admin-werkzeuge

- [Admin-Konto per CLI anlegen, Passwort nie als Argument](tools/admin-werkzeuge/admin-cli-passwort-aus-umgebung/) `sh ts` – CLI legt das Admin-Konto an oder setzt das Passwort neu; das Passwort kommt verdeckt abgefragt über eine Umgebungsvariable, die Mail wird verschlüsselt gespeichert und per HMAC-Lookup-Hash gefunden.
- [.env-Datei sicher anlegen und einzelne Werte patchen](tools/admin-werkzeuge/env-datei-sicher-anlegen-und-patchen/) `mjs` – Anlegen mit Modus 0600 und frischen Secrets, nie über eine bestehende Datei. Werte mit Zeilenumbruch werden abgelehnt, beim Patchen bleiben die Rechte erhalten. Slug und Port prüft eine Allowlist, dazu ein Check, ob ein neuer Workspace im Lockfile steht.
- [Lokale Console über alle Mandanten als einzelnes Node-Skript](tools/admin-werkzeuge/mandanten-console-lokal/) `html ts` – HTTP-Server ohne Framework auf 127.0.0.1 zeigt alle Mandanten, liest ihre Datenbanken über einen rows-Callback, validiert und schreibt tenant.json atomar und startet Container neu.

### audio

- [Audio-Filter (Bass-Boost) als PipeWire-filter-chain, per Skript an- und ausschaltbar](tools/audio/pipewire-filter-als-user-unit/) `sh` – Skript schreibt eine filter-chain-Konfig in eine Laufzeit-Datei, startet sie als transiente systemd-User-Unit, macht das virtuelle Gerät zur Standardausgabe und merkt den Zustand für den Autostart.
- [Sprachausgabe ohne Ruckeln: TTS im Thread, Ergebnis per Queue, Abspielreihe pro Frame](tools/audio/sprachausgabe-mit-thread-und-queue/) `py` – Abspielreihe aus Texten und Sounds wird pro Frame abgearbeitet; die Synthese läuft im Daemon-Thread, liefert per queue.Queue zurück, und veraltete Aufträge werden über einen Zähler verworfen.

### bildverarbeitung

- [Foto zu Tinte und Maske: Personenmaske, Tinte + Raster, Schraffur](tools/bildverarbeitung/foto-zu-tinte-und-maske/) `mjs py sh` – Eine Bild-Pipeline in drei Schritten. Zuerst schneidet MediaPipe DeepLab lokal im Headless-Chromium und in überlappenden Kacheln die Personen frei. Dann macht ImageMagick daraus zwei Alpha-Masken (Linien + Rasterpunkte), die die Seite per CSS einfärbt, oder Python zeichnet XDoG-Linien mit Schraffur. Mit COVER und FLAT lassen sich Gesichter unkenntlich machen.

### browser-erweiterungen

- [Minimal-Erweiterung (Manifest V3), die einer fremden Seite ein eigenes Aussehen gibt](tools/browser-erweiterungen/browser-erweiterung-seiten-skin/) `css js` – Zwei Content-Scripts: CSS bei document_start für die Oberfläche, JS in der MAIN-World bei document_idle, das Farbskalen über die Objekte der Seite selbst setzt; das Manifest steht im Kopf der JS-Datei.
- [Userscript-Einstellungen: Defaults-Objekt, Persistenz mit GM_getValue/GM_setValue, ein Tasten-Listener](tools/browser-erweiterungen/userscript-einstellungen-gm-storage/) `js` – Defaults-Objekt wird beim Start mit gespeicherten Werten überlagert, Änderungen werden einzeln gespeichert, Fortschritt liegt als JSON unter einem Schlüssel, Hotkeys laufen über einen Listener, ein Countdown ist per Esc abbrechbar.
- [Userscript über zwei Frames: Top-Frame und Cross-Origin-Player-iframe sprechen per postMessage](tools/browser-erweiterungen/userscript-iframe-postmessage/) `js` – Dasselbe Skript läuft in Top-Frame und Player-iframe, erkennt seine Rolle, steigt auf fremden Seiten sofort aus und tauscht markierte Nachrichten per postMessage mit Absenderprüfung aus.

### cli-terminal

- [Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen](tools/cli-terminal/ansi-farben-terminal-ausgabe/) `cpp cs java py ts` – Farbcodes als Konstanten, Zuordnung Zahl → Farbe, Rahmen aus Linienzeichen und Auffüllen nach sichtbarer Breite statt nach Zeichenzahl mit Farbcodes.
- [Kleine Terminal-Oberflächen in Bash: Truecolor, Balken, flackerfreies Neuzeichnen, Tasten mit Timeout](tools/cli-terminal/bash-tui-bausteine/) `sh` – Bausteine für Farben, Füllstandsbalken und Zeilen, Neuzeichnen in einem Rutsch ohne clear, Schleife mit read -rsn1 -t: Taste oder automatisches Auffrischen.
- [CLI ohne Framework: switch über argv, Hilfe-Text, Setup-Kommando mit Checkliste](tools/cli-terminal/cli-dispatcher-ohne-library/) `sh ts` – argv zerlegen, per switch/case auf Kommando-Funktionen verteilen, unbekanntes Kommando mit Hilfe und Exit-Code 2, setup prüft Schritt für Schritt mit Häkchen und legt .env nur an, wenn sie fehlt.
- [Konsoleneingabe so lange wiederholen, bis sie gültig ist](tools/cli-terminal/eingabe-pruefen-in-schleife/) `cpp cs java py ts` – Eine allgemeine Frage-Schleife plus kleine Prüfer je Eingabeart (Menüziffer, Name, Ziffern, Datum, ja/nein); der restliche Code bekommt nur gültige, umgewandelte Werte, Eingabeende beendet die Schleife.
- [Textmenü mit Schleife und switch als Verteiler](tools/cli-terminal/konsolenmenue-befehlsverteiler/) `cpp cs java py ts` – Endlosschleife zeigt das Menü, liest die Wahl und verteilt per switch auf je eine Methode pro Befehl, die Text zurückgibt; ein try/catch um den ganzen Befehl, eine Wahl beendet die Schleife.
- [Python-CLI unter Windows von überall aufrufen: .cmd-Wrapper, Benutzer-PATH, UTF-8, Kurznamen](tools/cli-terminal/python-cli-ueberall-aufrufbar-windows/) `py` – .cmd mit %~dp0 ruft das venv-Python, Ordner in den Benutzer-PATH ohne Admin, stdout/stderr auf UTF-8 (sonst UnicodeEncodeError bei umgeleiteter Ausgabe), Kurznamen einmal nach parse_args auflösen und beim Laden auf Kollisionen prüfen.
- [Spinner und Sammel-Fortschritt im Terminal (TTY vs. Pipe)](tools/cli-terminal/terminal-spinner-tty-bewusst/) `ts` – Im TTY zeichnet ein Timer eine auf Terminalbreite gekürzte Zeile per \r neu, ohne TTY gibt es nur Abschlusszeilen bzw. gedrosselte Zeilen; mehrere Quellen teilen sich eine Statuszeile.

### desktop-linux

- [Claude-Code-Hooks und Statusline anzapfen: Ereignisse als JSONL, Nutzung pro Session, Daemon schreibt Zustand](tools/desktop-linux/claude-code-hooks-zu-jsonl/) `sh ts` – Ein Hook-Skript dampft die Payload mit jq zu einer JSONL-Zeile ein, ein Statusline-Wrapper merkt Nutzung pro Session und reicht stdin weiter, ein Node-Daemon liest Transcripts inkrementell und schreibt state.json atomar.
- [CLI-Timer, der als systemd-User-Timer weiterläuft, auch wenn das Terminal zu ist](tools/desktop-linux/cli-timer-systemd-user/) `py sh` – HH:MM:SS per Regex in Sekunden, stapelbare Optionen, systemd-run --user --on-active legt einen transienten Timer an, der das Skript selbst wieder aufruft; Zustand in Dateien, dazu ein Bildschirm-Blitz in Python.
- [Desktop-Benachrichtigung aus dem Serverprozess (notify-send, best effort)](tools/desktop-linux/desktop-benachrichtigung-vom-server/) `ts` – Der Server ruft `notify-send` per `execFile` auf, wenn ein Lauf endet: sichtbar auch bei geschlossenem Browser-Tab.

### eingabegeraete

- [Tastatur/Maus per evdev exklusiv greifen (Kiosk-App mit sicherem Ausstieg)](tools/eingabegeraete/evdev-geraete-exklusiv-greifen/) `py` – Geräte per Namensteil bzw. Fähigkeiten finden, mit `grab()` exklusiv belegen, per select oder Thread+Queue lesen, Ausstieg durch 5 s Esc, Freigabe immer im finally.
- [Tastatur-LEDs ohne Hersteller-Software: HID-Feature-Reports direkt über /dev/hidraw](tools/eingabegeraete/tastatur-leds-hidraw/) `py` – Gerät über `/sys/class/hidraw/*/device/uevent` per Vendor/Product-ID finden, Befehle als Feature-Report per `ioctl` senden.

### hyprland

- [„Starten oder fokussieren oder durchschalten" für eine App unter Hyprland](tools/hyprland/app-starten-oder-hinspringen/) `sh` – Läuft die App nicht, wird sie gestartet; sonst geht es zum zuletzt benutzten Fenster, und liegt der Fokus schon dort, zum nächsten.
- [Hyprland-Lua: Tastenkürzel je nach aktivem Fenster an eine App weiterreichen (Datei als Kanal)](tools/hyprland/hyprland-tasten-an-app-weiterreichen/) `js lua` – Die Lua-Konfig bindet dieselben Tasten wie der Fenstermanager und hängt bei aktivem App-Fenster den Befehl als Zeile an eine Datei, die die App mitliest und im eigenen Master-Layout ausführt.
- [Kachel-Fenster per Skript öffnen/schließen (hyprctl + jq) mit Fensterregeln in Lua](tools/hyprland/kachel-umschalten-hyprctl/) `lua sh` – Ein Skript schaut per `hyprctl clients -j / jq`, welche Kachel offen ist: dieselbe wird geschlossen, eine andere ersetzt; Lage und Größe kommen aus Lua-Fensterregeln.
- [Auswahl-Ring als Overlay unter Wayland (GTK Layer Shell + Cairo), zweiter Aufruf schließt](tools/hyprland/layer-shell-auswahlring/) `py` – Ein Python-Fenster liegt als Overlay-Layer über allem, zeichnet die Einträge mit Cairo auf einem Kreis und dreht weich nach; eine PID-Datei lässt den zweiten Aufruf den Ring schließen.

### projekt-doku

- [Doku im Repo: Überblick, datierte Entscheidungen, Fehlerlog, Handoffs](tools/projekt-doku/doku-struktur-und-entscheidungslog/) `md` – Feste Dateien unter `docs/`: Übersicht als Einstieg, Architektur mit Glossar und datierten Entscheidungen, Build-Log, Fehlerlog (Symptom/Ursache/Fix), ein Handoff pro Feature, ADRs; dazu AGENTS.md und CHANGELOG.

### projektaufbau

- [C++-Projekt klein halten: Header/Implementierung je Thema, Config-Struct, Makefile mit einem Aufruf](tools/projektaufbau/cpp-projektaufbau-header-und-makefile/) `cpp` – Je Thema `x.hpp`/`x.cpp`, alle CLI-Optionen in einer `Config`-Struct, Fehler als `bool` + `std::string& error`, Makefile mit einem `g++`-Aufruf über `wildcard`.
- [Maven-Projekt: Ordneraufbau und `mvn test`](tools/projektaufbau/maven-standardaufbau/) `java md` – Quelltext unter `src/main/java`, Tests spiegelbildlich unter `src/test/java` im selben Paket, gebaut und getestet wird mit `mvn test`; mit minimaler pom.xml für JUnit 5.
- [TypeScript direkt mit Node ausführen und testen (Type-Stripping, eingebauter Test-Runner)](tools/projektaufbau/node-typescript-ohne-build/) `ts` – `node main.ts` startet ohne Build, Tests laufen mit `node --test`; nur löschbare Typ-Syntax, Importe mit `.ts`-Endung, `import type` für reine Typen.

### pruefskripte

- [Skript, das Wörterbücher prüft: gleiche Keys, benutzte Keys vorhanden, gleiche Platzhalter](tools/pruefskripte/i18n-check-skript/) `js` – Ein Node-Skript ohne Pakete liest DE und EN per Regex, sammelt `t('…')`-Aufrufe und `data-i18n`-Attribute und meldet fehlende Keys, tote Verweise `@{key}` und abweichende `{platzhalter}`.
- [Import-Kreise im Projekt messen (eigener Parser + Tarjan) mit Grenze, die nur sinken darf](tools/pruefskripte/import-kreise-messen-tarjan/) `js` – Ein Skript ohne Pakete liest ab den Einstiegen alle Laufzeit-Importe, findet stark zusammenhängende Komponenten und vergleicht die Größen mit festen Grenzen (Exit 1, wenn größer).
- [Prüfskripte: keine Ressource von fremden Hosts, alle Projektlinks erreichbar](tools/pruefskripte/pruefskripte-fremde-hosts-und-links/) `js` – Ein Node-Skript sucht Stellen, an denen wirklich geladen wird (`src=`, `url()`, `fetch()`, `import()`, Stylesheet-Links), und bricht bei fremden Hosts ab; ein zweiter Modus ruft alle Links ab (HEAD, bei 405 GET) und meldet tote.
- [`noImplicitAny` schrittweise einführen: nur Fehler in einer Datei-Liste zählen](tools/pruefskripte/strict-nur-fuer-saubere-dateien/) `js` – Global bleibt `strict` aus; ein Skript lässt `tsc` mit einer strengeren Konfig laufen und zählt nur Fehler in den Dateien aus `tsconfig.strict.json`.

<a id="gamedev"></a>
## Spieleentwicklung (`gamedev/`)

### audio

- [Alle Sounds synthetisch mit WebAudio (keine Dateien), mit Kompressor, Mindestabstand und 3D-Panning](gamedev/audio/webaudio-synth-sounds/) `ts` – Bausteine envelope, tone und noise ergeben Einschläge, Klirren, Knistern; Kompressor, Mindestabstand je Art, HRTF-Panner und Drone mit LFO.

### eingabe

- [Gamepad API: einmal pro Frame abfragen, radiale Deadzone, Flanken erkennen, Rumble](gamedev/eingabe/gamepad-polling-deadzone/) `ts` – navigator.getGamepads() pro Frame lesen, Knöpfe mit dem Vorframe vergleichen, Sticks durch radiale Deadzone; Touch speist dieselbe Struktur.
- [Eingabe mit umstellbarer Tastenbelegung: Aktionen als Tabelle, Belegung im Storage, gehaltene Tasten als Set](gamedev/eingabe/tastenbelegung-umstellbar/) `ts` – Standard-Belegung aus einer Aktions-Tabelle, gespeicherte Belegung darüber; gehaltene Tasten als e.code im Set, blur lässt alles los. Gespeicherte Belegung wird je Aktion geprüft (falsche Form → Standard).
- [Virtueller Joystick für Touch-Geräte, der Tastatur-Ereignisse simuliert](gamedev/eingabe/touch-joystick-ueber-emulator/) `css html ts tsx` – Zwei Daumen-Sticks über einem eingebetteten Spiel übersetzen Berührungen in keydown/keyup am Fenster; sichtbar nur bei pointer: coarse.
- [Handy-Modus: Gerätewahl vor dem Laden, Vollbild und Querformat, gedrehte Seite als Ersatz, Touch-Stick](gamedev/eingabe/touch-steuerung-und-gedrehte-seite/) `css ts` – Startbildschirm wählt Desktop oder Handy; ohne Querformat-Sperre wird die Seite per CSS um 90° gedreht und jede Berührung über toView umgerechnet.

### hud-oberflaeche

- [HUD frei verschiebbar: Elemente in Wrappern, Lage in Prozent ab Anker, Overrides im Storage](gamedev/hud-oberflaeche/hud-layout-editor/) `css ts` – Jedes HUD-Element steckt in einem position: fixed-Wrapper; Lage = Layout plus eigene Änderung in Prozent ab Anker, mit Bearbeiten-Modus. Gespeicherte Lagen werden je Eintrag geprüft (Anker, endliche Zahlen, Größe geklemmt).

### kampf-regeln

- [Rundenbasierter Kampf: Zugreihenfolge, Treffer, Schaden](gamedev/kampf-regeln/rundenbasiertes-kampfsystem/) `cpp cs java py ts` – Der Schnellere greift zuerst an, der Zweite nur, wenn er noch lebt und nicht zurückschreckt; ein Zug läuft in festen Schritten, der Zufall kommt von außen.
- [Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende](gamedev/kampf-regeln/statuseffekte-im-kampf/) `cpp cs java py ts` – Eine Tabelle beschreibt jeden Effekt (Chancen fürs Auslösen, Aufheben, Aussetzen, Selbsttreffer, Dauerschaden, Dauer); drei Funktionen wenden sie an.

### ki-balancing

- [Balancing als Daten-Tabellen: Gewichte, Seltenheiten, Preise, Platzhalter markiert](gamedev/ki-balancing/balancing-tabellen/) `ts` – Zahlen stehen gesammelt in Tabellen ohne Spiellogik-Importe, Formeln getrennt davon; gewichtete Auswahl über kumulierte Schwellen, vorläufige Werte mit // PH.
- [Gegner-KI als kleiner Zustandsautomat: idle, combat, evade, flee](gamedev/ki-balancing/mob-zustandsautomat/) `ts` – Ein Mob geht bei Aggro in den Kampf, ruft Nachbarn, flieht bei wenig Leben und läuft unverwundbar heim; Übergänge in wenigen Funktionen, erlaubte Wechsel als Tabelle.

### partikel-shader

- [Partikel ohne CPU-Schritt: Flugbahn als Funktion der Zeit im Vertex-Shader](gamedev/partikel-shader/gpu-partikel-geschlossene-form/) `ts` – Jeder Tropfen bekommt Geburtszeit, Lebensdauer, Richtung und Tempo als Attribute; der Vertex-Shader rechnet die Wurfparabel aus der Zeit, optional mit Landung am Boden.
- [Partikel und Blitze als fester Pool in einem Puffer (ein Draw Call, ältester Platz wird überschrieben)](gamedev/partikel-shader/partikel-pool-ringpuffer/) `ts` – Ein THREE.Points mit festen Plätzen: neue Partikel überschreiben den ältesten, ohne lebende ist das Mesh unsichtbar; Blitze teilen einen interleaved Buffer und laufen danach im Shader.
- ["Goo"-Effekt: Kleckse verschmelzen per Weichzeichnen und Alpha-Schwelle](gamedev/partikel-shader/pygame-metaball-effekt-ohne-shader/) `py` – Kreise auf verkleinerter Offscreen-Fläche, zweifaches smoothscale als Weichzeichner, dann Alphakanal mit Schwelle und Kontrast hart nachziehen: benachbarte Kleckse fließen zusammen.
- [Soft Particles: Partikel in einem kleineren Puffer rendern und gegen die Szenen-Tiefe ausblenden](gamedev/partikel-shader/weiche-partikel-eigener-pass/) `ts` – Partikel in eigener Szene und kleinerem RenderTarget; der Shader liest die Tiefentextur der Hauptszene und blendet nahe an Geometrie weich aus; dazu Licht-Pool fester Größe.

### simulation-raster

- [Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung](gamedev/simulation-raster/game-of-life-torus-zykluserkennung/) `cpp cs java py ts` – Zellautomat: jede Generation in ein neues Feld rechnen, Nachbarn mit Umlauf am Rand zählen, Wiederholung über eine Hash-Tabelle der bisherigen Felder erkennen.
- [Rasterspiel mit Feldcodes und Aufdecken im Umkreis](gamedev/simulation-raster/rasterspiel-aufdecken-im-radius/) `cpp cs java py ts` – Minesweeper-Variante: der Feldcode bestimmt, ob 1×1, 3×3 oder 5×5 aufgedeckt wird; Eingaben wie B7 prüfen und umrechnen, Zähler bestimmen das Spielende.

### spielschleife

- [Game-Loop: gedeckeltes dt, getrennte Simulation und Darstellung, Hitstop und Zeitlupe über die Sim-Zeit](gamedev/spielschleife/spielschleife-dt-hitstop/) `ts` – Loop mit dt-Deckel, Sim-Zeit aus Hitstop und Zeitlupen-Faktoren, update nur ohne Pause, Darstellung immer; dazu Reset-Kanal mit Rängen.
- [Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?](gamedev/spielschleife/spielschleife-mit-neustart/) `cpp cs java py ts` – Daten einmal laden, dann wiederholt: Auswahl, Gegner würfeln, Partie mit Rundengrenze, Zustand zurücksetzen, Frage nach Fortsetzung.

### spielstand

- [Spielstand als kopierbarer Code: kompaktes JSON, Base64, Prüfsumme, Versionsfeld](gamedev/spielstand/spielstand-code-base64-pruefsumme/) `cpp cs java py ts` – Stand als kompaktes JSON nach Base64 mit 4 Hex-Zeichen Prüfsumme; Import prüft Prüfsumme und Version, ersetzt erst nach Rückfrage und säubert die Daten.
- [Spielstand laden: Schritt für Schritt säubern, kaputten Stand sichern, Schema-Version für Migrationen](gamedev/spielstand/spielstand-saeubern-backup-schema/) `ts` – Laden mischt Standardwerte, säubert in einzeln abgesicherten Schritten, sichert unlesbare Stände als Backup (höchstens 3) und steuert Migrationen über ein Schema-Feld.

### terminal-spiele

- [Terminal-Spiel: Screen-Stack, Tastenbelegung als Daten, Raw-Mode-Eingabe](gamedev/terminal-spiele/screen-stack-terminal-ui/) `ts` – Der oberste Screen auf dem Stack rendert und bekommt Eingaben; eine Tabelle Aktion zu Tasten speist Eingabe und Hilfe; stdin im Raw-Mode.

### three-grundlagen

- [First-Person-Gerüst mit three.js: Renderer nach Gerät, Pointer Lock, Tasten, Loop, Resize](gamedev/three-grundlagen/first-person-geruest-pointerlock/) `ts` – Renderer nach Gerät, Maus-Blick über Pointer Lock mit Pause bei Verlust, gehaltene Tasten, rAF-Loop, Kollision aus einem Zeichen-Raster.
- [GLB-Modelle laden, klonen und Animations-Clips über eine Daten-Tabelle zuordnen](gamedev/three-grundlagen/gltf-laden-clips-zuordnen/) `ts` – GLTFLoader lädt Modelle einmal, SkeletonUtils.clone erzeugt Instanzen mit eigenem Mixer; eine Tabelle bildet Spiel-Clipnamen auf Modellnamen ab, Fehlendes ersetzt Code.
- [Figuren aus Primitiven als ein SkinnedMesh pro Material, Ausrüstung an Bones ins Körper-Mesh gemergt](gamedev/three-grundlagen/modelle-mergen-knochen/) `ts` – Figuren aus gecachten Primitiven, pro Material zu einem SkinnedMesh verschmolzen und starr an Knochen gebunden; Ausrüstung wird ins Körper-Mesh gemergt, Leuchten über ein Vertex-Attribut, Kontur im Shader.
- [Item-Vorschaubilder aus dem echten 3D-Modell rendern und als data-URL merken](gamedev/three-grundlagen/offscreen-vorschaubilder/) `ts` – Ein geteilter Offscreen-Renderer rendert ein Item nur bei Bedarf und merkt das Bild als data-URL unter einem Schlüssel aus den sichtbaren Eigenschaften; Nachladen über Platzhalter mit Zeitbudget pro Frame.
- [three.js-Grundgerüst: Renderer, Kamera, Licht, EffectComposer mit Bloom und eigenem Post-Shader, Resize](gamedev/three-grundlagen/three-renderer-postprocessing-setup/) `ts` – Renderer mit gedeckeltem Pixel-Ratio und ACES-Tonemapping, Nebel, Licht, Composer mit RenderPass, Bloom, eigenem ShaderPass und OutputPass, Resize.

<a id="llm"></a>
## LLM (`llm/`)

### agenten-tools

- [Schicht 1 vor dem Modell: kurze Befehle per Stichwort direkt zur Bestätigungskarte](llm/agenten-tools/keyword-schicht-vor-dem-llm/) `ts` – Kurze Eingaben ohne Fragezeichen und ohne Verneinung werden per Regex auf ein Tool + Argumente abgebildet und ohne Modellaufruf als Vorschlag angezeigt.
- [Tool-Calling-Agent-Loop: Rechte im Code, ändernde Tools nur als Vorschlag](llm/agenten-tools/tool-calling-agent-loop-mit-bestaetigung/) `ts` – Schleife Modell ↔ Tools bis zur reinen Textantwort; lesende Tools laufen sofort, ändernde (mit Pflicht-describe) werden zu einem Vorschlag, der sitzungsgebunden auf dem Server liegt und den erst executePending(id) nach Bestätigung genau einmal ausführt.

### ausgabe-pruefung

- [JSON aus einer LLM-Antwort holen und Schema erzwingen](llm/ausgabe-pruefung/json-aus-llm-antwort/) `ts` – Code-Fences und Prosa abschneiden und das äußerste Objekt/Array parsen; ohne JSON-Modus steht das Schema im System-Prompt, mit Ollama erzwingt ein JSON-Schema als format die Enum-Werte. `extractJson` mit klammerbewusstem Scanner (erstes vollständiges JSON, `expect` optional).
- [LLM-Text hart validieren und gestuft neu generieren](llm/ausgabe-pruefung/llm-ausgabe-pruefen-und-neu-generieren/) `ts` – Die Antwort wird gegen harte Regeln geprüft (Absatzzahl, Floskel-Regexe, Mengenangaben, Pflichtbegriffe) und bei Verstoß oder Timeout mit eigenen Einstellungen pro Versuch neu erzeugt, sonst übersprungen und protokolliert.
- [Wiederholung über eine Timeout-Liste; Nutzer-Abbruch gewinnt sofort](llm/ausgabe-pruefung/retry-mit-timeout-plan-und-abbruch/) `ts` – withRetry läuft über ein Array von Timeouts (Länge = Anzahl Versuche); jeder Versuch bekommt ein Signal aus Timeout und Aufrufer-Signal, ein Abbruch des Aufrufers beendet den Lauf ohne weiteren Versuch.

### benchmarks

- [Bench-Skripte: feste Stichprobe, echter Codepfad, Ergebnisse fortlaufend in Markdown](llm/benchmarks/bench-skripte-fuer-modelle/) `ts` – Eine deterministische, geschichtete Stichprobe läuft nur lesend durch denselben Entscheidungs-Pfad wie der echte Lauf; pro Modus eine Zeile in results.md, Detaildatei, Vorhersagen als JSON und --rescore ohne Modell.
- [RAG-Suche messen statt raten: Fragenset, Kontext-Treffer, Sweep, verblindetes Urteil, Dev/Test](llm/benchmarks/suche-messen-statt-raten/) `md` – Kennzahl "richtige Datei im Modell-Kontext" statt Top-30, Parameter-Sweep ohne Modell, Antworten verblindet bewerten, Test-Set erst am Ende; Ergebnis 54 % → 87 %, Embeddings ohne Gewinn.

### chat-sitzung

- [Chat-Sitzung: feste Regeln im Code, cachefreundliche Prompt-Reihenfolge, Warmup, Markdown-Protokoll](llm/chat-sitzung/chat-session-prompt-cache-und-warmup/) `ts` – System-Prompt aus festen Regeln, Persönlichkeit, Info-Sheet und Datum (Seltenes vorn); Warmup mit maxTokens 1, Vorschläge in einer Map ohne Dubletten, Protokoll per appendFile, ein Turn zur Zeit. Tool-Ergebnis steht als Tool-Nachricht am ursprünglichen Aufruf, nicht als user-Notiz.
- [Dauerhafte Notizen in einem Markdown-Abschnitt („## Gelernt“) pflegen](llm/chat-sitzung/markdown-abschnitt-als-gedaechtnis/) `ts` – Der Agent darf in der vom Nutzer gepflegten Markdown-Datei nur Zeilen im Abschnitt „## Gelernt“ anhängen oder entfernen; die Datei wird in Kopf, Zeilen und Rest zerlegt und wieder zusammengesetzt. Merken und Vergessen sind ändernde Tools, nur nach Bestätigung.

### klassifizierung

- [Klassifizierer-Modell: ein Feld pro Aufruf, Ein-Buchstaben-Antwort, gemeinsamer Präfix einmal vorgewärmt](llm/klassifizierung/ein-buchstaben-klassifizierer-mit-prefix-priming/) `ts` – Pro Aufruf ein Feld, Antwort ein Buchstabe (maxTokens 4, temperature 0), zwei Versuche, sonst null; alle Prompts teilen System + Schema als wortgleichen Präfix, der einmal pro Lauf allein geschickt wird.
- [Modell-Urteile pro Eingabe dauerhaft cachen, Fehlschläge nicht](llm/klassifizierung/klassifizierer-urteile-cachen/) `ts` – Jede Mail bekommt einen Schlüssel aus Datum, Absender und Betreff; das Urteil liegt in einer JSON-Datei, bekannte Schlüssel kosten keinen Modellaufruf, ein fehlendes Urteil bleibt offen und wird beim nächsten Lauf erneut versucht.

### lokaler-betrieb

- [Exklusiver Modell-Schalter: höchstens N Modelle im RAM, andere warten oder werden entladen](llm/lokaler-betrieb/exklusiver-modell-schalter/) `ts` – Jeder Chat-Aufruf läuft durch exclusive(model, fn): Belegungen über eine Promise-Kette, gleiches Modell parallel, andere warten; vor dem Laden wird entladen, nach Timeout hart beendet, sonst abgelehnt.
- [llama-server auf einem 16-GB-Laptop ohne GPU: Flags, die RAM sparen](llm/lokaler-betrieb/llama-server-auf-16gb-laptop/) `md` – --parallel 1, --no-repack, --reasoning off, --cache-ram 0 (der Prompt-Cache ließ den Server von 3 auf 7.3 GB wachsen), --ctx-checkpoints 2; Messwerte für ein 4B-Modell auf der CPU und der Energiesparmodus als Bremse.
- [llama.cpp im Router-Modus starten (Presets, Modell-Limit, Leerlauf-Schlaf)](llm/lokaler-betrieb/llama-server-router-startskript/) `conf sh` – Ein Bash-Skript ersetzt Platzhalter in der Preset-INI, schreibt sie in ein Laufzeitverzeichnis und startet llama-server mit --models-preset, --models-max und --sleep-idle-seconds.
- [Lokalen Server bei Bedarf starten: probe, Rückfrage, detached spawn, auf Bereitschaft warten](llm/lokaler-betrieb/lokalen-server-bei-bedarf-starten/) `ts` – ensureLocalServer prüft per Health-Request, ob der Server läuft; wenn nicht und der Host lokal ist, fragt es nach (nur mit Terminal; ohne TTY wie Cron, Pipe oder CI startet es ohne Rückfrage), startet losgelöst mit Logdatei und pollt bis zum Timeout; parallele Aufrufe für denselben Host teilen sich einen Start.
- [Vor dem Wecken eines Modells RAM-Bedarf und freien Speicher anzeigen](llm/lokaler-betrieb/ram-rueckfrage-vor-modellstart/) `ts` – Der Server meldet pro Rolle Ladezustand, GGUF-Dateigröße und MemAvailable; die Oberfläche fragt per confirm, bevor ein Lauf ein schlafendes Modell weckt, und fragt nicht, wenn alles geladen ist.

### provider

- [Neutrales LLM-Provider-Interface mit Registry und env-Auswahl](llm/provider/llm-provider-interface-registry/) `ts` – Aufrufer kennen nur LlmProvider und ein neutrales ChatRequest; getProvider() wählt per Umgebungsvariable aus einer Map, ein unbekannter Name wirft, optionale Fähigkeiten sind optionale Methoden.
- [Provider-Registry als Konfigdatei: Adapter, baseURL, Name der env-Variable, Fähigkeiten](llm/provider/llm-registry-als-config/) `ts` – Eine JSON-Registry beschreibt jeden Anbieter (Adapter, baseURL, Name der env-Variable, Fähigkeiten); eine Factory löst pro Aufgabe Anbieter + Modell auf, prüft Fähigkeiten und baut den passenden Adapter. Nur *_API_KEY-Variablen, nur https (außer localhost).
- [Client für OpenAI-kompatible Chat-APIs mit SSE-Streaming und Tool-Calls](llm/provider/openai-kompatibler-sse-client/) `ts` – openAiChat baut den Body aus dem neutralen Request und liefert Text, bei stream: true aus den data:-Zeilen zusammengesetzt; openAiChatTools übersetzt Tool-Runden ins Wire-Format und zurück.

### suche-rag

- [BM25-Suche für gemischt deutsch/englische Repos: Umlaute, leichtes Stemming, Komposita, gewichtete Zusatzbegriffe](llm/suche-rag/bm25-suche-deutsch-englisch/) `py` – Invertierter Index ohne Embeddings: camelCase trennen, ä→ae, Stoppwörter de+en, Endungen kappen, Dateiname/Überschrift höher gewichten, Präfix- und Kompositum-Varianten aus dem Vokabular; Modell-Suchbegriffe zählen 0.3 und nicht zur Abdeckung.
- [RAG-Kontext packen und Zitate prüfen](llm/suche-rag/kontext-packen-und-zitate-pruefen/) `py` – Token-Budget aus dem Kontextfenster, erst 4 verschiedene Dateien, dann weitere gute Abschnitte, Rest überspringen statt abschneiden; Quellen als [n] nummeriert, Zitate außerhalb 1..n werden als ungültig gemeldet.

-- Öffentliche Formulare: Mail-Bomben-Bremse in SQL statt im Speicher einer Instanz
-- Wozu:      Die .ts-Datei zählt Bestätigungsmails pro Empfänger in einer Map. Das gilt nur für EINE Instanz und
--            ist nach jedem Neustart leer. Hier stehen dieselben Grenzen in der Datenbank, in dem Statement,
--            das ohnehin schreibt: kein Extra-Roundtrip, gilt über alle Instanzen, überlebt Neustarts.
-- Ablauf:    1. Gesamtlimit: INSERT … SELECT … WHERE (Zahl der letzten Stunde) < N. Über dem Limit wird nichts
--               gespeichert und keine Mail geschickt; die Antwort an den Client bleibt dieselbe (204).
--            2. Cooldown je Adresse: INSERT … ON CONFLICT DO UPDATE … WHERE last_sent_at <= now() - 1 h.
--               RETURNING liefert nur dann eine Zeile, wenn wirklich gesendet werden darf.
--            3. Tageslimit für Bestätigungen: die Anfrage wird IMMER gespeichert (vielleicht ein echter Kunde),
--               nur die Bestätigung entfällt über dem Limit.
--            4. Die Bestätigungsmail trägt keinen Freitext des Absenders (kein Name, keine Nachricht), nur festen
--               Text und höchstens Werte aus der eigenen DB (Produkttitel). Sonst ist das Formular ein Spam-Relais
--               mit unserem Absender und unserer Marke.
-- Herkunft:  myWebLib: skeletons/s2-product/api/src/modules/contact.module.ts, newsletter.module.ts,
--            skeletons/s2-product/api/migrations/004_mail_limits.sql,
--            skeletons/s3-shop/backend/src/modules/core/shop/shop-requests.service.ts (Tageslimit),
--            skeletons/s3-shop/backend/src/common/mail/mail.service.ts (sendRequestReceivedEmail ohne Namen)
-- Braucht:   PostgreSQL 13+.
-- Starten:   createdb ref_demo && psql -v ON_ERROR_STOP=1 -d ref_demo -f oeffentliches-formular-absichern.mail-limits.sql
-- Geprüft:   nein, nur gelesen (2026-12-02).
--
-- Grenze: "atomar" heißt hier ein Statement, nicht serialisiert. Unter READ COMMITTED sehen N gleichzeitige
-- Requests denselben Zählerstand; das Gesamtlimit kann um die Zahl paralleler Requests überschritten werden
-- (bei 5/min pro IP und Route ein paar Mails, nicht tausende). Wer es exakt braucht, nimmt vor dem INSERT
-- pg_advisory_xact_lock(hashtext('contact-limit')). Der Cooldown je Adresse ist dagegen exakt: ON CONFLICT
-- sperrt die Zeile, der zweite Request sieht das neue last_sent_at.

CREATE TABLE messages (
    id         bigserial PRIMARY KEY,
    name       text NOT NULL,
    email      text NOT NULL,
    text       text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_created ON messages (created_at);   -- für den Zähler, sonst Seq-Scan bei jedem Request

CREATE TABLE subscribers (
    email        text PRIMARY KEY,                -- schon kleingeschrieben gespeichert
    token        text NOT NULL UNIQUE,
    confirmed    boolean NOT NULL DEFAULT false,
    last_sent_at timestamptz
);
CREATE INDEX subscribers_last_sent ON subscribers (last_sent_at);

CREATE TABLE requests (
    id         bigserial PRIMARY KEY,
    email      text NOT NULL,
    message    text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX requests_created ON requests (created_at);

-- ── 1) Kontakt: höchstens 100 Nachrichten pro Stunde, insgesamt ────────────────────────────────────
-- Leeres RETURNING → nichts gespeichert, keine Mail an den Betreiber. Antwort trotzdem 204.
PREPARE contact(text, text, text) AS
    INSERT INTO messages (name, email, text)
    SELECT $1, $2, $3
     WHERE (SELECT count(*) FROM messages WHERE created_at > now() - interval '1 hour') < 100
    RETURNING id;

-- ── 2) Newsletter-Anmeldung: je Adresse höchstens eine Mail pro Stunde, insgesamt höchstens 200 ─────
-- Neue Adresse: INSERT, wenn das Gesamtlimit es erlaubt. Bekannte Adresse: nur neues Token + Mail, wenn
-- unbestätigt UND die letzte Mail älter als eine Stunde ist. Sonst leeres RETURNING → keine Mail.
-- Jede Adresse zählt pro Stunde höchstens einmal, also ist count(last_sent_at > …) die Zahl der Mails.
PREPARE subscribe(text, text) AS
    INSERT INTO subscribers (email, token, last_sent_at)
    SELECT lower($1), $2, now()
     WHERE (SELECT count(*) FROM subscribers WHERE last_sent_at > now() - interval '1 hour') < 200
    ON CONFLICT (email) DO UPDATE SET token = EXCLUDED.token, last_sent_at = now()
     WHERE subscribers.confirmed = false
       AND (subscribers.last_sent_at IS NULL OR subscribers.last_sent_at <= now() - interval '1 hour')
    RETURNING email;
-- Das Gesamtlimit gilt auch für bekannte Adressen: liefert das SELECT keine Zeile, gibt es nichts einzufügen
-- und damit auch keinen Konflikt, also auch kein UPDATE. Über dem Limit bleiben Wiederholungen stumm.

-- ── 3) Anfrage: immer speichern, Bestätigung nur bis 50 pro Tag ───────────────────────────────────
-- Ein Statement speichert und liefert, ob die Bestätigung noch ins Tageslimit passt.
PREPARE request(text, text) AS
    WITH ins AS (
        INSERT INTO requests (email, message) VALUES ($1, $2) RETURNING id
    )
    SELECT ins.id,
           (SELECT count(*) FROM requests WHERE created_at >= date_trunc('day', now())) < 50 AS send_confirmation
      FROM ins;
-- Das Zählen sieht die eben eingefügte Zeile nicht (gleicher Snapshot), darum "< 50" statt "<= 50".

-- ── 4) Bestätigungstext: kein Freitext des Absenders ──────────────────────────────────────────────
-- Falsch:  "Hallo ${name}, danke für deine Nachricht: ${text}"   → jeder kann über unseren Server Text an
--          beliebige Adressen schicken ("Hallo, Ihr Konto wurde gesperrt, klicken Sie hier …").
-- Richtig: "Hallo, deine Anfrage ist angekommen. Ich melde mich innerhalb von ein paar Tagen."
--          Erlaubt sind nur Werte aus der eigenen DB (z. B. der Produkttitel per ID), HTML-escaped.

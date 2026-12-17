-- Laufzeit-Einstellungen: nur die Abweichungen von der Basis-Config, je (modul, feld)
-- Teil von laufzeit-einstellungen-whitelist-abweichung (siehe Kopf der .ts-Datei).
-- Nur Schema, keine Daten. Tabellen ohne Schema-Präfix: das Schema bestimmt search_path
-- (im Original kernel.einstellungen und kernel.audit).
-- Herkunft:  myWebLib (Saos' eigener Code): packages/kernel/db/kernel/005.sql (Tabelle),
--            packages/kernel/db/kernel/004.sql (audit, audit_log), hier verkürzt.

CREATE TABLE einstellungen (
    -- Modulname wie in der Registrierung (anmelden).
    modul text NOT NULL,
    -- Feld der Modul-Config. Ob es freigegeben ist, prüft die App beim Schreiben UND beim Lesen:
    -- fällt ein Feld aus der Freigabe, bleibt die Zeile liegen, wird aber nicht mehr angewendet.
    feld text NOT NULL,
    -- Der geparste Wert (nach Trim/Defaults des Schemas), nicht die Roh-Eingabe.
    wert jsonb NOT NULL,
    geaendert timestamptz NOT NULL DEFAULT now(),
    geaendert_von uuid,
    PRIMARY KEY (modul, feld)
);

-- Kurzform des Audits. Die volle Fassung (append-only per Trigger, Schreiben nur über eine SECURITY-DEFINER-
-- Funktion) steht in db/trigger-constraints/append-only-tabelle-per-trigger und audit-trigger-security-definer.
CREATE TABLE audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    zeit timestamptz NOT NULL DEFAULT now(),
    akteur uuid,
    aktion text NOT NULL,
    ziel text,
    grund text CHECK (length(grund) <= 500),
    details jsonb NOT NULL DEFAULT '{}'::jsonb
);

-- Der Akteur kommt aus der Transaktion (set_config('app.user_id', …, true)), nicht vom Aufrufer.
-- Nach COMMIT/ROLLBACK ist die Einstellung wieder leer.
CREATE FUNCTION audit_log(p_aktion text, p_ziel text, p_grund text, p_details jsonb) RETURNS void
    LANGUAGE sql
AS $$
    INSERT INTO audit (akteur, aktion, ziel, grund, details)
    VALUES (nullif(current_setting('app.user_id', true), '')::uuid, p_aktion, p_ziel, p_grund,
            coalesce(p_details, '{}'::jsonb))
$$;

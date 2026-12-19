/*
Admin-Konto per CLI anlegen, Passwort nie als Argument

Wozu:      Das erste Admin-Konto (oder ein vergessenes Passwort) wird per Kommandozeile gesetzt, ohne
           Registrierungs-Endpunkt. Das Passwort kommt aus der Umgebungsvariable ADMIN_PASSWORD, nicht aus
           argv: Argumente stehen für alle Benutzer lesbar in der Prozessliste (`ps aux`) und in der
           Shell-History, die Umgebung eines Prozesses sieht nur derselbe Benutzer (/proc/<pid>/environ).
Ablauf:    1. Mail aus argv[2] prüfen, Passwort aus process.env lesen und Mindestlänge prüfen.
           2. Passwort mit scrypt hashen (Salt pro Passwort, Parameter stehen mit im Hash).
           3. Mail über einen HMAC-Lookup-Hash suchen (die Mail selbst liegt verschlüsselt in der DB,
              darauf kann man nicht mit WHERE suchen).
           4. Gefunden -> Passwort und Rolle aktualisieren. Sonst -> anlegen. Zweimal aufrufen ist harmlos.
Herkunft:  eigenes Projekt (privat): backend/src/cli/set-admin.ts, backend/src/common/crypto/crypto.helper.ts, dev.sh (cmd_admin),
           docs/deploy.md (Schritt 7)
Braucht:   Node >= 22.18 (führt .ts direkt aus). Für den echten Lauf zusätzlich `pg` (geprüft mit pg 8)
           und PostgreSQL (geprüft mit 16). Die Demo braucht nichts.
Starten:   Demo:  node admin-cli-passwort-aus-umgebung.ts --demo
           Echt:  DATABASE_URL=postgres://localhost/mydb APP_ENCRYPTION_KEY=<64 Hex-Zeichen> \
                  ADMIN_PASSWORD='…' node admin-cli-passwort-aus-umgebung.ts admin@example.com
                  (bequemer über admin-cli-passwort-aus-umgebung.sh, das fragt das Passwort verdeckt ab)
Geprüft:   ja, am 2026-11-16 mit `node admin-cli-passwort-aus-umgebung.ts --demo` und einem echten Lauf
           gegen PostgreSQL 16 mit pg 8 (anlegen, dann erneut aufrufen = Passwort neu setzen)
*/
import { createCipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import assert from 'node:assert/strict';

// Alles, was das Skript von der Datenbank braucht. So läuft die Demo ohne Postgres.
type Query = (sql: string, params: unknown[]) => Promise<Record<string, any>[]>;

// ---------- Krypto-Helfer ----------

function appKey(): Buffer {
    const hex = process.env.APP_ENCRYPTION_KEY ?? '';
    if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('APP_ENCRYPTION_KEY fehlt (32 Bytes = 64 Hex-Zeichen)');
    return Buffer.from(hex, 'hex');
}

// Lookup-Hash: HMAC mit dem App-Schlüssel statt sha256(mail + salt).
// - Ohne den Schlüssel kann niemand Mailadressen durchprobieren (bei Hash + bekanntem Salt schon).
// - Das Präfix "email:" trennt den Zweck: derselbe Schlüssel liefert für andere Felder andere Hashes.
// - Normalisieren (klein, getrimmt), sonst findet der Login "Admin@Example.com" nicht wieder.
// Login und dieses Skript MÜSSEN dieselbe Funktion benutzen.
export function emailLookupHash(email: string): string {
    return createHmac('sha256', appKey()).update(`email:${email.toLowerCase().trim()}`).digest('hex');
}

// Mail verschlüsselt ablegen: zufälliger IV pro Wert, IV + Auth-Tag + Chiffrat in einem Feld (bytea).
// GCM statt CBC, damit ein manipuliertes Feld beim Entschlüsseln auffällt.
export function encryptField(value: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', appKey(), iv);
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

// scrypt ist in Node eingebaut. Format "scrypt$N$salt$hash": die Kosten stehen im Hash,
// damit man sie später erhöhen kann, ohne alte Hashes unlesbar zu machen.
export function hashPassword(password: string): string {
    const salt = randomBytes(16);
    const N = 2 ** 15;
    const hash = scryptSync(password, salt, 32, { N, maxmem: 64 * 1024 * 1024 });
    return `scrypt$${N}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
    const [scheme, n, salt, hash] = stored.split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hash, 'hex');
    const actual = scryptSync(password, Buffer.from(salt, 'hex'), expected.length, { N: Number(n), maxmem: 64 * 1024 * 1024 });
    return timingSafeEqual(actual, expected); // kein ===, das verrät über die Laufzeit, wie viel stimmt
}

// ---------- Das eigentliche Kommando ----------

export async function setAdmin(query: Query, email: string | undefined, password: string): Promise<'created' | 'updated'> {
    email = email?.trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Aufruf: ADMIN_PASSWORD=… node <skript> <mail>');
    if (password.length < 10) throw new Error('ADMIN_PASSWORD: mindestens 10 Zeichen');

    const lookup = emailLookupHash(email);
    const hash = hashPassword(password);

    // Ein Statement statt SELECT + INSERT/UPDATE: der UNIQUE-Index auf dem Lookup-Hash entscheidet,
    // zwei gleichzeitige Aufrufe können kein doppeltes Konto anlegen.
    // (xmax = 0) ist bei Postgres nur für frisch eingefügte Zeilen wahr -> sagt uns, was passiert ist.
    const [row] = await query(
        `INSERT INTO admin_users (email_enc, email_lookup, role, password_hash)
         VALUES ($1, $2, 'owner', $3)
         ON CONFLICT (email_lookup) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'owner'
         RETURNING (xmax = 0) AS inserted`,
        [encryptField(email), lookup, hash],
    );
    return row.inserted ? 'created' : 'updated';
}

export const SCHEMA = `
    CREATE TABLE IF NOT EXISTS admin_users (
        id            bigserial PRIMARY KEY,
        email_enc     bytea NOT NULL,          -- verschlüsselt, nur zum Anzeigen/Mailen
        email_lookup  text  NOT NULL UNIQUE,   -- HMAC, nur zum Finden
        role          text  NOT NULL,
        password_hash text  NOT NULL
    )`;

async function main() {
    if (process.argv[2] === '--demo') return demo();

    // Passwort aus der Umgebung holen und sofort dort löschen: Kindprozesse erben es dann nicht mehr.
    const password = process.env.ADMIN_PASSWORD ?? '';
    delete process.env.ADMIN_PASSWORD;

    // `pg` erst hier laden, damit die Demo ohne installiertes Paket läuft.
    const { default: pg } = await import('pg' as string);
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
        await client.query(SCHEMA);
        const result = await setAdmin(async (sql, params) => (await client.query(sql, params)).rows, process.argv[2], password);
        // Die Mail darf ins Log, das Passwort nie – auch nicht bei Fehlern.
        console.log(result === 'created' ? `Konto ${process.argv[2]} angelegt` : `Passwort für ${process.argv[2]} neu gesetzt`);
    } finally {
        await client.end(); // sonst hält die offene Verbindung den Prozess am Leben
    }
}

// ---------- Demo: derselbe Ablauf gegen eine Tabelle im Speicher ----------

async function demo() {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    const table = new Map<string, { email_enc: Buffer; password_hash: string; role: string }>();
    const fakeQuery: Query = async (_sql, [enc, lookup, hash]) => {
        const inserted = !table.has(lookup as string);
        table.set(lookup as string, { email_enc: enc as Buffer, password_hash: hash as string, role: 'owner' });
        return [{ inserted }];
    };

    assert.equal(await setAdmin(fakeQuery, 'Admin@Example.com', 'erstes-passwort'), 'created');
    // Zweiter Aufruf, andere Schreibweise: gleiche Zeile, neues Passwort (idempotent).
    assert.equal(await setAdmin(fakeQuery, ' admin@example.com ', 'zweites-passwort'), 'updated');
    assert.equal(table.size, 1);

    const row = table.get(emailLookupHash('admin@example.com'))!;
    assert.ok(verifyPassword('zweites-passwort', row.password_hash));
    assert.ok(!verifyPassword('erstes-passwort', row.password_hash));
    assert.ok(!row.email_enc.toString('latin1').includes('example.com'), 'Mail liegt nicht im Klartext vor');

    await assert.rejects(setAdmin(fakeQuery, 'admin@example.com', 'kurz'), /mindestens 10/);
    await assert.rejects(setAdmin(fakeQuery, 'keine-mail', 'lang-genug-123'), /Aufruf/);
    console.log('Demo ok: anlegen, neu setzen, Prüfungen');
}

main().catch((err) => { console.error('Fehler:', err.message); process.exit(1); });

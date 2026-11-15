/*
 * Verschlüsselte E-Mail-Spalte mit Hash für die Suche – Variante AES-256-CBC + gesalzener SHA-256 (NestJS-Projekt)
 *
 * Wozu:      Die E-Mail soll nie im Klartext in der DB stehen (DB-Dump, Backup, neugieriger Admin). Verschlüsselte
 *            Werte kann man aber nicht mit WHERE suchen, weil derselbe Klartext jedes Mal anders aussieht.
 *            Deshalb zwei Spalten: `email` (Blob, zum Entschlüsseln für den Mailversand) und
 *            `email_search_hash` (fester Hash der normalisierten Adresse, zum Suchen, UNIQUE).
 * Ablauf:    1. Beim Start Schlüssel und Salt prüfen (alle Fehler auf einmal melden).
 *            2. Speichern: Blob = 16 Byte zufälliger IV + AES-256-CBC-Ciphertext; Hash = SHA-256(normalisiert + Salt).
 *            3. Login / "gibt es die Adresse schon?": Eingabe hashen, über die Hash-Spalte suchen.
 *            4. Mailversand: Blob entschlüsseln.
 * Herkunft:  YourBrand: backend/src/common/crypto/crypto.helper.ts, backend/src/common/tenant/tenant-secrets.ts,
 *            backend/src/modules/core/auth/auth.service.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23). Die Datei ist frei von NestJS, sie liegt dort nur als Helfer.
 * Starten:   node feldverschluesselung-mit-such-hash.nestjs.ts
 * Geprüft:   ja, am 2026-11-15 mit `node feldverschluesselung-mit-such-hash.nestjs.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node` (mit @types/node)
 *
 * Grenzen dieser Variante (die Django-Variante daneben löst sie):
 * - CBC hat keine Integritätsprüfung: ein veränderter Blob entschlüsselt zu Müll oder wirft, je nach Zufall.
 * - Kein Schlüsselwechsel möglich: Schlüssel UND Salt dürfen sich nie ändern, sobald Daten da sind.
 *   Neuer Schlüssel = alle Blobs unlesbar; neues Salt = niemand kann sich mehr einloggen.
 * - Ein gesalzener Hash ist schwächer als ein HMAC mit eigenem Schlüssel, erfüllt hier aber denselben Zweck.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

type Secrets = { key: Buffer; salt: string };

/**
 * Beim Start aufrufen, nicht erst im Request. Ein Schlüssel mit falscher Länge wirft sonst erst beim
 * ersten Login ("Invalid key length") und bis dahin sieht alles gesund aus.
 */
export function loadSecrets(env: Record<string, string | undefined>): Secrets {
    const errors: string[] = [];
    // AES-256 braucht genau 32 Byte = 64 Hex-Zeichen. Buffer.from(…, 'hex') schneidet bei ungültigen
    // Zeichen stillschweigend ab, deshalb per Regex prüfen und nicht über die Pufferlänge.
    if (!/^[0-9a-f]{64}$/i.test(env.APP_ENCRYPTION_KEY ?? '')) {
        errors.push('APP_ENCRYPTION_KEY muss 64 Hex-Zeichen haben (32 Byte)');
    }
    if ((env.EMAIL_SALT ?? '').length < 16) errors.push('EMAIL_SALT fehlt oder ist kürzer als 16 Zeichen');
    if (errors.length) throw new Error(errors.join('; '));
    return { key: Buffer.from(env.APP_ENCRYPTION_KEY!, 'hex'), salt: env.EMAIL_SALT! };
}

const IV_BYTES = 16;

export function encryptField(value: string, { key }: Secrets): Buffer {
    // Neuer IV pro Wert: gleiche Adresse ergibt jedes Mal einen anderen Blob. Der IV ist nicht geheim
    // und steht vorne im Blob, damit man ihn beim Entschlüsseln wieder hat.
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final()]);
}

export function decryptField(blob: Buffer | null, { key }: Secrets): string | null {
    if (!blob || blob.length <= IV_BYTES) return null;
    try {
        const decipher = createDecipheriv('aes-256-cbc', key, blob.subarray(0, IV_BYTES));
        // Erst die Puffer zusammenfügen, dann nach UTF-8 wandeln. Wandelt man update() und final() einzeln
        // (so stand es im Original), zerreißt ein Umlaut an der Blockgrenze zu zwei Ersatzzeichen.
        return Buffer.concat([decipher.update(blob.subarray(IV_BYTES)), decipher.final()]).toString('utf8');
    } catch {
        return null; // falscher Schlüssel oder beschädigter Blob; Aufrufer behandelt null als "keine Adresse"
    }
}

/** Dieselbe Normalisierung an JEDER Stelle (Registrierung, Login, E-Mail ändern), sonst findet der Login nichts. */
export function emailSearchHash(email: string, { salt }: Secrets): string {
    return createHash('sha256').update(email.toLowerCase().trim() + salt).digest('hex');
}

// ---- Demo: so benutzen Registrierung, Login und Mailversand die zwei Spalten ----------------------------
type UserRow = { id: number; email: Buffer; email_search_hash: string }; // email: bytea, hash: char(64) UNIQUE

const secrets = loadSecrets({
    APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), // echt: einmal erzeugen, dann nie mehr ändern
    EMAIL_SALT: 'demo-salt-0123456789',
});
const users: UserRow[] = [];

function register(email: string): UserRow {
    const hash = emailSearchHash(email, secrets);
    // SQL: SELECT 1 FROM users WHERE email_search_hash = $1 (zusätzlich UNIQUE-Index gegen Wettläufe)
    if (users.some((u) => u.email_search_hash === hash)) throw new Error('E-Mail bereits registriert');
    const row = { id: users.length + 1, email: encryptField(email.trim(), secrets), email_search_hash: hash };
    users.push(row);
    return row;
}

const findByEmail = (email: string) => users.find((u) => u.email_search_hash === emailSearchHash(email, secrets));

const row = register('Jörg.Müller@example.com');
assert.ok(!row.email.includes('example.com'), 'Klartext darf nicht im Blob stehen');
assert.equal(findByEmail('  jörg.müller@EXAMPLE.com ')?.id, row.id, 'Suche ist unabhängig von Groß/Klein und Leerzeichen');
assert.equal(findByEmail('other@example.com'), undefined);
assert.throws(() => register('JÖRG.MÜLLER@example.com'), /bereits registriert/);
assert.equal(decryptField(row.email, secrets), 'Jörg.Müller@example.com');

// Gleicher Klartext, anderer Blob (zufälliger IV) – deshalb kann man über die Blob-Spalte nicht suchen.
assert.notDeepEqual(encryptField('a@example.com', secrets), encryptField('a@example.com', secrets));

// Umlaute über die 16-Byte-Blockgrenze hinweg bleiben heil.
const long = 'ä'.repeat(40) + '@example.com';
assert.equal(decryptField(encryptField(long, secrets), secrets), long);

// Falscher Schlüssel: null statt Ausnahme (bei CBC meist am Padding erkannt, aber nicht garantiert).
const other = { ...secrets, key: randomBytes(32) };
assert.notEqual(decryptField(row.email, other), 'Jörg.Müller@example.com');

// Alle Konfigurationsfehler kommen in einer Meldung.
assert.throws(() => loadSecrets({ APP_ENCRYPTION_KEY: 'abc' }), /64 Hex-Zeichen.*EMAIL_SALT/);

console.log('ok: verschlüsselt gespeichert, über Hash gefunden, entschlüsselt');

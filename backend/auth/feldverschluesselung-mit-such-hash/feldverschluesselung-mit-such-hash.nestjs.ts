/*
 * Verschlüsselte E-Mail-Spalte mit Hash für die Suche – Variante AES-256-GCM + HMAC-SHA256 (NestJS-Projekt)
 *
 * Wozu:      Die E-Mail soll nie im Klartext in der DB stehen (DB-Dump, Backup, neugieriger Admin). Verschlüsselte
 *            Werte kann man aber nicht mit WHERE suchen, weil derselbe Klartext jedes Mal anders aussieht.
 *            Deshalb zwei Spalten: `email` (Blob, zum Entschlüsseln für den Mailversand) und
 *            `email_search_hash` (HMAC der normalisierten Adresse, zum Suchen, UNIQUE).
 * Ablauf:    1. Beim Start beide Schlüssel prüfen (alle Fehler auf einmal melden).
 *            2. Speichern: Blob = 1 Byte Version · 12 Byte zufälliger IV · AES-256-GCM-Ciphertext · 16 Byte Tag;
 *               Hash = HMAC-SHA256(normalisiert) mit eigenem Schlüssel.
 *            3. Login / "gibt es die Adresse schon?": Eingabe hashen, über die Hash-Spalte suchen.
 *            4. Mailversand: Blob entschlüsseln. Falscher Schlüssel oder veränderter Blob → Ausnahme.
 * Herkunft:  YourBrand: backend/src/common/crypto/crypto.helper.ts, backend/src/common/tenant/tenant-secrets.ts,
 *            backend/src/modules/core/auth/auth.service.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23). Die Datei ist frei von NestJS, sie liegt dort nur als Helfer.
 * Starten:   node feldverschluesselung-mit-such-hash.nestjs.ts
 * Geprüft:   ja, am 2026-11-22 mit `node feldverschluesselung-mit-such-hash.nestjs.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node` (mit @types/node)
 *
 * Grenzen dieser Variante (die Django-Variante daneben löst sie):
 * - Kein Schlüsselwechsel eingebaut: das Versions-Byte macht ihn möglich (neue Version = neuer Schlüssel,
 *   alte Blobs nach und nach umschlüsseln), die Verwaltung mehrerer Schlüssel fehlt hier aber.
 *   Der HMAC-Schlüssel darf sich nie ändern, sonst findet der Login niemanden mehr.
 * - Kein gebundener Kontext (AAD): ein Blob lässt sich in eine andere Zeile kopieren und entschlüsselt dort.
 * - Altbestand aus der früheren CBC-Variante (ohne Versions-Byte) muss einmal migriert werden.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

type Secrets = { key: Buffer; hashKey: Buffer };

/**
 * Beim Start aufrufen, nicht erst im Request. Ein Schlüssel mit falscher Länge wirft sonst erst beim
 * ersten Login ("Invalid key length") und bis dahin sieht alles gesund aus.
 */
export function loadSecrets(env: Record<string, string | undefined>): Secrets {
    const errors: string[] = [];
    // 32 Byte = 64 Hex-Zeichen. Buffer.from(…, 'hex') schneidet bei ungültigen Zeichen stillschweigend ab,
    // deshalb per Regex prüfen und nicht über die Pufferlänge.
    const hex64 = /^[0-9a-f]{64}$/i;
    if (!hex64.test(env.APP_ENCRYPTION_KEY ?? '')) errors.push('APP_ENCRYPTION_KEY muss 64 Hex-Zeichen haben (32 Byte)');
    // Eigener Schlüssel für den Such-Hash: wer ihn nicht hat, kann keine Adressliste durchprobieren.
    if (!hex64.test(env.EMAIL_HASH_KEY ?? '')) errors.push('EMAIL_HASH_KEY muss 64 Hex-Zeichen haben (32 Byte)');
    if (env.APP_ENCRYPTION_KEY && env.APP_ENCRYPTION_KEY === env.EMAIL_HASH_KEY) errors.push('Schlüssel müssen verschieden sein');
    if (errors.length) throw new Error(errors.join('; '));
    return { key: Buffer.from(env.APP_ENCRYPTION_KEY!, 'hex'), hashKey: Buffer.from(env.EMAIL_HASH_KEY!, 'hex') };
}

const VERSION = 1, IV_BYTES = 12, TAG_BYTES = 16;

export function encryptField(value: string, { key }: Secrets): Buffer {
    // Neuer IV pro Wert: gleiche Adresse ergibt jedes Mal einen anderen Blob. Bei GCM darf sich ein IV mit
    // demselben Schlüssel NIE wiederholen, darum zufällig und nie selbst gezählt. Der IV ist nicht geheim.
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.of(VERSION), iv, data, cipher.getAuthTag()]);
}

/** null nur für "keine Adresse gespeichert". Falscher Schlüssel, veränderter oder abgeschnittener Blob werfen:
 *  das ist ein Betriebsfehler oder Manipulation und darf nicht still als "leer" durchgehen. */
export function decryptField(blob: Buffer | null, { key }: Secrets): string | null {
    if (!blob) return null;
    if (blob[0] !== VERSION) throw new Error(`Unbekannte Blob-Version ${blob[0]}`);
    if (blob.length < 1 + IV_BYTES + TAG_BYTES) throw new Error('Blob zu kurz');
    const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 1 + IV_BYTES));
    decipher.setAuthTag(blob.subarray(blob.length - TAG_BYTES));
    // final() prüft den Tag und wirft bei jeder Abweichung ("Unsupported state or unable to authenticate data").
    return Buffer.concat([decipher.update(blob.subarray(1 + IV_BYTES, blob.length - TAG_BYTES)), decipher.final()]).toString('utf8');
}

/** Dieselbe Normalisierung an JEDER Stelle (Registrierung, Login, E-Mail ändern), sonst findet der Login nichts. */
export function emailSearchHash(email: string, { hashKey }: Secrets): string {
    return createHmac('sha256', hashKey).update(email.toLowerCase().trim()).digest('hex');
}

// ---- Demo: so benutzen Registrierung, Login und Mailversand die zwei Spalten ----------------------------
type UserRow = { id: number; email: Buffer; email_search_hash: string }; // email: bytea, hash: char(64) UNIQUE

const secrets = loadSecrets({
    APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), // echt: einmal erzeugen, dann nie mehr ändern
    EMAIL_HASH_KEY: randomBytes(32).toString('hex'),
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

// Umlaute bleiben heil (Puffer erst zusammenfügen, dann nach UTF-8 wandeln).
const long = 'ä'.repeat(40) + '@example.com';
assert.equal(decryptField(encryptField(long, secrets), secrets), long);

// Falscher Schlüssel oder ein einziges gekipptes Bit: GCM erkennt es immer und wirft.
const other = { ...secrets, key: randomBytes(32) };
assert.throws(() => decryptField(row.email, other), /authenticate/);
const tampered = Buffer.from(row.email);
tampered[20] ^= 1;
assert.throws(() => decryptField(tampered, secrets), /authenticate/);
assert.throws(() => decryptField(Buffer.of(9, 1, 2, 3), secrets), /Version/);
assert.equal(decryptField(null, secrets), null);

// Alle Konfigurationsfehler kommen in einer Meldung.
assert.throws(() => loadSecrets({ APP_ENCRYPTION_KEY: 'abc' }), /APP_ENCRYPTION_KEY.*EMAIL_HASH_KEY/);

console.log('ok: verschlüsselt gespeichert, über Hash gefunden, entschlüsselt');

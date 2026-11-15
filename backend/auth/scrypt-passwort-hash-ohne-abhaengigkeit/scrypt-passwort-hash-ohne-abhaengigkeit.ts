/*
 * Passwort-Hash mit scrypt aus der Node-Standardbibliothek
 *
 * Wozu:      Passwörter sicher speichern, ohne bcrypt/argon2 als natives Paket bauen zu müssen (Docker-Image,
 *            Alpine, ARM). scrypt steckt in node:crypto und läuft im libuv-Threadpool, blockiert also nicht.
 * Ablauf:    1. hashPassword: 16 Byte Salt würfeln, scrypt rechnen, alles in EINEN String schreiben:
 *               `scrypt$<N>$<salt b64>$<hash b64>`.
 *            2. verifyPassword: String zerlegen, mit den GESPEICHERTEN Parametern neu rechnen, zeitkonstant
 *               vergleichen. Kaputtes Format → false, keine Ausnahme.
 *            3. Login: dieselbe Antwort für "User fehlt" und "Passwort falsch", und in beiden Fällen wird gerechnet.
 * Herkunft:  shop00: backend/src/common/auth/password.ts, password.spec.ts, backend/src/modules/auth/auth.controller.ts
 * Braucht:   nichts (node:crypto, geprüft mit Node 22.23).
 * Starten:   node scrypt-passwort-hash-ohne-abhaengigkeit.ts
 * Geprüft:   ja, am 2026-11-15 mit `node scrypt-passwort-hash-ohne-abhaengigkeit.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

// promisify() erwischt bei überladenen Funktionen nur die letzte Signatur und verliert hier den
// options-Parameter. Deshalb der Cast auf die Signatur, die wir wirklich aufrufen.
const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, options: ScryptOptions) => Promise<Buffer>;

// N = Kostenfaktor (Zweierpotenz). Speicherbedarf ≈ 128 · N · r Byte, bei N=2^15, r=8 also 32 MB pro Hash.
const N = 2 ** 15;
const KEY_LENGTH = 32;
// maxmem: Nodes Grenze liegt standardmäßig bei 32 MB, und N=2^15 landet knapp darüber →
// "Invalid scrypt params: memory limit exceeded". Deshalb ausdrücklich höher setzen.
const params = (n: number): ScryptOptions => ({ N: n, r: 8, p: 1, maxmem: 256 * n * 8 });

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16); // pro Passwort neu: gleiche Passwörter ergeben verschiedene Hashes
    const hash = await scrypt(password, salt, KEY_LENGTH, params(N));
    // N steht im String: erhöht man N später, bleiben alte Hashes prüfbar. r und p ändern sich
    // praktisch nie; wer sie ändern will, nimmt sie genauso ins Format auf.
    return `scrypt$${N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
    if (!stored) return false;
    const [algo, nRaw, salt, hash] = stored.split('$'); // base64 enthält kein '$', das Trennen ist eindeutig
    const n = Number(nRaw);
    // Alles prüfen, bevor gerechnet wird: ein Wert aus der DB darf den Login nicht mit einer Ausnahme
    // (500) beenden. Die Obergrenze für N verhindert, dass ein manipulierter Eintrag den Server
    // gigabyteweise Speicher belegen lässt. (Das Original prüfte N nicht und warf bei Unsinn.)
    if (algo !== 'scrypt' || !salt || !hash) return false;
    if (!Number.isInteger(n) || n < 2 ** 10 || n > 2 ** 20 || (n & (n - 1)) !== 0) return false;
    const expected = Buffer.from(hash, 'base64');
    if (expected.length === 0) return false;
    const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, params(n));
    return timingSafeEqual(actual, expected); // gleiche Länge ist durch keylen = expected.length garantiert
}

/** Nach erfolgreichem Login aufrufen: true → mit hashPassword neu hashen und speichern. */
export function needsRehash(stored: string): boolean {
    return Number(stored.split('$')[1]) !== N;
}

// ---- Login ----------------------------------------------------------------------------------------------
type User = { email: string; passwordHash: string | null };

// Ein fertiger Hash für den Fall "User fehlt". Ohne ihn antwortet der Server bei unbekannter Adresse
// in 1 ms und bei bekannter in 80 ms, und man kann Adressen durchprobieren.
const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

export async function login(users: User[], email: string, password: string): Promise<User> {
    const user = users.find((u) => u.email === email.trim().toLowerCase());
    const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    // Eine Meldung für beide Fälle. Dazu gehört in echt eine strenge Drossel auf die Route
    // (im Projekt: 10 Versuche pro 15 Minuten und IP).
    if (!user || !ok) throw new Error('E-Mail oder Passwort stimmt nicht');
    return user;
}

// ---- Demo -----------------------------------------------------------------------------------------------
const stored = await hashPassword('correct horse battery staple');
assert.match(stored, /^scrypt\$32768\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
assert.equal(await verifyPassword('correct horse battery staple', stored), true);
assert.equal(await verifyPassword('correct horse battery stapl', stored), false);
assert.notEqual(stored, await hashPassword('correct horse battery staple'), 'neues Salt, neuer Hash');

// Alter Hash mit kleinerem N bleibt prüfbar und wird als "neu hashen" erkannt.
const oldSalt = randomBytes(16);
const oldHash = await scrypt('pw', oldSalt, KEY_LENGTH, params(2 ** 14));
const old = `scrypt$${2 ** 14}$${oldSalt.toString('base64')}$${oldHash.toString('base64')}`;
assert.equal(await verifyPassword('pw', old), true);
assert.equal(needsRehash(old), true);
assert.equal(needsRehash(stored), false);

// Unbrauchbare Werte aus der DB: false, keine Ausnahme.
for (const broken of [null, '', 'plaintext', 'bcrypt$10$abc$def', 'scrypt$abc$c2FsdA==$aGFzaA==', 'scrypt$3$c2FsdA==$aGFzaA==', 'scrypt$32768$$', `scrypt$${2 ** 30}$c2FsdA==$aGFzaA==`]) {
    assert.equal(await verifyPassword('pw', broken), false, String(broken));
}

// Login: gleiche Meldung, und auch der unbekannte User kostet eine Hash-Berechnung.
const users: User[] = [{ email: 'anna@example.com', passwordHash: stored }];
assert.equal((await login(users, ' Anna@Example.com', 'correct horse battery staple')).email, 'anna@example.com');
const messages = new Set<string>();
const durations: number[] = [];
for (const [email, password] of [['anna@example.com', 'wrong'], ['nobody@example.com', 'wrong']]) {
    const t0 = performance.now();
    await login(users, email, password).catch((e: Error) => messages.add(e.message));
    durations.push(performance.now() - t0);
}
assert.equal(messages.size, 1);
assert.ok(durations[1] > durations[0] / 4, `unbekannter User antwortet zu schnell: ${durations.map(Math.round)}`);

console.log(`ok: scrypt N=${N}, falsches Passwort ${Math.round(durations[0])} ms, unbekannter User ${Math.round(durations[1])} ms`);

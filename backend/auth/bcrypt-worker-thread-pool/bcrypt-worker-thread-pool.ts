/*
 * bcrypt in eigenem Worker-Thread-Pool (piscina) mit Rehash beim Login
 *
 * Wozu:      bcrypt.hash()/compare() laufen im libuv-Threadpool (Standard: 4 Threads), den sich Node mit DNS,
 *            fs, zlib und z. B. sharp teilt. Ein Login-Sturm belegt alle vier und der Rest der Anwendung wartet.
 *            Ein eigener Worker-Thread-Pool nur für bcrypt trennt das. Die Kostenstufe steht an EINER Stelle;
 *            alte Hashes mit anderer Stufe werden beim nächsten erfolgreichen Login neu gehasht.
 * Ablauf:    1. Pool beim ersten Aufruf anlegen (lazy), `maxThreads` ausdrücklich begrenzen.
 *            2. hashPassword/comparePassword schicken einen Task an den Pool und geben ein Promise zurück.
 *            3. Im Worker laufen die *Sync-Varianten: der Worker-Thread blockiert, der Event-Loop nicht.
 *            4. Login: compare → wenn ok und needsRehash(hash) → neu hashen und speichern.
 *            5. Passwörter über 72 Byte (UTF-8) werden abgelehnt: bcrypt liest nur die ersten 72 Byte, alles
 *               dahinter wäre egal ("<72 Byte>A" und "<72 Byte>B" wären dasselbe Passwort).
 * Herkunft:  YourBrand: backend/src/common/bcrypt/bcrypt-pool.helper.ts, bcrypt.worker.ts,
 *            backend/src/modules/core/auth/auth.service.ts; Begründung in backend/docs/architecture.md
 *            (dort gemessen: Login-Grenze von ~20–30 auf ~70–90 Requests/s).
 * Braucht:   piscina 5, bcrypt 6 (geprüft mit Node 22.23).
 * Starten:   npm i piscina bcrypt && node bcrypt-worker-thread-pool.ts
 * Geprüft:   ja, am 2026-11-15 mit `node bcrypt-worker-thread-pool.ts` (piscina 5, bcrypt 6) und
 *            `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --types node`.
 *            Die 72-Byte-Prüfung (2026-11-22) lief am 2026-11-25 mit piscina 5 und bcrypt 6 (Node 22): grün,
 *            auch mit BCRYPT_MAX_THREADS=2.
 *
 * Hinweis zur Dateiform: Im Projekt sind es zwei Dateien (Pool-Helfer und Worker). Hier ist die Datei ihr
 * eigener Worker: piscina lädt sie im Worker-Thread noch einmal und ruft die exportierten Funktionen
 * `hash`/`compare` auf; der Demo-Teil unten läuft nur im Haupt-Thread.
 */
import { availableParallelism } from 'node:os';
import { isMainThread } from 'node:worker_threads';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { Piscina } from 'piscina';

// ---- Worker-Teil ---------------------------------------------------------------------------------------
// Bewusst die *Sync-Varianten: piscina gibt jedem Thread einen Task auf einmal. Die async-Varianten würden
// die Arbeit wieder in einen libuv-Pool schieben (den des Workers) und nichts gewinnen.
export function hash({ password, rounds }: { password: string; rounds: number }): string {
    return bcrypt.hashSync(password, rounds);
}

export function compare({ password, encrypted }: { password: string; encrypted: string }): boolean {
    return bcrypt.compareSync(password, encrypted);
}

// ---- Pool-Teil -----------------------------------------------------------------------------------------
// Eine Stelle für die Kostenstufe. Jede Stufe mehr verdoppelt die CPU-Zeit pro Login; 10 ist das
// OWASP-Minimum für bcrypt. Wer sie ändert, muss nichts migrieren: needsRehash() erledigt das beim Login.
export const BCRYPT_ROUNDS = 10;

let pool: Piscina | undefined;

function getPool(): Piscina {
    if (!pool) {
        // Fallstrick Container: availableParallelism() meldet die Kerne des HOSTS, nicht das CPU-Kontingent
        // des Containers. Ohne Grenze startet piscina bis 1,5 × so viele Threads, in jeder Instanz.
        // Deshalb per env auf das Kontingent der Instanz setzen.
        const maxThreads = parseInt(process.env.BCRYPT_MAX_THREADS ?? '', 10) || availableParallelism();
        pool = new Piscina({
            minThreads: 1,
            maxThreads,
            // Fallstrick Pfad: piscina lädt die Worker-Datei als echte Datei, nicht über den Loader der App.
            // - Node ≥ 22.18 führt .ts direkt aus (wie hier).
            // - Unter ts-node: filename auf die .ts-Datei und execArgv: ['-r', 'ts-node/register'].
            // - Kompiliert: die .js-Datei in dist. Im Projekt: __filename.endsWith('.ts') ? '…worker.ts' : '…worker.js'.
            filename: import.meta.filename,
        });
    }
    return pool;
}

// Bytes, nicht Zeichen: ein Emoji sind 4 Byte, ein Umlaut 2. Die Registrierung sollte dieselbe Grenze
// vorher als Validierungsfehler melden (z. B. "höchstens 72 Byte" bzw. sicherheitshalber 64 Zeichen).
export const MAX_PASSWORD_BYTES = 72;
export const passwordTooLong = (password: string) => Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES;

export function hashPassword(password: string, rounds = BCRYPT_ROUNDS): Promise<string> {
    if (passwordTooLong(password)) return Promise.reject(new RangeError('Passwort länger als 72 Byte'));
    return getPool().run({ password, rounds }, { name: 'hash' }); // name = exportierte Funktion im Worker
}

export function comparePassword(password: string, encrypted: string): Promise<boolean> {
    // Zu lang kann nie das richtige sein (hashPassword nimmt es nicht an); spart außerdem den Worker.
    if (passwordTooLong(password)) return Promise.resolve(false);
    return getPool().run({ password, encrypted }, { name: 'compare' });
}

/** Die Stufe steht im Hash selbst: `$2b$10$…`. Stimmt sie nicht mit der aktuellen überein → neu hashen. */
export function needsRehash(encrypted: string): boolean {
    const rounds = Number(/^\$2[aby]\$(\d{2})\$/.exec(encrypted)?.[1]);
    return rounds !== BCRYPT_ROUNDS; // NaN (kein bcrypt-Hash) zählt auch als "neu hashen"
}

// ---- Login mit Rehash ----------------------------------------------------------------------------------
type User = { passwordHash: string };

/** Nur hier kennt man das Klartext-Passwort, also ist der Login die einzige Stelle zum Umhashen. */
export async function login(user: User, password: string): Promise<boolean> {
    if (!(await comparePassword(password, user.passwordHash))) return false;
    if (needsRehash(user.passwordHash)) {
        user.passwordHash = await hashPassword(password); // im Projekt: mit demselben save() wie last_login
    }
    return true;
}

// ---- Demo ----------------------------------------------------------------------------------------------
if (isMainThread) {
    const fresh = await hashPassword('correct horse');
    assert.ok(fresh.startsWith('$2b$10$'));
    assert.equal(await comparePassword('correct horse', fresh), true);
    assert.equal(await comparePassword('wrong', fresh), false);
    assert.equal(needsRehash(fresh), false);

    // 72-Byte-Grenze: längere Passwörter werden abgelehnt statt still abgeschnitten.
    await assert.rejects(hashPassword('ä'.repeat(37)), RangeError); // 74 Byte
    assert.equal(await comparePassword('x'.repeat(72) + 'y', await hashPassword('x'.repeat(72))), false);

    // Alter Hash mit Stufe 12: Login klappt und hebt ihn auf die aktuelle Stufe.
    const user: User = { passwordHash: await hashPassword('correct horse', 12) };
    assert.equal(needsRehash(user.passwordHash), true);
    assert.equal(await login(user, 'wrong'), false);
    assert.ok(user.passwordHash.startsWith('$2b$12$'), 'falsches Passwort darf nichts umhashen');
    assert.equal(await login(user, 'correct horse'), true);
    assert.ok(user.passwordHash.startsWith('$2b$10$'));
    assert.equal(await login(user, 'correct horse'), true);

    // Der Event-Loop bleibt frei: während 8 Hashes laufen, tickt ein Timer weiter.
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const started = Date.now();
    await Promise.all(Array.from({ length: 8 }, (_, i) => hashPassword(`pw-${i}`)));
    clearInterval(timer);
    const ms = Date.now() - started;
    assert.ok(ticks >= ms / 5 / 3, `Event-Loop war blockiert (${ticks} Ticks in ${ms} ms)`);

    await getPool().destroy(); // sonst halten die Worker den Prozess offen
    console.log(`ok: 8 Hashes in ${ms} ms, Timer tickte ${ticks}-mal weiter`);
}

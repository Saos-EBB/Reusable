/*
 * Registrierung ohne Konto-Enumeration: gleiche Antwort, gleiche Dauer, Hinweis-Mail an bestehende Adressen
 * Wozu:      "Diese E-Mail ist schon registriert" (409) verrät jedem, ob eine Adresse ein Konto hat. Bei einem
 *            Dating-, Gesundheits- oder Firmenportal ist das schon die schützenswerte Information. Login und
 *            Passwort-Reset dicht zu machen hilft nichts, wenn die Registrierung plaudert.
 * Ablauf:    1. Passwort-Hash ZUERST rechnen, vor der Existenzprüfung. Sonst antwortet die bestehende Adresse
 *               um die Hash-Dauer (50–300 ms) schneller.
 *            2. Adresse existiert: dem Inhaber eine Hinweis-Mail schicken ("du hast schon ein Konto, Passwort
 *               vergessen?") und dieselbe Antwort geben wie bei Neuanlage.
 *            3. Neu: Konto anlegen, Bestätigungsmail schicken, dieselbe Antwort.
 *            4. Mailfehler in BEIDEN Zweigen schlucken und loggen: ein 500 nur im einen Zweig wäre wieder ein Orakel.
 *            5. Doppelte Anlage im Rennen (Unique-Verletzung) wie "existiert" behandeln.
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/core/auth/auth.service.ts (register),
 *            skeletons/s4-community/backend/src/common/mail/mail.service.ts (sendAccountExistsEmail)
 * Braucht:   Node 22 (node:crypto scrypt statt bcrypt, damit die Demo ohne Pakete läuft).
 * Starten:   node registrierung-ohne-konto-enumeration.ts
 * Geprüft:   ja, am 2026-12-02 mit `node registrierung-ohne-konto-enumeration.ts` (Node 22.23) und
 *            tsc --noEmit --strict. Die Zeitmessung in der Demo ist grob (Median aus 15 Läufen je Zweig).
 *
 * Grenzen:
 * - Die Mail-Dauer selbst unterscheidet sich (anderer Text, gleicher Anbieter: meist egal). Wer es dicht will,
 *   reiht beide Mails in eine Outbox ein, statt sie im Request zu senden (siehe mail-outbox-skip-locked).
 * - Das Frontend muss mitspielen: nach der Registrierung "Prüfe dein Postfach" zeigen, nie "Konto angelegt".
 * - Rate-Limit pro IP und pro Adresse trotzdem nötig, sonst wird die Hinweis-Mail zur Mail-Bombe.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const REGISTER_RESPONSE = { message: 'Wenn die Adresse gültig ist, haben wir dir eine E-Mail geschickt.' } as const;

async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    return `${salt.toString('base64')}.${(await scryptAsync(password, salt, 32)).toString('base64')}`;
}

type User = { id: string; email: string; passwordHash: string; verified: boolean };
class UniqueViolation extends Error {}

/** Steht für die DB (Unique-Index auf email bzw. einen Such-Hash der Adresse). */
class Users {
    private byEmail = new Map<string, User>();
    async findByEmail(email: string) { return this.byEmail.get(email) ?? null; }
    async insert(u: User) {
        if (this.byEmail.has(u.email)) throw new UniqueViolation('23505'); // im Projekt: PG-Code 23505
        this.byEmail.set(u.email, u);
    }
}

type Mailer = { sendVerification(to: string, userId: string): Promise<void>; sendAccountExists(to: string): Promise<void> };

export async function register(users: Users, mail: Mailer, emailRaw: string, password: string, log = console.warn) {
    const email = emailRaw.trim().toLowerCase();
    // 1) Hash immer, auch wenn die Adresse schon existiert und wir ihn wegwerfen.
    const passwordHash = await hashPassword(password);

    const accountExists = async () => {
        // 2) + 4) Hinweis an den echten Inhaber; Fehler schlucken, Antwort bleibt gleich.
        await mail.sendAccountExists(email).catch((e: Error) => log(`Hinweismail fehlgeschlagen: ${e.message}`));
        return REGISTER_RESPONSE;
    };

    if (await users.findByEmail(email)) return accountExists();
    const user: User = { id: randomUUID(), email, passwordHash, verified: false };
    try {
        await users.insert(user);
    } catch (e) {
        if (e instanceof UniqueViolation) return accountExists(); // 5) parallel angelegt
        throw e;
    }
    // 3) + 4)
    await mail.sendVerification(email, user.id).catch((e: Error) => log(`Bestätigungsmail fehlgeschlagen: ${e.message}`));
    return REGISTER_RESPONSE;
}

// ---- Demo -----------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const users = new Users();
    const sent: string[] = [];
    let failMail = false;
    const mail: Mailer = {
        async sendVerification(to) { if (failMail) throw new Error('Anbieter down'); sent.push(`verify:${to}`); },
        async sendAccountExists(to) { if (failMail) throw new Error('Anbieter down'); sent.push(`exists:${to}`); },
    };
    const quiet = () => {};

    // Neu und bestehend: identische Antwort, unterschiedliche Mail an den Inhaber.
    const a = await register(users, mail, 'Person@Example.org', 'pw-1', quiet);
    const b = await register(users, mail, 'person@example.org ', 'pw-2', quiet);
    assert.deepEqual(a, b);
    assert.deepEqual(sent, ['verify:person@example.org', 'exists:person@example.org']);

    // Mailfehler: in beiden Zweigen dieselbe Antwort, kein Wurf.
    failMail = true;
    assert.deepEqual(await register(users, mail, 'new@example.org', 'x', quiet), REGISTER_RESPONSE);
    assert.deepEqual(await register(users, mail, 'new@example.org', 'x', quiet), REGISTER_RESPONSE);
    failMail = false;

    // Rennen: zwei gleichzeitige Registrierungen derselben Adresse, beide bekommen dieselbe Antwort.
    const [r1, r2] = await Promise.all([register(users, mail, 'race@example.org', 'x', quiet), register(users, mail, 'race@example.org', 'y', quiet)]);
    assert.deepEqual(r1, r2);
    assert.deepEqual(sent.filter((s) => s.endsWith('race@example.org')).sort(), ['exists:race@example.org', 'verify:race@example.org']);

    // Dauer: Median beider Zweige liegt nah beieinander, weil der Hash in beiden Zweigen läuft.
    const median = async (fn: () => Promise<unknown>) => {
        const t: number[] = [];
        for (let i = 0; i < 15; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
        return t.sort((x, y) => x - y)[7]!;
    };
    let n = 0;
    const fresh = await median(() => register(users, mail, `t${n++}@example.org`, 'pw', quiet));
    const known = await median(() => register(users, mail, 'person@example.org', 'pw', quiet));
    assert.ok(Math.abs(fresh - known) < Math.max(fresh, known) * 0.5, `neu ${fresh.toFixed(1)} ms, bekannt ${known.toFixed(1)} ms`);
    console.log(`ok: gleiche Antwort, Hinweis-Mail, Mailfehler geschluckt (neu ${fresh.toFixed(1)} ms, bekannt ${known.toFixed(1)} ms)`);
}

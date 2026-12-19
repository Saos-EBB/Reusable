/*
 * Passwort gegen bekannte Datenlecks prüfen (Pwned Passwords, k-Anonymität)
 *
 * Wozu:      Bei Registrierung und Passwortwechsel Passwörter ablehnen, die schon in Leaks aufgetaucht sind
 *            ("passwort123", "Sommer2024!"). Länge und Zeichenregeln allein fangen die nicht.
 * Ablauf:    1. SHA-1 des Passworts bilden, groß geschrieben.
 *            2. Nur die ersten 5 Zeichen an https://api.pwnedpasswords.com/range/<präfix> schicken.
 *               Das Passwort und der volle Hash verlassen den Server nie.
 *            3. Die Antwort sind Zeilen "SUFFIX:ANZAHL" (rund 800–1000). Mit Add-Padding: true kommen
 *               Füllzeilen mit Anzahl 0 dazu, damit die Antwortgröße nichts verrät; die zählen nicht.
 *            4. Eigenen Suffix suchen: Anzahl > 0 → Passwort ablehnen.
 *            5. Dienst nicht erreichbar (Timeout, Fehler) → null. Der Aufrufer lässt dann durch und
 *               loggt (fail-open): ein ausgefallener Fremddienst darf keine Registrierung blockieren.
 * Herkunft:  eigene Umsetzung nach der API-Doku https://haveibeenpwned.com/API/v3 (Abschnitt Pwned Passwords).
 *            Kein fremder Code. API ohne Schlüssel und ohne Rate-Limit laut Doku (Stand 2026-12-02).
 *            Vor Einsatz die Nutzungsbedingungen der API lesen und beachten (Attribution, Nutzungsregeln).
 * Datenschutz: Es geht nur ein 5-Zeichen-Hash-Präfix an Dritte (Cloudflare/HIBP), keine personenbezogenen
 *            Daten. Trotzdem in der Datenschutzerklärung den Dienst nennen.
 * Braucht:   nichts (node:crypto, globales fetch; Node 18+).
 * Starten:   node passwort-gegen-leaks-pruefen-hibp.ts   (Demo gegen lokalen Fake-Server, kein Netz nötig)
 *            SNIPPET_LIVE=1 node passwort-gegen-leaks-pruefen-hibp.ts   (fragt zusätzlich die echte API)
 * Geprüft:   ja, am 2026-12-02 mit `node passwort-gegen-leaks-pruefen-hibp.ts` (Fake-Server) und
 *            `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck --types node`.
 *            Gegen die echte API nicht gelaufen (Sandbox ohne Netz).
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';

const DEFAULT_BASE_URL = 'https://api.pwnedpasswords.com';

type Options = {
    baseUrl?: string; // für Tests: lokaler Fake-Server
    timeoutMs?: number; // die Registrierung soll nicht am Fremddienst hängen
    userAgent?: string; // laut Doku empfohlen, nicht Pflicht
};

/** Wie oft das Passwort in Leaks vorkommt. 0 = nicht gefunden, null = Dienst nicht erreichbar. */
export async function pwnedCount(password: string, opts: Options = {}): Promise<number | null> {
    const { baseUrl = DEFAULT_BASE_URL, timeoutMs = 2000, userAgent = 'mylib-password-check' } = opts;
    const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
    const prefix = sha1.slice(0, 5);
    const suffix = sha1.slice(5);

    let body: string;
    try {
        const res = await fetch(`${baseUrl}/range/${prefix}`, {
            headers: { 'Add-Padding': 'true', 'User-Agent': userAgent },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        body = await res.text();
    } catch {
        return null; // Timeout, DNS, Verbindung: Aufrufer entscheidet (fail-open)
    }

    for (const line of body.split('\n')) {
        const [lineSuffix, countRaw] = line.trim().split(':');
        if (lineSuffix?.toUpperCase() !== suffix) continue;
        const count = Number(countRaw);
        return Number.isSafeInteger(count) && count > 0 ? count : 0; // Füllzeilen haben 0
    }
    return 0;
}

/** Für die Registrierung: Fehlermeldung oder null. Bei Ausfall des Dienstes durchlassen und loggen. */
export async function checkNewPassword(password: string, opts?: Options): Promise<string | null> {
    const count = await pwnedCount(password, opts);
    if (count === null) {
        console.warn('[pwned] Dienst nicht erreichbar, Passwort nicht geprüft');
        return null;
    }
    if (count > 0) return 'Dieses Passwort ist aus Datenlecks bekannt. Bitte ein anderes wählen.';
    return null;
}

// ---------- Demo: lokale Fake-Server statt echter API ----------

type Handler = Parameters<typeof createServer>[1];

async function fakeApi(handler: Handler) {
    const server = createServer(handler);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const close = () => { server.closeAllConnections(); server.close(); };
    return { baseUrl, close };
}

async function demo() {
    const leaked = 'passwort123';
    const hash = createHash('sha1').update(leaked).digest('hex').toUpperCase();
    const seenPrefixes: string[] = [];

    const api = await fakeApi((req, res) => {
        const prefix = req.url!.split('/').pop()!;
        seenPrefixes.push(prefix);
        const lines = ['0000000000000000000000000000000000A:0']; // Füllzeile wie bei Add-Padding
        if (prefix === hash.slice(0, 5)) lines.push(`${hash.slice(5).toLowerCase()}:12345`); // Groß/klein egal
        res.writeHead(200, { 'Content-Type': 'text/plain' }).end(lines.join('\r\n'));
    });
    const down = await fakeApi((_req, res) => { res.writeHead(503).end(); });
    const hangs = await fakeApi(() => { /* antwortet nie */ });

    try {
        assert.equal(await pwnedCount(leaked, { baseUrl: api.baseUrl }), 12345);
        assert.equal(await pwnedCount('ein-langes-eigenes-passwort-xyz', { baseUrl: api.baseUrl }), 0);
        // Nur 5 Hex-Zeichen gingen raus, nie das Passwort oder der volle Hash
        assert.ok(seenPrefixes.every((p) => /^[0-9A-F]{5}$/.test(p)));

        // Ausfall und Timeout → null, die Registrierung läuft weiter
        assert.equal(await pwnedCount(leaked, { baseUrl: down.baseUrl }), null);
        assert.equal(await pwnedCount(leaked, { baseUrl: hangs.baseUrl, timeoutMs: 300 }), null);
        assert.equal(await checkNewPassword(leaked, { baseUrl: down.baseUrl }), null);

        assert.match((await checkNewPassword(leaked, { baseUrl: api.baseUrl }))!, /Datenlecks/);
        assert.equal(await checkNewPassword('ein-langes-eigenes-passwort-xyz', { baseUrl: api.baseUrl }), null);
    } finally {
        api.close(); down.close(); hangs.close();
    }

    if (process.env.SNIPPET_LIVE === '1') console.log('live, "password":', await pwnedCount('password'));
    console.log('ok');
}

if (import.meta.url === `file://${process.argv[1]}`) await demo();

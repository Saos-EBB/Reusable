/*
 * Ersten Owner nur mit Setup-Token anlegen: /setup ist nicht für jeden offen
 * Wozu:      Eine frisch deployte App hat noch keinen Owner. Ein offenes POST /setup ("legt den ersten
 *            Owner an") kann jeder Fremde aufrufen, der die Seite vor dir findet, und gehört ihm dann.
 * Ablauf:    1. SETUP_TOKEN (zufällig, 32 Byte hex) beim Anlegen der .env erzeugen, nie im Repo.
 *            2. /setup verlangt den Token im Header x-setup-token. Fehlt SETUP_TOKEN in der Umgebung,
 *               bleibt /setup ganz zu.
 *            3. Vergleich mit timingSafeEqual über SHA-256 beider Werte (gleiche Länge, keine Zeit-Lücke).
 *            4. Versuche pro IP zählen, ab 5 gesperrt (mehrere Instanzen: Zähler in Redis, INCR).
 *            5. Gibt es schon einen Owner, lehnt /setup ab, auch mit richtigem Token.
 *            6. Das Admin-Werkzeug (CLI) liest den Token aus der .env und schickt ihn mit.
 * Herkunft:  myWebLib skeletons/s4-community/backend/src/modules/core/setup/setup.controller.ts (NestJS +
 *            Redis); hier ohne Framework, Zähler im Speicher.
 * Braucht:   Node 22, keine Pakete.
 * Starten:   node erster-owner-nur-mit-setup-token.ts
 * Geprüft:   ja, am 2026-12-03 mit `node erster-owner-nur-mit-setup-token.ts` (Node 22.23) und
 *            tsc --noEmit --strict.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const MAX_VERSUCHE = 5;
const sha = (v: string) => createHash('sha256').update(v).digest();

export function setupTokenOk(given: string | undefined, expected = process.env.SETUP_TOKEN): boolean {
    if (!expected || !given) return false;
    return timingSafeEqual(sha(given), sha(expected));
}

// Beispiel-Zustand: in echt die users-Tabelle (SELECT count(*) WHERE role = 'owner') und Redis.
let owner: string | null = null;
const versuche = new Map<string, number>();

export function handleSetup(ip: string, token: string | undefined, email: string): { status: number; text: string } {
    const n = (versuche.get(ip) ?? 0) + 1;
    versuche.set(ip, n);
    if (n > MAX_VERSUCHE) return { status: 403, text: 'zu viele Versuche' };
    if (!setupTokenOk(token)) return { status: 403, text: 'Setup-Token fehlt oder ist falsch' };
    if (owner) return { status: 403, text: 'Setup bereits abgeschlossen' };
    owner = email;
    return { status: 201, text: 'Owner angelegt' };
}

// ---- Demo ---------------------------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
    const server = http.createServer((req, res) => {
        if (req.method !== 'POST' || req.url !== '/setup') { res.writeHead(404).end(); return; }
        const token = req.headers['x-setup-token'];
        const r = handleSetup(req.socket.remoteAddress ?? '?', typeof token === 'string' ? token : undefined, 'saos@example.dev');
        res.writeHead(r.status).end(r.text);
    });
    server.listen(0);
    await new Promise((r) => server.once('listening', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/setup`;
    const post = (token?: string) => fetch(url, { method: 'POST', headers: token ? { 'x-setup-token': token } : {} });

    delete process.env.SETUP_TOKEN;
    assert.equal((await post('irgendwas')).status, 403, 'ohne SETUP_TOKEN in der Umgebung bleibt /setup zu');

    process.env.SETUP_TOKEN = randomBytes(32).toString('hex');
    assert.equal((await post()).status, 403, 'ohne Header');
    assert.equal((await post('falsch')).status, 403, 'falscher Token');
    assert.equal((await post(process.env.SETUP_TOKEN)).status, 201, 'richtiger Token legt den Owner an');
    assert.equal(await (await post(process.env.SETUP_TOKEN)).text(), 'Setup bereits abgeschlossen');
    assert.equal(await (await post(process.env.SETUP_TOKEN)).text(), 'zu viele Versuche', '6. Versuch dieser IP');

    server.close();
    console.log('ok: ohne Token zu, falscher Token 403, einmal anlegen, dann zu, Versuche begrenzt');
}

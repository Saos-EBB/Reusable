/*
 * Lasttest-Modus der App nur mit geteiltem Schlüssel im Header (App-Seite)
 *
 * Wozu:      Für Lasttests der eigenen Anwendung müssen Schutzmechanismen aus dem Weg (Rate-Limit,
 *            kurze Token-Laufzeit), sonst misst man nur das Limit. Ein reiner Schalter
 *            LOADTEST_MODE=true hebt die Limits aber für JEDEN auf, auch wenn er versehentlich
 *            gesetzt bleibt. Hier gilt der Sondermodus nur für Requests, die einen geheimen
 *            Schlüssel mitbringen, den App und Lastgenerator beide kennen.
 * Ablauf:    1. App liest LOADTEST_MODE und LOADTEST_KEY aus der Umgebung; Modus ist nur an,
 *               wenn beides gesetzt, der Schlüssel lang genug und NODE_ENV nicht 'production' ist.
 *               Beim Start: LOADTEST_MODE=true in Produktion → Start verweigert; sonst Warnung im Log.
 *            2. Pro Request: Header X-Loadtest-Key in konstanter Zeit mit dem Schlüssel vergleichen.
 *            3. Passt er: Rate-Limit überspringen, langlebiges Token ausstellen, Test-Routen öffnen.
 *            4. Passt er nicht oder fehlt er: ganz normales Verhalten, Test-Routen antworten 404.
 * Herkunft:  YourBrand: backend/src/common/eigenes Projekt (privat)/loadtest-key.ts, loadtest-key.guard.ts,
 *            loadtest-key.spec.ts, backend/src/app.module.ts (skipIf am Throttler),
 *            Begründung in backend/docs/architecture.md (Eintrag 2026-10-24).
 *            Gegenstück (Lastgenerator-Seite): loadtest-modus-per-schluessel.sh im selben Ordner.
 * Braucht:   nichts (Node 22, nur node:crypto und node:http). Im Original NestJS; die Prüffunktion
 *            ist frameworkfrei, dort hängt sie als `skipIf` am Throttler und in einem Guard.
 * Starten:   node loadtest-modus-per-schluessel.ts
 * Geprüft:   ja, am 2026-11-16 mit node loadtest-modus-per-schluessel.ts
 */
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// ------------------------------------------------------------ der Handshake

export const LOADTEST_HEADER = 'x-loadtest-key'; // Node liefert Header-Namen kleingeschrieben

// Ein kurzer Schlüssel ließe sich durchprobieren. Zu kurz = Modus aus, nicht „geht schon".
const MIN_KEY_LENGTH = 32;

export function loadtestEnabled(): boolean {
  // Drei Bedingungen: ein vergessenes LOADTEST_MODE=true ohne Schlüssel öffnet nichts,
  // ein herumliegender Schlüssel ohne den Schalter auch nicht, und in Produktion nie.
  // Lasttests laufen gegen eine Staging-Kopie, nicht gegen echte Nutzer und echtes Geld.
  return process.env.NODE_ENV !== 'production'
    && process.env.LOADTEST_MODE === 'true' && (process.env.LOADTEST_KEY ?? '').length >= MIN_KEY_LENGTH;
}

// Beim Start einmal aufrufen. Wer LOADTEST_MODE in Produktion setzt, hat sich vertan: lieber gar nicht
// starten als still weiterlaufen. Ist der Modus an, steht das im Log, damit es niemand übersieht.
export function checkLoadtestAtStartup(log: (msg: string) => void = console.warn): void {
  if (process.env.LOADTEST_MODE === 'true' && process.env.NODE_ENV === 'production') {
    throw new Error('LOADTEST_MODE=true ist in Produktion nicht erlaubt, Start abgebrochen');
  }
  if (loadtestEnabled()) log('ACHTUNG: Lasttest-Modus an. Requests mit X-Loadtest-Key umgehen Rate-Limits.');
}

type RequestLike = { headers?: Record<string, string | string[] | undefined> };

export function isLoadtestRequest(req: RequestLike | undefined): boolean {
  if (!loadtestEnabled()) return false;
  const sent = req?.headers?.[LOADTEST_HEADER];
  if (typeof sent !== 'string') return false; // fehlt oder kam doppelt (dann ist es ein Array)
  const a = Buffer.from(sent);
  const b = Buffer.from(process.env.LOADTEST_KEY as string);
  // `sent === key` bricht beim ersten falschen Zeichen ab; über die Antwortzeit ließe sich der
  // Schlüssel Zeichen für Zeichen erraten. timingSafeEqual vergleicht immer alles, wirft aber
  // bei ungleicher Länge, deshalb die Längenprüfung davor.
  return a.length === b.length && timingSafeEqual(a, b);
}

export function tokenTtlSeconds(req: RequestLike): number {
  // Lasttests holen Tokens einmal vorab und nutzen sie stundenlang. Achtung: Wer abgemeldete
  // Tokens in einer Sperrliste mit Ablaufzeit hält, muss dort mit dieser längeren Laufzeit rechnen.
  return isLoadtestRequest(req) ? 12 * 60 * 60 : 15 * 60;
}

// ----------------------------------------- Beispiel-App, die ihn benutzt

const LIMIT_PER_WINDOW = 3;
const hits = new Map<string, number>(); // vereinfachtes Rate-Limit ohne Zeitfenster

export function createApp() {
  checkLoadtestAtStartup();
  return http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const loadtest = isLoadtestRequest(req);

    // Rate-Limit gilt für alle außer Lasttest-Requests (im Original: `skipIf` am Throttler).
    if (!loadtest) {
      const ip = req.socket.remoteAddress ?? '';
      hits.set(ip, (hits.get(ip) ?? 0) + 1);
      if (hits.get(ip)! > LIMIT_PER_WINDOW) return send(429, { error: 'rate_limited' });
    }

    if (req.url === '/login') return send(200, { expiresIn: tokenTtlSeconds(req) });

    // Reine Test-Route (z. B. „Kauf ohne Zahlungsanbieter"). Ohne Schlüssel 404 statt 403:
    // von außen sieht es aus, als gäbe es die Route nicht.
    if (req.url === '/test/grant-coins') return loadtest ? send(200, { granted: 100 }) : send(404, { error: 'not_found' });

    send(200, { ok: true });
  });
}

// ----------------------------------------------------------------------- Demo

const KEY = 'k'.repeat(40); // Platzhalter. Echt: `openssl rand -hex 32`, nie ins Repo.
const req = (key?: string): RequestLike => ({ headers: key === undefined ? {} : { [LOADTEST_HEADER]: key } });

// 1. Reine Funktion
process.env.LOADTEST_MODE = 'true';
process.env.LOADTEST_KEY = KEY;
assert.equal(isLoadtestRequest(req(KEY)), true);
assert.equal(isLoadtestRequest(req(KEY + 'x')), false);
assert.equal(isLoadtestRequest(req('wrong')), false);
assert.equal(isLoadtestRequest(req()), false);

process.env.LOADTEST_MODE = 'false'; // Schalter aus: auch der richtige Schlüssel hilft nicht
assert.equal(isLoadtestRequest(req(KEY)), false);

process.env.LOADTEST_MODE = 'true';
process.env.LOADTEST_KEY = 'short'; // zu kurzer Schlüssel: Modus bleibt aus
assert.equal(isLoadtestRequest(req('short')), false);
process.env.LOADTEST_KEY = '';
assert.equal(isLoadtestRequest(req('')), false);

process.env.LOADTEST_KEY = KEY;
process.env.NODE_ENV = 'production'; // Produktion: Schlüssel zählt nicht, Start wird verweigert
assert.equal(isLoadtestRequest(req(KEY)), false);
assert.throws(() => checkLoadtestAtStartup(), /nicht erlaubt/);
delete process.env.NODE_ENV;
const logged: string[] = [];
checkLoadtestAtStartup((msg) => logged.push(msg));
assert.match(logged[0], /Lasttest-Modus an/);

// 2. Über HTTP gegen die Beispiel-App auf localhost
const server = createApp().listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const withKey = { headers: { 'X-Loadtest-Key': KEY } };

// Mit Schlüssel: kein Limit, langes Token, Test-Route offen.
for (let i = 0; i < 10; i++) assert.equal((await fetch(`${base}/`, withKey)).status, 200);
assert.equal(((await (await fetch(`${base}/login`, withKey)).json()) as { expiresIn: number }).expiresIn, 43200);
assert.equal((await fetch(`${base}/test/grant-coins`, withKey)).status, 200);

// Ohne oder mit falschem Schlüssel: normales Verhalten, obwohl LOADTEST_MODE=true ist.
assert.equal((await fetch(`${base}/test/grant-coins`)).status, 404);
assert.equal(((await (await fetch(`${base}/login`, { headers: { 'X-Loadtest-Key': 'wrong' } })).json()) as { expiresIn: number }).expiresIn, 900);
assert.equal((await fetch(`${base}/`)).status, 200);
assert.equal((await fetch(`${base}/`)).status, 429); // vierter Request ohne Schlüssel: Limit greift

server.close();
console.log('ok');

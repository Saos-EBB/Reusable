/*
 * Ein Origin für Browser und Backend: Pfadregeln, die der Frontend-Server ans Backend weiterreicht
 *
 * Wozu:      Zeigt ohne Framework, was Next-Rewrites und der Vite-Dev-Proxy tun: der Browser ruft relative
 *            Pfade am Frontend auf, eine Regelliste entscheidet, welche davon an das Backend gehen.
 * Ablauf:    1. Regeln "Pfad-Präfix → Ziel" aus einer serverseitigen Env-Variable bauen.
 *            2. Pfad prüfen und normalisieren: `..`, `.`, `%2e%2e`, `%2f`, Backslash, `//`, doppelte Kodierung
 *               werden mit 400 abgelehnt. Sonst löst `new URL` das `..` auf und `/uploads/../api/v1/orders`
 *               erreichte trotz Regel `/uploads/` das Backend unter /api/v1/orders.
 *            3. Je Request die erste passende Regel suchen (gegen den geprüften Pfad), Treffer: Request mit
 *               unverändertem Pfad ans Backend durchreichen (ohne Hop-by-hop- und Forwarded-Header) und die
 *               Antwort zurückströmen.
 *            4. Kein Treffer: das Frontend antwortet selbst.
 * Herkunft:  YourBrand: frontend/next.config.ts; eigenes Projekt (privat): frontend/next.config.ts;
 *            eigenes Projekt (privat): frontend/vite.config.ts
 * Braucht:   nichts (Node 22). Im echten Projekt macht das next (rewrites) bzw. vite (server.proxy).
 * Starten:   node backend-proxy-rewrites.ts
 * Geprüft:   ja, am 2026-11-15 mit node backend-proxy-rewrites.ts; Pfad-Normalisierung am 2026-11-25
 *            (rohe Requests mit /uploads/../api/v1/orders und %2e%2e kommen nicht mehr durch).
 */
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';

interface ProxyRule { prefix: string; target: string }

// Die Backend-Adresse wird nur auf dem Server gelesen. Im Container ist das der Service-Name
// (http://backend:3000); der Browser sieht sie nie. Deshalb kein NEXT_PUBLIC_/VITE_-Präfix.
function buildRules(backendInternalUrl: string): ProxyRule[] {
  return [
    // Speziell vor allgemein: die erste passende Regel gewinnt.
    { prefix: '/uploads/', target: backendInternalUrl },
    { prefix: '/api/v1/media/', target: backendInternalUrl },
  ];
}

const matchRule = (rules: ProxyRule[], path: string) => rules.find(r => path.startsWith(r.prefix));

/**
 * Prüft den rohen Request-Pfad. Liefert Pfad (ohne Query) und Query, oder null = ablehnen.
 * Wer Regeln gegen den Pfad prüft, muss genau den Pfad prüfen, den das Backend später sieht.
 * Darum wird nichts "repariert": Punktsegmente, kodierte Punkte/Schrägstriche und doppelte
 * Kodierung lehnt der Proxy ab, alles andere geht unverändert weiter.
 */
function checkPath(rawUrl: string): { path: string; search: string } | null {
  const q = rawUrl.indexOf('?');
  const path = q < 0 ? rawUrl : rawUrl.slice(0, q);
  const search = q < 0 ? '' : rawUrl.slice(q);
  if (!path.startsWith('/') || path.startsWith('//')) return null; // "//host/x" wäre sonst ein anderer Host
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  if (/%[0-9a-f]{2}/i.test(decoded)) return null; // doppelt kodiert (%252e)
  if (/[\\\0]/.test(decoded) || /%2f|%5c/i.test(path)) return null; // Backslash, NUL, kodierter Schrägstrich
  if (decoded.split('/').some(seg => seg === '.' || seg === '..')) return null; // auch %2e%2e
  return { path: decoded, search };
}

// Diese Header gehören einer einzelnen Verbindung bzw. dem Zwischenhändler; Forwarded-Angaben des
// Browsers sind fälschbar und werden nicht weitergegeben. Cookies und Authorization gehen mit.
const DROP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip']);

function forward(rule: ProxyRule, req: IncomingMessage, res: ServerResponse): void {
  // Pfad und Query bleiben gleich (vorher geprüft), nur der Host wechselt. Cookies gehen mit.
  const target = new URL(rule.target);
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !DROP_HEADERS.has(k)));
  const upstream = request(new URL(req.url ?? '/', target.origin), { method: req.method, headers: { ...headers, host: target.host } }, up => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res); // strömen statt puffern, sonst liegen große Bilder ganz im Speicher
  });
  // Backend nicht erreichbar: 502 statt hängen. Der Fehler erscheint sonst als Fehler des Frontends.
  upstream.on('error', () => { res.writeHead(502).end('bad gateway'); });
  req.pipe(upstream);
}

function createFrontend(rules: ProxyRule[]): Server {
  return createServer((req, res) => {
    const checked = checkPath(req.url ?? '/');
    if (!checked) { res.writeHead(400).end('bad path'); return; }
    const rule = matchRule(rules, checked.path);
    if (rule) { forward(rule, req, res); return; }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<img src="/uploads/a.png">'); // relativer Pfad im Markup
  });
}

// ---------- Demo ----------
const listen = (s: Server) => new Promise<string>(resolve => s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

const seenHeaders: IncomingMessage['headers'][] = [];
const seen: string[] = []; // alle Pfade, die das Backend je gesehen hat
const backend = createServer((req, res) => {
  seen.push(req.url ?? '');
  seenHeaders.push(req.headers);
  res.writeHead(req.url?.startsWith('/uploads/') ? 200 : 404, { 'set-cookie': 'session=demo; HttpOnly; SameSite=Lax' }).end(`backend:${req.url}`);
});
const backendUrl = await listen(backend);
const frontend = createFrontend(buildRules(process.env.BACKEND_INTERNAL_URL ?? backendUrl));
const frontendUrl = await listen(frontend);

try {
  const page = await fetch(`${frontendUrl}/`);
  assert.match(await page.text(), /src="\/uploads\/a\.png"/); // kein Backend-Host im Markup

  const image = await fetch(`${frontendUrl}/uploads/a.png?v=2`);
  assert.equal(await image.text(), 'backend:/uploads/a.png?v=2'); // Pfad und Query unverändert
  assert.match(image.headers.get('set-cookie') ?? '', /session=demo/); // Cookie gilt für den Frontend-Origin

  const other = await fetch(`${frontendUrl}/api/v1/orders`);
  assert.equal(other.status, 200); // keine Regel: das Frontend antwortet selbst, nichts geht ans Backend
  assert.doesNotMatch(await other.text(), /^backend:/);

  // Pfad-Tricks: rohe Requests (fetch würde `..` selbst auflösen). Keiner darf das Backend erreichen.
  const raw = (path: string) => new Promise<number>((resolve, reject) => {
    const r = request({ host: new URL(frontendUrl).hostname, port: new URL(frontendUrl).port, path }, res => { res.resume(); resolve(res.statusCode ?? 0); });
    r.on('error', reject).end();
  });
  for (const evil of ['/uploads/../api/v1/orders', '/uploads/%2e%2e/api/v1/orders', '/uploads/%2E%2E/api/v1/orders', '/uploads/..%2fapi/v1/orders', '/uploads/%252e%252e/api/v1/orders', '/uploads/..\\api/v1/orders', '//evil.test/uploads/a.png', '/uploads/./../x']) {
    assert.equal(await raw(evil), 400, evil);
  }
  assert.equal(await raw('/uploads/sub/b.png'), 200); // normaler Pfad geht weiter
  assert.ok(seen.every(p => p.startsWith('/uploads/')), `Backend sah: ${seen.join(', ')}`);

  // Forwarded-Header des Browsers werden nicht weitergegeben.
  await fetch(`${frontendUrl}/uploads/h.png`, { headers: { 'x-forwarded-for': '6.6.6.6' } });
  assert.equal(seenHeaders.at(-1)?.['x-forwarded-for'], undefined);

  // Backend weg → 502 vom Frontend.
  await new Promise(r => backend.close(r)); backend.closeAllConnections();
  assert.equal((await fetch(`${frontendUrl}/uploads/a.png`)).status, 502);
  console.log('ok: Regeln greifen, Pfad bleibt gleich, Pfad-Tricks abgelehnt, 502 bei totem Backend');
} finally {
  frontend.close(); frontend.closeAllConnections(); backend.close();
}

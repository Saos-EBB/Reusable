/*
 * Ein Origin für Browser und Backend: Pfadregeln, die der Frontend-Server ans Backend weiterreicht
 *
 * Wozu:      Zeigt ohne Framework, was Next-Rewrites und der Vite-Dev-Proxy tun: der Browser ruft relative
 *            Pfade am Frontend auf, eine Regelliste entscheidet, welche davon an das Backend gehen.
 * Ablauf:    1. Regeln "Pfad-Präfix → Ziel" aus einer serverseitigen Env-Variable bauen.
 *            2. Je Request die erste passende Regel suchen.
 *            3. Treffer: Request mit unverändertem Pfad ans Backend durchreichen und die Antwort zurückströmen.
 *            4. Kein Treffer: das Frontend antwortet selbst.
 * Herkunft:  YourBrand: frontend/next.config.ts; shop00: frontend/next.config.ts;
 *            YourBrand.0.1: frontend/vite.config.ts
 * Braucht:   nichts (Node 22). Im echten Projekt macht das next (rewrites) bzw. vite (server.proxy).
 * Starten:   node backend-proxy-rewrites.ts
 * Geprüft:   ja, am 2026-11-15 mit node backend-proxy-rewrites.ts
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

function forward(rule: ProxyRule, req: IncomingMessage, res: ServerResponse): void {
  // Pfad und Query bleiben gleich, nur der Host wechselt. Cookies gehen mit, weil die Header durchgereicht werden.
  const upstream = request(new URL(req.url ?? '/', rule.target), { method: req.method, headers: { ...req.headers, host: new URL(rule.target).host } }, up => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res); // strömen statt puffern, sonst liegen große Bilder ganz im Speicher
  });
  // Backend nicht erreichbar: 502 statt hängen. Der Fehler erscheint sonst als Fehler des Frontends.
  upstream.on('error', () => { res.writeHead(502).end('bad gateway'); });
  req.pipe(upstream);
}

function createFrontend(rules: ProxyRule[]): Server {
  return createServer((req, res) => {
    const rule = matchRule(rules, req.url ?? '/');
    if (rule) { forward(rule, req, res); return; }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<img src="/uploads/a.png">'); // relativer Pfad im Markup
  });
}

// ---------- Demo ----------
const listen = (s: Server) => new Promise<string>(resolve => s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

const backend = createServer((req, res) => {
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

  // Backend weg → 502 vom Frontend.
  await new Promise(r => backend.close(r)); backend.closeAllConnections();
  assert.equal((await fetch(`${frontendUrl}/uploads/a.png`)).status, 502);
  console.log('ok: Regeln greifen, Pfad bleibt gleich, 502 bei totem Backend');
} finally {
  frontend.close(); frontend.closeAllConnections(); backend.close();
}

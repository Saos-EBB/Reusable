/*
 * Agent-Tools rufen die eigene HTTP-API auf statt die Bibliotheken direkt
 *
 * Wozu:      Werkzeuge eines LLM-Chats sollen denselben Regeln unterliegen wie ein Klick in der Oberfläche.
 *            Sie bekommen deshalb nur eine Funktion api(path, init) und rufen damit die eigenen Routen auf.
 * Ablauf:    1. Typ Api festlegen: die einzige Verbindung der Tools zur Anwendung.
 *            2. Tools als Fabrik createTools(api) bauen (Beschreibung fürs Modell + run).
 *            3. Ergebnisse verdichten, bevor das Modell sie sieht (Kurzform, Limit, fertige Zählungen).
 *            4. Server: httpApi(origin, auth) übergeben, auth = Cookie bzw. Authorization-Header aus dem
 *               Request des Nutzers, der chattet. So prüft die Route dieselben Rechte wie beim Klick.
 *               Test: einen Fake übergeben.
 *            5. Ändernde Tools (start_run) tragen kind 'change' und laufen erst nach Bestätigung, siehe
 *               llm/agenten-tools/tool-calling-agent-loop-mit-bestaetigung (runAgent, executePending).
 * Herkunft:  eigenes Projekt (privat): lib/chat/tools.ts, scripts/routes/chat.ts
 * Braucht:   nichts (Node 22); im echten Einsatz den laufenden eigenen HTTP-Server
 * Starten:   node chat-tools-ueber-eigene-http-api.ts
 * Geprüft:   ja, am 2026-11-15 mit node chat-tools-ueber-eigene-http-api.ts
 */
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';

export type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;

interface ToolSpec { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required: string[] } }
// kind wie in tool-calling-agent-loop-mit-bestaetigung: 'read' läuft sofort, 'change' nur nach dem "Ja"
// des Nutzers. Das Modell kann durch eingeschleusten Text (Eintrag, Webseite) zu jedem Aufruf überredet werden.
type Tool = { spec: ToolSpec; run: (args: Record<string, unknown>) => Promise<unknown> } &
  ({ kind: 'read' } | { kind: 'change'; describe: (args: Record<string, unknown>) => string });

// Kleine Helfer, damit die JSON-Schemas der Tools kurz bleiben. Ein enum hilft dem Modell mehr als
// eine Aufzählung im Beschreibungstext: es kann dann keine erfundenen Werte schicken.
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolSpec =>
  ({ name, description, parameters: { type: 'object', properties, required } });
const str = (description: string, values?: string[]) => (values ? { type: 'string', description, enum: values } : { type: 'string', description });

interface Item { id: string; title: string; folder: string; verdict: string; text: string }

const DEFAULT_LIMIT = 2;
const MAX_LIMIT = 50;
const TEXT_CHARS = 20;

const count = (values: string[]) => values.reduce<Record<string, number>>((acc, v) => { acc[v] = (acc[v] ?? 0) + 1; return acc; }, {});
const short = (i: Item) => ({ id: i.id, title: i.title, folder: i.folder, verdict: i.verdict }); // ohne den langen Text

export function createTools(api: Api): Tool[] {
  const items = async () => (await api('/api/items')) as Item[];
  return [
    {
      kind: 'read',
      spec: tool('list_items', 'Listet Einträge. Alle Filter optional.', {
        folder: str('Ordner', ['inbox', 'done']),
        limit: { type: 'number', description: `höchstens so viele (Standard ${DEFAULT_LIMIT}, max ${MAX_LIMIT})` },
      }),
      run: async args => {
        // Das Modell schickt, was es will: Limit hart deckeln.
        const limit = Math.min(Number(args.limit) || DEFAULT_LIMIT, MAX_LIMIT);
        const hits = (await items()).filter(i => !args.folder || i.folder === args.folder);
        // Gesamtzahl mitgeben, sonst hält das Modell die gekürzte Liste für alles.
        return { total: hits.length, items: hits.slice(0, limit).map(short) };
      },
    },
    {
      kind: 'read',
      spec: tool('count_items', 'Zählt Einträge pro Ordner, pro Urteil und pro Ordner UND Urteil zusammen.'),
      run: async () => {
        const all = await items();
        const folders = Object.keys(count(all.map(i => i.folder)));
        return {
          total: all.length,
          perFolder: count(all.map(i => i.folder)),
          perVerdict: count(all.map(i => i.verdict)),
          // Die Kombination fertig liefern. Sonst beantwortet das Modell "Treffer im Ordner inbox"
          // mit der Gesamtzahl der Treffer, weil es nicht selbst kreuzt.
          perFolderAndVerdict: Object.fromEntries(folders.map(f => [f, count(all.filter(i => i.folder === f).map(i => i.verdict))])),
        };
      },
    },
    {
      kind: 'read',
      spec: tool('get_item', 'Details eines Eintrags (Text gekürzt).', { id: str('id aus list_items') }, ['id']),
      run: async args => {
        // Argumente des Modells prüfen, bevor sie in einen Pfad wandern.
        if (typeof args.id !== 'string' || !/^[a-f0-9]+$/.test(args.id)) throw new Error('id fehlt oder ist ungültig');
        const item = (await api(`/api/items/${args.id}`)) as Item;
        return { ...short(item), text: item.text.slice(0, TEXT_CHARS) };
      },
    },
    {
      kind: 'change', // ändert Zustand: nur als Vorschlag, ausführen erst nach Bestätigung
      spec: tool('start_run', 'Startet den Lauf.'),
      describe: () => 'Lauf starten',
      // Keine eigene Sperrlogik hier: die Route antwortet 409, wenn schon ein Lauf läuft. Genau das ist der Gewinn.
      run: () => api('/api/run', { method: 'POST', body: {} }),
    },
  ];
}

// Anmeldung des Nutzers, der gerade chattet: aus SEINEM Request übernommen, pro Chat-Anfrage neu.
// Ohne sie riefe der Server sich selbst ohne Identität (oder mit einem Dienstkonto) auf, und die
// Rechteprüfung der Route liefe ins Leere: Jeder Chat-Nutzer dürfte, was der Server darf.
export interface Auth { cookie?: string; authorization?: string }

// Echte Fassung für den Server. node:http statt fetch: fetch bricht nach 5 Minuten ohne Antwort-Header ab,
// und manche Routen antworten erst, wenn ein langer Vorgang fertig ist.
// Aufruf in der Chat-Route: createTools(httpApi(origin, { cookie: req.headers.cookie, authorization: req.headers.authorization }))
export function httpApi(base: string, auth: Auth): Api {
  return (path, init = {}) => new Promise((resolve, reject) => {
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    const url = new URL(path, base);
    // Nur an den eigenen Server: Ein Pfad wie "//fremd.example" darf das Cookie nicht woandershin tragen.
    if (url.origin !== new URL(base).origin) { reject(new Error(`${path}: fremder Host`)); return; }
    const headers: Record<string, string | number> = {};
    if (auth.cookie) headers.Cookie = auth.cookie;
    if (auth.authorization) headers.Authorization = auth.authorization;
    if (body !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    const req = request(url, { method: init.method ?? 'GET', headers }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => {
        // Fehlerstatus als Fehler werfen: der Agent gibt die Meldung ans Modell weiter, das Modell kann reagieren.
        if ((res.statusCode ?? 500) >= 400) { reject(new Error(`${path}: ${res.statusCode} ${text.slice(0, 200)}`)); return; }
        try { resolve(text ? JSON.parse(text) : null); } catch (err) { reject(err); }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

// ---------- Demo ----------
const DATA: Item[] = [
  { id: 'a1', title: 'Alpha', folder: 'inbox', verdict: 'match', text: 'x'.repeat(100) },
  { id: 'b2', title: 'Beta', folder: 'inbox', verdict: 'reject', text: 'y' },
  { id: 'c3', title: 'Gamma', folder: 'done', verdict: 'match', text: 'z' },
];
const byName = (tools: Tool[], name: string) => tools.find(t => t.spec.name === name)!;

// 1) Test-Fassung: Fake statt Server.
const fakeApi: Api = async path => (path === '/api/items' ? DATA : DATA.find(i => path.endsWith(`/${i.id}`)));
const fakeTools = createTools(fakeApi);
assert.deepEqual(await byName(fakeTools, 'list_items').run({ folder: 'inbox', limit: 1 }), { total: 2, items: [short(DATA[0])] });
const counts = (await byName(fakeTools, 'count_items').run({})) as { perVerdict: Record<string, number>; perFolderAndVerdict: Record<string, Record<string, number>> };
assert.equal(counts.perVerdict.match, 2);
assert.equal(counts.perFolderAndVerdict.inbox.match, 1); // die Zahl, die das Modell sonst falsch nimmt
assert.equal(((await byName(fakeTools, 'get_item').run({ id: 'a1' })) as { text: string }).text.length, TEXT_CHARS);
await assert.rejects(byName(fakeTools, 'get_item').run({ id: '../secret' }), /ungültig/);

// 2) Server-Fassung: dieselben Tools gegen echte Routen. Die Sperre lebt in der Route, nicht im Tool.
let running = false;
const server = createServer((req, res) => {
  const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  // Dieselbe Prüfung wie für die Oberfläche: ohne gültige Sitzung kein Zugriff.
  if (req.headers.cookie !== 'sid=mia') return send(401, { error: 'nicht angemeldet' });
  if (req.method === 'GET' && req.url === '/api/items') return send(200, DATA);
  if (req.method === 'POST' && req.url === '/api/run') {
    if (running) return send(409, { error: 'Es läuft schon ein Lauf' });
    running = true;
    return send(202, { ok: true });
  }
  send(404, { error: 'not found' });
});
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const tools = createTools(httpApi(origin, { cookie: 'sid=mia' })); // Cookie aus dem Chat-Request
try {
  await assert.rejects(byName(createTools(httpApi(origin, {})), 'list_items').run({}), /401/); // ohne Anmeldung
  await assert.rejects(httpApi(origin, { cookie: 'sid=mia' })('//evil.example/x'), /fremder Host/);
  assert.equal(byName(tools, 'start_run').kind, 'change'); // im Chat nur als Vorschlag
  assert.equal(((await byName(tools, 'list_items').run({})) as { total: number }).total, 3);
  // start_run direkt aufgerufen, wie es executePending nach dem "Ja" des Nutzers täte.
  assert.deepEqual(await byName(tools, 'start_run').run({}), { ok: true });
  await assert.rejects(byName(tools, 'start_run').run({}), /409/); // zweiter Start: dieselbe Sperre wie beim Klick
  console.log('ok: Tools laufen mit Fake und über HTTP mit der Anmeldung des Nutzers, Sperre kommt aus der Route');
} finally {
  server.close();
}

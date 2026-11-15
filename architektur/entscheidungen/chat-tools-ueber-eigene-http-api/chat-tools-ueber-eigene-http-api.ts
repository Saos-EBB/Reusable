/*
 * Agent-Tools rufen die eigene HTTP-API auf statt die Bibliotheken direkt
 *
 * Wozu:      Werkzeuge eines LLM-Chats sollen denselben Regeln unterliegen wie ein Klick in der Oberfläche.
 *            Sie bekommen deshalb nur eine Funktion api(path, init) und rufen damit die eigenen Routen auf.
 * Ablauf:    1. Typ Api festlegen: die einzige Verbindung der Tools zur Anwendung.
 *            2. Tools als Fabrik createTools(api) bauen (Beschreibung fürs Modell + run).
 *            3. Ergebnisse verdichten, bevor das Modell sie sieht (Kurzform, Limit, fertige Zählungen).
 *            4. Server: httpApi(origin) übergeben. Test: einen Fake übergeben.
 * Herkunft:  instantJobbot: lib/chat/tools.ts, scripts/routes/chat.ts
 * Braucht:   nichts (Node 22); im echten Einsatz den laufenden eigenen HTTP-Server
 * Starten:   node chat-tools-ueber-eigene-http-api.ts
 * Geprüft:   ja, am 2026-11-15 mit node chat-tools-ueber-eigene-http-api.ts
 */
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';

export type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;

interface ToolSpec { name: string; description: string; parameters: { type: 'object'; properties: Record<string, unknown>; required: string[] } }
interface Tool { spec: ToolSpec; run: (args: Record<string, unknown>) => Promise<unknown> }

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
      spec: tool('get_item', 'Details eines Eintrags (Text gekürzt).', { id: str('id aus list_items') }, ['id']),
      run: async args => {
        // Argumente des Modells prüfen, bevor sie in einen Pfad wandern.
        if (typeof args.id !== 'string' || !/^[a-f0-9]+$/.test(args.id)) throw new Error('id fehlt oder ist ungültig');
        const item = (await api(`/api/items/${args.id}`)) as Item;
        return { ...short(item), text: item.text.slice(0, TEXT_CHARS) };
      },
    },
    {
      spec: tool('start_run', 'Startet den Lauf.'),
      // Keine eigene Sperrlogik hier: die Route antwortet 409, wenn schon ein Lauf läuft. Genau das ist der Gewinn.
      run: () => api('/api/run', { method: 'POST', body: {} }),
    },
  ];
}

// Echte Fassung für den Server. node:http statt fetch: fetch bricht nach 5 Minuten ohne Antwort-Header ab,
// und manche Routen antworten erst, wenn ein langer Vorgang fertig ist.
export function httpApi(base: string): Api {
  return (path, init = {}) => new Promise((resolve, reject) => {
    const body = init.body === undefined ? undefined : JSON.stringify(init.body);
    const req = request(new URL(path, base), {
      method: init.method ?? 'GET',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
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
  if (req.method === 'GET' && req.url === '/api/items') return send(200, DATA);
  if (req.method === 'POST' && req.url === '/api/run') {
    if (running) return send(409, { error: 'Es läuft schon ein Lauf' });
    running = true;
    return send(202, { ok: true });
  }
  send(404, { error: 'not found' });
});
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
const tools = createTools(httpApi(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
try {
  assert.equal(((await byName(tools, 'list_items').run({})) as { total: number }).total, 3);
  assert.deepEqual(await byName(tools, 'start_run').run({}), { ok: true });
  await assert.rejects(byName(tools, 'start_run').run({}), /409/); // zweiter Start: dieselbe Sperre wie beim Klick
  console.log('ok: Tools laufen mit Fake und über HTTP, Sperre kommt aus der Route');
} finally {
  server.close();
}

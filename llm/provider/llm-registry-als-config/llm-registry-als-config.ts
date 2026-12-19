/*
 * Provider-Registry als Konfigdatei: Adapter, baseURL, Name der env-Variable, Fähigkeiten
 *
 * Wozu:      Welche LLM-Anbieter es gibt, steht in einer JSON-Datei statt im Code. Ein neuer
 *            Anbieter mit bekanntem Protokoll ist dann eine Konfigzeile. Die Datei nennt nur
 *            den NAMEN der Umgebungsvariable mit dem Schlüssel, nie den Schlüssel selbst, und
 *            kann deshalb ins Repo. Pro Aufgabe (filter, writer, extract) wählen die
 *            Einstellungen Anbieter + Modell.
 * Ablauf:    1. Registry-JSON beim Laden prüfen; Fehler nennen Datei und Stelle. envVar muss auf
 *               _API_KEY enden, baseURL muss https sein (http nur für localhost/127.0.0.1).
 *            2. Für eine Aufgabe Anbieter + Modell aus den Einstellungen holen.
 *            3. Eintrag nachschlagen; fehlt er, die bekannten Namen nennen.
 *            4. Anforderungen gegen die Fähigkeiten prüfen (z. B. Bilder lesen).
 *            5. Schlüssel aus der Umgebung holen (Name aus der Registry); ohne envVar ist es
 *               ein lokaler Dienst ohne Schlüssel.
 *            6. Den Adapter bauen, der zum Protokoll des Eintrags gehört.
 * Herkunft:  eigenes Projekt (privat): llm/registry.ts, llm/factory.ts, llm/provider.ts
 * Braucht:   nichts; Node 22. Im Projekt prüft zod die Registry, hier eine Handprüfung, damit
 *            die Datei für sich steht.
 * Starten:   node llm-registry-als-config.ts
 * Geprüft:   ja, am 2026-11-16 mit node llm-registry-als-config.ts (und tsc --noEmit --strict)
 *            gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions antwortet und
 *            für den zweiten Adapter die Form von POST /v1/messages nachbildet; kein echter
 *            Anbieter, der messages-Adapter ist also nur gegen die Attrappe geprüft
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// ---- Vertrag ----------------------------------------------------------------------------

export type Task = 'filter' | 'writer' | 'extract';

export interface Capabilities {
  vision: boolean;
  jsonMode: boolean;
  contextBudget: number; // wie viele Zeichen Eingabetext man diesem Anbieter schicken darf
  // Ein Timeout pro Versuch. Gehört zum Anbieter: lokale Modelle brauchen Minuten, Cloud Sekunden.
  retryTimeoutsMs: number[];
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  readonly capabilities: Capabilities;
  complete(req: { system: string; user: string; maxTokens?: number; signal?: AbortSignal }): Promise<string>;
}

// Jeder Fehler hier ist ein Konfigurationsfehler, den der Nutzer selbst beheben kann. Die
// Meldung sagt deshalb immer, in welcher Datei welcher Wert fehlt.
export class LlmConfigError extends Error {
  // Feld ausgeschrieben statt `constructor(readonly provider)`: Node führt .ts nur aus, wenn
  // sich die Typen einfach wegstreichen lassen; Parameter-Properties erzeugen Code.
  readonly provider: string | undefined;
  constructor(message: string, provider?: string) {
    super(message);
    this.name = 'LlmConfigError';
    this.provider = provider;
  }
}

// ---- Registry ---------------------------------------------------------------------------

const ADAPTERS = ['openai-compatible', 'messages-api'] as const;
type AdapterName = (typeof ADAPTERS)[number];

export interface ProviderEntry {
  label: string;
  adapter: AdapterName;
  baseURL: string;
  envVar?: string; // fehlt = lokaler Dienst ohne Schlüssel
  capabilities: Capabilities;
}
export interface Registry { providers: Record<string, ProviderEntry> }

// So sieht config/providers.json aus. Kein Schlüssel, nur Namen von Variablen: committbar.
const EXAMPLE_REGISTRY = {
  providers: {
    local: { label: 'Lokaler Server', adapter: 'openai-compatible', baseURL: 'http://localhost:8089', capabilities: { vision: false, jsonMode: true, contextBudget: 6000, retryTimeoutsMs: [300000, 600000] } },
    cloud: { label: 'Cloud-Anbieter', adapter: 'messages-api', baseURL: 'https://api.example.com', envVar: 'CLOUD_API_KEY', capabilities: { vision: true, jsonMode: false, contextBudget: 40000 } },
  },
};

const DEFAULT_TIMEOUTS_MS = [60_000, 90_000];

// Die Registry entscheidet, welche Umgebungsvariable an welchen Server geht. Ohne Grenzen genügt eine
// geänderte Zeile (envVar "DATABASE_URL", baseURL eines fremden Servers), und ein beliebiges Geheimnis
// aus der .env wandert als Bearer-Token hinaus. Darum: nur Variablen, die erkennbar API-Schlüssel sind,
// und nur verschlüsselt, außer zu einem Dienst auf dieser Maschine.
const ENV_VAR = /^[A-Z][A-Z0-9_]*_API_KEY$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function allowedBaseURL(value: string): boolean {
  const url = URL.parse(value);
  return url !== null && (url.protocol === 'https:' || (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)));
}

export function parseRegistry(raw: unknown): Registry {
  const problems: string[] = [];
  const providers: Record<string, ProviderEntry> = {};
  const root = raw as { providers?: Record<string, Record<string, unknown>> } | null;
  if (!root || typeof root.providers !== 'object' || root.providers === null) {
    throw new LlmConfigError('config/providers.json ist fehlerhaft — providers: muss ein Objekt sein');
  }
  for (const [name, e] of Object.entries(root.providers)) {
    const at = (field: string, message: string) => problems.push(`providers.${name}.${field}: ${message}`);
    if (typeof e !== 'object' || e === null) { problems.push(`providers.${name}: muss ein Objekt sein`); continue; }
    const caps = (e.capabilities ?? {}) as Record<string, unknown>;
    if (typeof e.label !== 'string' || !e.label) at('label', 'fehlt');
    if (!ADAPTERS.includes(e.adapter as AdapterName)) at('adapter', `muss eines von ${ADAPTERS.join(', ')} sein`);
    if (typeof e.baseURL !== 'string' || !allowedBaseURL(e.baseURL)) at('baseURL', 'muss eine https-URL sein (http nur für localhost/127.0.0.1)');
    if (e.envVar !== undefined && (typeof e.envVar !== 'string' || !e.envVar)) at('envVar', 'muss ein Variablenname sein');
    // Sieht der Wert wie ein Schlüssel aus statt wie ein Variablenname, lieber abbrechen, als
    // dass er im Repo landet.
    else if (typeof e.envVar === 'string' && !ENV_VAR.test(e.envVar)) at('envVar', 'ist kein Variablenname der Form XYZ_API_KEY (hier gehört der NAME hin, nicht der Schlüssel)');
    if (typeof caps.vision !== 'boolean') at('capabilities.vision', 'muss true/false sein');
    if (typeof caps.jsonMode !== 'boolean') at('capabilities.jsonMode', 'muss true/false sein');
    if (!Number.isInteger(caps.contextBudget) || (caps.contextBudget as number) <= 0) at('capabilities.contextBudget', 'muss eine positive ganze Zahl sein');
    const timeouts = caps.retryTimeoutsMs ?? DEFAULT_TIMEOUTS_MS;
    if (!Array.isArray(timeouts) || !timeouts.every(t => Number.isInteger(t) && t > 0)) at('capabilities.retryTimeoutsMs', 'muss eine Liste positiver Zahlen sein');
    providers[name] = { ...(e as unknown as ProviderEntry), capabilities: { ...(caps as unknown as Capabilities), retryTimeoutsMs: timeouts as number[] } };
  }
  // Alle Probleme auf einmal melden, nicht nur das erste.
  if (problems.length) throw new LlmConfigError(`config/providers.json ist fehlerhaft — ${problems.join('; ')}`);
  return { providers };
}

function providerEntry(registry: Registry, name: string): ProviderEntry {
  if (!Object.hasOwn(registry.providers, name)) {
    const known = Object.keys(registry.providers).sort().join(', ');
    throw new LlmConfigError(`Anbieter "${name}" steht nicht in config/providers.json. Eingetragen sind: ${known}.`, name);
  }
  return registry.providers[name];
}

// ---- Factory ----------------------------------------------------------------------------

export interface Settings { llm: Record<Task, { provider: string; model: string }> }

// Alles von außen hereingereicht: Tests fassen weder die Platte noch process.env an.
// Im Betrieb: { registry: parseRegistry(JSON aus Datei), settings: ..., env: process.env }.
export interface FactoryEnv {
  registry: Registry;
  settings: Settings;
  env: Record<string, string | undefined>;
}

export function createProvider(ctx: FactoryEnv, task: Task, needs: { vision?: boolean } = {}): LlmProvider {
  const choice = ctx.settings.llm[task];
  const entry = providerEntry(ctx.registry, choice.provider);
  if (choice.model === '') {
    throw new LlmConfigError(`Für die Aufgabe "${task}" ist kein Modell eingetragen. Modell-ID für ${entry.label} in config/settings.json unter llm.${task}.model setzen.`, choice.provider);
  }
  // Hier ablehnen statt später: Ein Modell ohne Bildeingang würde ein gescanntes Dokument
  // nicht mit einem Fehler quittieren, sondern still Unsinn extrahieren.
  if (needs.vision === true && !entry.capabilities.vision) {
    throw new LlmConfigError(`Die Aufgabe "${task}" braucht ein bildfähiges Modell, ${entry.label} kann keine Bilder lesen. In config/settings.json unter llm.${task} einen bildfähigen Anbieter wählen.`, choice.provider);
  }
  const args = { name: choice.provider, model: choice.model, entry, apiKey: apiKey(ctx, choice.provider, entry) };
  switch (entry.adapter) {
    case 'openai-compatible': return createOpenAiCompatible(args);
    case 'messages-api': return createMessagesApi(args);
  }
}

// Für eine Einstellungsseite: ob ein Schlüssel hinterlegt ist, nie der Wert selbst.
export function hasApiKey(ctx: FactoryEnv, name: string): boolean {
  const entry = providerEntry(ctx.registry, name);
  return entry.envVar === undefined || (ctx.env[entry.envVar] ?? '').trim() !== '';
}

function apiKey(ctx: FactoryEnv, name: string, entry: ProviderEntry): string | undefined {
  if (entry.envVar === undefined) return undefined;
  // Noch einmal hier, falls eine Registry ohne parseRegistry() entstand.
  if (!ENV_VAR.test(entry.envVar) || !allowedBaseURL(entry.baseURL)) throw new LlmConfigError(`Anbieter "${name}": envVar oder baseURL nicht erlaubt.`, name);
  const value = ctx.env[entry.envVar];
  if (value === undefined || value.trim() === '') {
    throw new LlmConfigError(`Für Anbieter "${name}" fehlt ${entry.envVar} in .env. Schlüssel dort eintragen und neu starten.`, name);
  }
  return value.trim(); // ein Zeilenumbruch aus der .env macht den Header sonst ungültig
}

// ---- Adapter (im Projekt je eine Datei) -------------------------------------------------

interface AdapterArgs { name: string; model: string; entry: ProviderEntry; apiKey: string | undefined }
type CompleteRequest = Parameters<LlmProvider['complete']>[0];

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<unknown> {
  // redirect: 'error': fetch entfernt bei einem Cross-Origin-Redirect nur `Authorization`, `x-api-key` bliebe
  // erhalten und ginge an den fremden Host. Ein Anbieter, der umleitet, ist eine Fehlkonfiguration.
  const res = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`${new URL(url).pathname} ${res.status}`);
  return res.json();
}

function createOpenAiCompatible({ name, model, entry, apiKey }: AdapterArgs): LlmProvider {
  return {
    name, model, capabilities: entry.capabilities,
    async complete(req: CompleteRequest) {
      const data = await postJson(`${entry.baseURL}/v1/chat/completions`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, {
        model, max_tokens: req.maxTokens,
        messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
      }, req.signal) as { choices?: { message?: { content?: string | null } }[] };
      return data.choices?.[0]?.message?.content ?? '';
    },
  };
}

// Zweites Protokoll: System-Prompt als eigenes Feld, Antwort als Liste von Inhaltsblöcken,
// Schlüssel in einem eigenen Header, max_tokens ist Pflicht.
function createMessagesApi({ name, model, entry, apiKey }: AdapterArgs): LlmProvider {
  return {
    name, model, capabilities: entry.capabilities,
    async complete(req: CompleteRequest) {
      const data = await postJson(`${entry.baseURL}/v1/messages`, { 'x-api-key': apiKey ?? '' }, {
        model, max_tokens: req.maxTokens ?? 1024, system: req.system,
        messages: [{ role: 'user', content: req.user }],
      }, req.signal) as { content?: { type: string; text?: string }[] };
      return (data.content ?? []).filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    },
  };
}

// ---- Demo -------------------------------------------------------------------------------

async function startMock() {
  const seen: { path: string; auth?: string; key?: string; model: string }[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, key: req.headers['x-api-key'] as string | undefined, model: body.model });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(req.url === '/v1/messages'
        ? { content: [{ type: 'text', text: `messages: ${body.system}` }] }
        : { choices: [{ message: { role: 'assistant', content: `chat: ${body.messages[0].content}` } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, seen, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  const parsed = parseRegistry(EXAMPLE_REGISTRY);
  assert.deepEqual(parsed.providers.cloud.capabilities.retryTimeoutsMs, DEFAULT_TIMEOUTS_MS, 'fehlende Timeouts → Standard');
  assert.ok(!JSON.stringify(EXAMPLE_REGISTRY).includes('sk-'), 'kein Schlüssel in der Registry');
  assert.throws(
    () => parseRegistry({ providers: { x: { label: 'X', adapter: 'soap', baseURL: 'kein-url', envVar: 'sk-geheim123', capabilities: { vision: true, jsonMode: true, contextBudget: 0 } } } }),
    /providers\.x\.adapter: .*; providers\.x\.baseURL: .*; providers\.x\.envVar: ist kein Variablenname.*; providers\.x\.capabilities\.contextBudget/,
  );
  // Kein beliebiges Geheimnis an einen beliebigen Server: nur *_API_KEY, nur https (außer lokal).
  const cloud = EXAMPLE_REGISTRY.providers.cloud;
  assert.throws(() => parseRegistry({ providers: { x: { ...cloud, envVar: 'DATABASE_URL' } } }), /envVar: ist kein Variablenname/);
  assert.throws(() => parseRegistry({ providers: { x: { ...cloud, baseURL: 'http://api.example.com' } } }), /baseURL: muss eine https-URL/);
  assert.throws(() => parseRegistry({ providers: { x: { ...cloud, baseURL: 'http://localhost.evil.example' } } }), /baseURL/);
  assert.ok(parseRegistry({ providers: { x: { ...cloud, baseURL: 'http://127.0.0.1:8089' } } }));

  assert.throws(() => parseRegistry({ providers: { x: null } }), /providers\.x: muss ein Objekt sein/);

  // Redirect darf den Schlüssel nicht mitnehmen: Server A leitet auf Server B (anderer Port) um, B darf nie angefragt werden.
  let hitsB = 0;
  const serverB = createServer((_req, res) => { hitsB++; res.end('{}'); });
  await new Promise<void>(resolve => serverB.listen(0, '127.0.0.1', resolve));
  const hostB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
  const serverA = createServer((_req, res) => { res.writeHead(307, { Location: `${hostB}/x` }); res.end(); });
  await new Promise<void>(resolve => serverA.listen(0, '127.0.0.1', resolve));
  try {
    const hostA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    const redirecting = createProvider(
      { registry: parseRegistry({ providers: { cloud: { ...EXAMPLE_REGISTRY.providers.cloud, baseURL: hostA } } }), settings: { llm: { filter: { provider: 'cloud', model: 'm' }, writer: { provider: 'cloud', model: 'm' }, extract: { provider: 'cloud', model: 'm' } } }, env: { CLOUD_API_KEY: 'GEHEIM' } },
      'writer',
    );
    await assert.rejects(redirecting.complete({ system: 'S', user: 'U' }));
    assert.equal(hitsB, 0, 'der Redirect wurde nicht verfolgt, Schlüssel nicht an Server B');
  } finally {
    serverA.close();
    serverB.close();
  }

  const mock = await startMock();
  try {
    // Die Demo biegt beide Einträge auf den Mock um; sonst ginge nichts nach außen als localhost.
    const registry = parseRegistry({ providers: {
      local: { ...EXAMPLE_REGISTRY.providers.local, baseURL: mock.host },
      cloud: { ...EXAMPLE_REGISTRY.providers.cloud, baseURL: mock.host },
    } });
    const settings: Settings = { llm: {
      filter: { provider: 'local', model: 'classifier' },
      writer: { provider: 'cloud', model: 'big-model' },
      extract: { provider: 'local', model: '' },
    } };
    const ctx: FactoryEnv = { registry, settings, env: { CLOUD_API_KEY: ' PLATZHALTER-SCHLUESSEL\n' } };

    const filter = createProvider(ctx, 'filter');
    assert.equal(await filter.complete({ system: 'S', user: 'U' }), 'chat: S');
    assert.deepEqual(filter.capabilities.retryTimeoutsMs, [300000, 600000]);
    assert.equal(mock.seen[0].auth, undefined, 'lokaler Dienst: kein Authorization-Header');

    const writer = createProvider(ctx, 'writer', { vision: true });
    assert.equal(await writer.complete({ system: 'S', user: 'U' }), 'messages: S');
    assert.deepEqual(mock.seen[1], { path: '/v1/messages', auth: undefined, key: 'PLATZHALTER-SCHLUESSEL', model: 'big-model' });

    // Jede Fehlkonfiguration sagt, was wo zu tun ist.
    assert.throws(() => createProvider(ctx, 'extract'), /kein Modell eingetragen.*llm\.extract\.model/);
    assert.throws(() => createProvider(ctx, 'filter', { vision: true }), /Lokaler Server kann keine Bilder lesen/);
    assert.throws(() => createProvider({ ...ctx, env: {} }, 'writer'), /fehlt CLOUD_API_KEY in \.env/);
    assert.throws(
      () => createProvider({ ...ctx, settings: { llm: { ...settings.llm, filter: { provider: 'lokal', model: 'm' } } } }, 'filter'),
      (err: unknown) => err instanceof LlmConfigError && err.provider === 'lokal' && /Eingetragen sind: cloud, local\./.test(err.message),
    );
    assert.equal(hasApiKey(ctx, 'cloud'), true);
    assert.equal(hasApiKey({ ...ctx, env: { CLOUD_API_KEY: '  ' } }, 'cloud'), false);
    assert.equal(hasApiKey({ ...ctx, env: {} }, 'local'), true, 'ohne envVar ist nichts nötig');
    console.log('ok: Registry als Konfiguration geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

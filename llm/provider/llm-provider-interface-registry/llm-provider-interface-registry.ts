/*
 * Neutrales LLM-Provider-Interface mit Registry und env-Auswahl
 *
 * Wozu:      Filter, Textgenerator und Benchmarks sollen nicht wissen, welches Backend läuft
 *            (llama.cpp, Ollama, ein gehosteter Dienst). Sie kennen nur ein Interface und ein
 *            neutrales Request. Ein Backend zu wechseln heißt dann: eine Datei schreiben, einen
 *            Eintrag in die Registry, eine Umgebungsvariable setzen.
 * Ablauf:    1. Interface definieren: Pflichtmethoden für alle, optionale für Fähigkeiten,
 *               die nicht jedes Backend hat.
 *            2. Jedes Backend übersetzt das neutrale Request in sein Wire-Format.
 *            3. Registry = Map von Name auf Provider.
 *            4. getProvider() liest den Namen aus der Umgebung; unbekannter Name wirft.
 *            5. Aufrufer prüfen optionale Methoden, bevor sie sie benutzen.
 * Herkunft:  eigenes Projekt (privat): lib/llm/types.ts, lib/llm/index.ts, lib/llm/llamacpp.ts
 * Braucht:   nichts; Node 22
 * Starten:   node llm-provider-interface-registry.ts
 * Geprüft:   ja, am 2026-11-16 mit node llm-provider-interface-registry.ts (und tsc --noEmit
 *            --strict) gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions und
 *            /v1/models antwortet; kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// ---- Interface (im Projekt: types.ts) ---------------------------------------------------

// Nichts Backend-Spezifisches: keine Threads, keine Kontextgröße, keine Template-Schalter.
export interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  json?: boolean;
  think?: boolean; // false unterdrückt verstecktes "Denken", wo das Backend es kann
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  // Überschreibt die Basis-URL des Backends. Hauptzweck: Tests zeigen auf einen Mock-Server.
  host?: string;
}

export interface ModelPair { filter: string; writer: string }
export interface CheckResult { ok: boolean; found: string[]; missing: string[] }

export interface LlmProvider {
  name: string;
  // Welche Modelle ein Lauf mit diesem Backend wirklich benutzt.
  resolveModels(): ModelPair;
  // Wirft NUR bei Netzwerkfehler und nicht-2xx. Ob die Antwort inhaltlich taugt und ob neu
  // generiert wird, entscheidet der Aufrufer: Das hängt vom Parser der jeweiligen Aufgabe ab.
  chat(req: ChatRequest): Promise<string>;
  // Vor einem Lauf: Backend erreichbar machen (ggf. starten) oder mit klarer Meldung werfen.
  ensureReady(host?: string): Promise<void>;
  // Health-Check ohne Wurf: Sind die gebrauchten Modelle da?
  check(host?: string): Promise<CheckResult>;
  // Für die Konsole: wie man ein fehlendes Modell beschafft (bei jedem Backend anders).
  missingHint(model: string): string;
  // Optionale Fähigkeiten als optionale Methoden, nicht als Methoden, die "nicht unterstützt"
  // werfen: So zeigt schon der Typ, dass der Aufrufer prüfen muss.
  unload?(model: string, host?: string): Promise<void>;
}

// ---- ein Backend (im Projekt: eine Datei pro Backend) -----------------------------------

function createOpenAiProvider(env: Record<string, string | undefined>): LlmProvider {
  const defaultHost = env.LLM_HOST ?? 'http://127.0.0.1:8089';
  const models = (): ModelPair => ({ filter: env.LLM_MODEL_FILTER ?? 'classifier', writer: env.LLM_MODEL_WRITER ?? 'writer-cpu' });
  return {
    name: 'openai',
    resolveModels: models,
    async chat(req) {
      const body: Record<string, unknown> = { model: req.model, messages: req.messages, stream: false };
      if (req.temperature !== undefined) body.temperature = req.temperature;
      if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
      if (req.json) body.response_format = { type: 'json_object' };
      // Hier wird das neutrale `think` zum Feld dieses Backends (llama.cpp-Schreibweise).
      if (req.think !== undefined) body.chat_template_kwargs = { enable_thinking: req.think };
      const res = await fetch(`${req.host ?? defaultHost}/v1/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: req.signal,
      });
      if (!res.ok) throw new Error(`/v1/chat/completions ${res.status}`);
      const data = await res.json() as { choices?: { message?: { content?: string | null } }[] };
      return data.choices?.[0]?.message?.content ?? '';
    },
    async ensureReady(host = defaultHost) {
      const up = await fetch(`${host}/v1/models`, { signal: AbortSignal.timeout(1500) }).then(r => r.ok, () => false);
      if (!up) throw new Error(`LLM-Server unter ${host} nicht erreichbar`);
    },
    async check(host = defaultHost) {
      const needed = [...new Set(Object.values(models()))];
      try {
        const data = await (await fetch(`${host}/v1/models`)).json() as { data: { id: string }[] };
        const found = data.data.map(m => m.id);
        const missing = needed.filter(n => !found.includes(n));
        return { ok: missing.length === 0, found, missing };
      } catch {
        return { ok: false, found: [], missing: needed };
      }
    },
    missingHint: model => `Preset [${model}] in der Modell-Konfiguration des Servers anlegen`,
    async unload(model, host = defaultHost) {
      await fetch(`${host}/models/unload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) }).catch(() => {});
    },
  };
}

// Zweites Backend ohne Server: antwortet aus dem Speicher. Zeigt, dass `unload` fehlen darf.
function createEchoProvider(): LlmProvider {
  return {
    name: 'echo',
    resolveModels: () => ({ filter: 'echo', writer: 'echo' }),
    chat: async req => `echo: ${req.messages.at(-1)?.content ?? ''}`,
    ensureReady: async () => {},
    check: async () => ({ ok: true, found: ['echo'], missing: [] }),
    missingHint: () => 'nichts zu holen',
  };
}

// ---- Registry (im Projekt: index.ts) ----------------------------------------------------

// Neues Backend = eine Fabrik oben + eine Zeile hier.
const PROVIDERS: Record<string, (env: Record<string, string | undefined>) => LlmProvider> = {
  openai: createOpenAiProvider,
  echo: createEchoProvider,
};

export function getProvider(env: Record<string, string | undefined> = process.env): LlmProvider {
  const name = env.LLM_PROVIDER ?? 'openai';
  // Object.hasOwn statt PROVIDERS[name]: sonst liefert "toString" oder "constructor" eine
  // geerbte Funktion statt eines Fehlers.
  if (!Object.hasOwn(PROVIDERS, name)) {
    // Laut scheitern. Ein stiller Rückfall auf den Standard hieße: Tippfehler in der env, und
    // der Lauf benutzt unbemerkt ein anderes Backend als gedacht.
    throw new Error(`Unbekannter LLM-Provider "${name}" (LLM_PROVIDER) — bekannt: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  return PROVIDERS[name](env);
}

// ---- ein Aufrufer -----------------------------------------------------------------------

// Kennt nur das Interface. Die Wiederholung bei unbrauchbarer Antwort liegt hier, nicht im Provider.
async function classify(llm: LlmProvider, text: string, host?: string): Promise<'yes' | 'no' | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = (await llm.chat({ host, model: llm.resolveModels().filter, messages: [{ role: 'user', content: `Antworte mit ja oder nein: ${text}` }], think: false, temperature: 0, maxTokens: 4 })).trim().toLowerCase();
    if (answer.startsWith('ja')) return 'yes';
    if (answer.startsWith('nein')) return 'no';
  }
  return null;
}

// ---- Demo -------------------------------------------------------------------------------

async function startMock(answers: string[]) {
  const bodies: Record<string, unknown>[] = [];
  const paths: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      paths.push(req.url ?? '');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') { res.end(JSON.stringify({ data: [{ id: 'classifier' }, { id: 'tiny' }] })); return; }
      if (req.url === '/models/unload') { res.end('{}'); return; }
      bodies.push(JSON.parse(raw));
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answers.shift() } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, bodies, paths, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  assert.throws(() => getProvider({ LLM_PROVIDER: 'opnai' }), /Unbekannter LLM-Provider "opnai" \(LLM_PROVIDER\) — bekannt: openai, echo/);
  assert.throws(() => getProvider({ LLM_PROVIDER: 'toString' }), /Unbekannter LLM-Provider/);
  assert.equal(getProvider({}).name, 'openai', 'Standard, wenn die Variable fehlt');

  const mock = await startMock(['Vielleicht', 'Ja.']);
  try {
    const llm = getProvider({ LLM_PROVIDER: 'openai', LLM_HOST: mock.host });
    await llm.ensureReady();
    assert.deepEqual(await llm.check(), { ok: false, found: ['classifier', 'tiny'], missing: ['writer-cpu'] });
    assert.match(llm.missingHint('writer-cpu'), /\[writer-cpu\]/);

    assert.equal(await classify(llm, 'Ist Wasser nass?'), 'yes', 'Aufrufer wiederholt nach unbrauchbarer Antwort');
    assert.equal(mock.bodies.length, 2);
    assert.deepEqual(mock.bodies[0].chat_template_kwargs, { enable_thinking: false }, 'neutrales think → Feld des Backends');
    assert.equal(mock.bodies[0].max_tokens, 4);

    // Optionale Fähigkeit: prüfen, dann benutzen.
    await llm.unload?.('classifier');
    assert.equal(mock.paths.at(-1), '/models/unload');

    // Anderes Backend, derselbe Aufrufer, keine Zeile geändert.
    const echo = getProvider({ LLM_PROVIDER: 'echo' });
    await echo.unload?.('echo'); // kein Fehler, einfach nichts
    assert.equal(echo.unload, undefined);
    assert.equal(await classify(echo, 'x'), null);

    // host im Request schlägt die Voreinstellung des Providers.
    const elsewhere = getProvider({ LLM_PROVIDER: 'openai', LLM_HOST: 'http://127.0.0.1:1' });
    await assert.rejects(elsewhere.ensureReady(), /nicht erreichbar/);
    const other = await startMock(['nein']);
    assert.equal(await classify(elsewhere, 'x', other.host), 'no');
    await other.close();
    console.log('ok: Provider-Interface und Registry geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

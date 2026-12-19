/*
 * Tool-Calling-Agent-Loop: Rechte im Code, ändernde Tools nur als Vorschlag
 *
 * Wozu:      Ein Chat-Modell darf nachschlagen, aber nichts verändern, ohne dass der Nutzer
 *            zustimmt. Die Rechte stehen im Code (Art des Tools), nicht im Prompt: Ein Prompt
 *            lässt sich überreden, eine if-Abfrage nicht.
 * Ablauf:    1. Verlauf + Tool-Beschreibungen ans Modell schicken.
 *            2. Antwort ohne Tool-Aufrufe → fertig, Text zurückgeben.
 *            3. Je Aufruf: Tool suchen, Argumente parsen (roher JSON-String, muss Objekt sein).
 *            4. Art "read" → sofort ausführen, Ergebnis (gekürzt) als role "tool" zurück.
 *            5. Art "change"/"external" → NICHT ausführen, sondern als Pending im PendingStore auf dem
 *               Server ablegen (an die Sitzung gebunden); das Modell bekommt "noch NICHT ausgeführt,
 *               wartet auf Bestätigung". Ändernde Tools MÜSSEN describe() haben (Typ erzwingt es).
 *            6. Ab 1 wiederholen, höchstens maxRounds Runden.
 *            7. Nach dem "Ja" des Nutzers: executePending(store, session, id) – die einzige Stelle,
 *               an der ändernde Tools laufen. Der Client schickt nur die id, Tool und Argumente
 *               kommen aus dem Store, jeder Vorschlag gilt genau einmal.
 * Herkunft:  eigenes Projekt (privat): lib/chat/agent.ts, lib/llm/types.ts, lib/llm/openai-compat.ts
 * Braucht:   LLM-Backend mit OpenAI-Tool-Calling (llama.cpp llama-server, vLLM, ...); Node 22
 * Starten:   node tool-calling-agent-loop-mit-bestaetigung.ts
 * Geprüft:   ja, am 2026-11-16 mit node tool-calling-agent-loop-mit-bestaetigung.ts (und tsc --noEmit
 *            --strict) gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions mit
 *            tool_calls antwortet; kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// ---- neutrale Typen ---------------------------------------------------------------------

interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
// arguments bleibt der rohe JSON-String des Modells: parsen und prüfen macht die Schleife.
interface ToolCall { id: string; name: string; arguments: string }
interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
}
interface ChatResult { text: string; toolCalls: ToolCall[] }
type ChatFn = (req: { messages: Message[]; tools: ToolSpec[] }) => Promise<ChatResult>;

export type ToolKind = 'read' | 'change' | 'external';

interface ToolBase {
  spec: ToolSpec;
  // Wirft bei falschen Argumenten; die Meldung geht ans Modell zurück.
  run(args: Record<string, unknown>): Promise<unknown>;
}
// Ändernde Tools brauchen describe(): Ein Satz in Klartext für die Bestätigungskarte. Ohne ihn sähe
// der Nutzer nur rohes JSON und bestätigte, was er nicht versteht.
export type ChatTool =
  | (ToolBase & { kind: 'read' })
  | (ToolBase & { kind: 'change' | 'external'; describe(args: Record<string, unknown>): string });

export interface Pending { id: string; tool: string; kind: ToolKind; args: Record<string, unknown>; summary: string }

// Vorschläge liegen auf dem Server, gebunden an die Sitzung, die sie erzeugt hat. Würde executePending
// ein Pending aus dem Request annehmen, könnte jeder Client beliebige Tool-Aufrufe "bestätigen".
// Hier eine Map im Speicher; im Projekt eine Tabelle oder Redis mit Ablaufzeit.
export class PendingStore {
  private items = new Map<string, { session: string; pending: Pending }>();
  add(session: string, entry: Omit<Pending, 'id'>): Pending {
    const pending = { id: randomUUID(), ...entry }; // nicht erratbar, kein Zähler
    this.items.set(pending.id, { session, pending });
    return pending;
  }
  // Holt UND entfernt: Ein bestätigter Vorschlag läuft genau einmal.
  take(session: string, id: string): Pending | undefined {
    const item = this.items.get(id);
    if (!item || item.session !== session) return undefined;
    this.items.delete(id);
    return item.pending;
  }
}

export interface Step { tool: string; status: 'ok' | 'error' | 'waiting'; detail: string }
export interface AgentTurn {
  reply: string;
  steps: Step[];
  pending: Pending[];
  // Alles, was in diesem Turn neu entstand. Der Aufrufer hängt es an SEINEN Verlauf: so bleibt
  // die Schleife zustandslos und ein abgebrochener Turn hinterlässt keinen halben Verlauf.
  messages: Message[];
}

// ---- Schleife ---------------------------------------------------------------------------

// Große Tool-Ergebnisse (Listen) fressen den Kontext; lieber gekürzt als abgeschnittener Prompt.
const MAX_RESULT_CHARS = 12_000;

function parseArgs(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw || '{}');
  // Modelle liefern gelegentlich "null", eine Zahl oder ein Array.
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Argumente sind kein JSON-Objekt');
  return parsed as Record<string, unknown>;
}

function asText(result: unknown): string {
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)} …(gekürzt)` : text;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runAgent(opts: {
  chat: ChatFn; system: string; history: Message[]; userText: string; tools: ChatTool[]; maxRounds?: number;
  store: PendingStore; session: string; // session = die Sitzungs-ID des angemeldeten Nutzers
}): Promise<AgentTurn> {
  const { chat, system, history, userText, tools, maxRounds = 6, store, session } = opts;
  const byName = new Map(tools.map(t => [t.spec.name, t]));
  const added: Message[] = [{ role: 'user', content: userText }];
  const steps: Step[] = [];
  const pending: Pending[] = [];

  async function handleCall(call: ToolCall): Promise<string> {
    try {
      const tool = byName.get(call.name);
      if (!tool) throw new Error(`Unbekanntes Tool "${call.name}"`);
      const args = parseArgs(call.arguments);
      if (tool.kind !== 'read') {
        const summary = tool.describe(args);
        pending.push(store.add(session, { tool: call.name, kind: tool.kind, args, summary }));
        steps.push({ tool: call.name, status: 'waiting', detail: summary });
        // So deutlich, weil das Modell sonst "hab ich erledigt" schreibt, bevor jemand zugestimmt hat.
        return JSON.stringify({ status: 'noch NICHT ausgeführt, wartet auf Bestätigung durch den Nutzer', vorschlag: summary });
      }
      const text = asText(await tool.run(args));
      steps.push({ tool: call.name, status: 'ok', detail: text.slice(0, 200) });
      return text;
    } catch (err) {
      // Fehler NICHT werfen: als Tool-Ergebnis kann das Modell sich korrigieren oder nachfragen.
      steps.push({ tool: call.name, status: 'error', detail: errorText(err) });
      return JSON.stringify({ fehler: errorText(err) });
    }
  }

  for (let round = 0; round < maxRounds; round++) {
    const result = await chat({ messages: [{ role: 'system', content: system }, ...history, ...added], tools: tools.map(t => t.spec) });
    if (result.toolCalls.length === 0) {
      added.push({ role: 'assistant', content: result.text });
      return { reply: result.text, steps, pending, messages: added };
    }
    // Die Assistenten-Nachricht MUSS ihre Aufrufe tragen, sonst passen die tool-Antworten zu nichts.
    added.push({ role: 'assistant', content: result.text, toolCalls: result.toolCalls });
    for (const call of result.toolCalls) {
      added.push({ role: 'tool', toolCallId: call.id, content: await handleCall(call) });
    }
  }
  // Rundenlimit: ein Modell, das immer wieder dasselbe Tool ruft, darf nicht endlos laufen.
  const reply = 'Ich drehe mich im Kreis und höre hier auf. Bitte anders formulieren.';
  added.push({ role: 'assistant', content: reply });
  return { reply, steps, pending, messages: added };
}

// Nach der Bestätigung: Der Client schickt nur die id. Tool und Argumente kommen aus dem Store,
// nie aus dem Request und nie neu vom Modell. Fremde Sitzung oder schon ausgeführt → abgelehnt.
export async function executePending(store: PendingStore, session: string, id: string, tools: ChatTool[]): Promise<{ ok: boolean; detail: string }> {
  const p = store.take(session, id);
  if (!p) return { ok: false, detail: 'Vorschlag unbekannt, abgelaufen oder schon ausgeführt' };
  const tool = tools.find(t => t.spec.name === p.tool);
  if (!tool) return { ok: false, detail: `Unbekanntes Tool "${p.tool}"` };
  try {
    return { ok: true, detail: asText(await tool.run(p.args)) };
  } catch (err) {
    return { ok: false, detail: errorText(err) };
  }
}

// ---- kleinster Client für OpenAI-Tool-Calling -------------------------------------------

function toWire(m: Message): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if (m.toolCalls?.length) {
    return { role: m.role, content: m.content, tool_calls: m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) };
  }
  return { role: m.role, content: m.content };
}

function openAiChat(host: string, model: string): ChatFn {
  return async ({ messages, tools }) => {
    const res = await fetch(`${host}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: false, temperature: 0.3,
        messages: messages.map(toWire),
        tools: tools.map(t => ({ type: 'function', function: t })),
        // llama.cpp: Bei aktivem "Denken" legen manche Modelle die Aufrufe in reasoning_content
        // statt in tool_calls ab. Für Tool-Runden deshalb Denken abschalten.
        chat_template_kwargs: { enable_thinking: false },
      }),
    });
    if (!res.ok) throw new Error(`/v1/chat/completions ${res.status}`);
    const data = await res.json() as { choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[] };
    const message = data.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? [])
      .filter(c => c.function?.name)
      // Manche Server lassen die id weg; ohne id lässt sich das Ergebnis nicht zuordnen.
      .map((c, i) => ({ id: c.id ?? `call-${i}`, name: c.function!.name!, arguments: c.function!.arguments ?? '{}' }));
    return { text: message?.content ?? '', toolCalls };
  };
}

// ---- Demo -------------------------------------------------------------------------------

type WireMessage = { content?: string | null; tool_calls?: unknown[] };

// Antwortet der Reihe nach mit den vorbereiteten Nachrichten und merkt sich die Anfragen.
async function startMock(replies: WireMessage[]) {
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...replies.shift() } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, bodies, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

const call = (id: string | undefined, name: string, args: string) => ({ id, type: 'function', function: { name, arguments: args } });

async function demo(): Promise<void> {
  const notes: string[] = ['Milch kaufen'];
  const tools: ChatTool[] = [
    { kind: 'read', spec: { name: 'list_notes', description: 'Alle Notizen', parameters: { type: 'object', properties: {} } }, run: async () => notes },
    {
      kind: 'change',
      spec: { name: 'add_note', description: 'Notiz anlegen', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      describe: a => `Notiz anlegen: „${String(a.text)}“`,
      run: async a => {
        if (typeof a.text !== 'string' || !a.text) throw new Error('text fehlt');
        notes.push(a.text);
        return { ok: true };
      },
    },
  ];

  const mock = await startMock([
    // Runde 1: lesen (ohne id), ändern, kaputte Argumente, unbekanntes Tool
    { content: '', tool_calls: [call(undefined, 'list_notes', '{}'), call('c2', 'add_note', '{"text":"Brot"}'), call('c3', 'add_note', '[1]'), call('c4', 'delete_all', '{}')] },
    { content: 'Ich habe dir „Brot“ zum Bestätigen hingelegt.' },
    // zweiter Turn: Modell hört nicht auf zu rufen
    ...Array.from({ length: 2 }, () => ({ content: '', tool_calls: [call('x', 'list_notes', '{}')] })),
  ]);
  try {
    const chat = openAiChat(mock.host, 'demo-model');
    const history: Message[] = [];
    const store = new PendingStore();
    const session = 'sitzung-mia';
    const turn = await runAgent({ chat, system: 'Du bist ein Notiz-Helfer.', history, userText: 'Merk dir Brot', tools, store, session });
    history.push(...turn.messages);

    assert.deepEqual(turn.steps.map(s => s.status), ['ok', 'waiting', 'error', 'error']);
    assert.deepEqual(notes, ['Milch kaufen'], 'ändernde Tools laufen nicht in der Schleife');
    assert.equal(turn.pending.length, 1);
    assert.equal(turn.pending[0].summary, 'Notiz anlegen: „Brot“');

    // Was das Modell in Runde 2 zu sehen bekam:
    const toolResults = mock.bodies[1].messages.filter(m => m.role === 'tool').map(m => m.content);
    assert.equal(toolResults[0], '["Milch kaufen"]');
    assert.match(toolResults[1], /noch NICHT ausgeführt/);
    assert.match(toolResults[2], /kein JSON-Objekt/);
    assert.match(toolResults[3], /Unbekanntes Tool/);
    assert.equal(turn.messages.length, 1 + 1 + 4 + 1, 'User, Assistent mit Aufrufen, 4 Ergebnisse, Antwort');

    // Erst die Bestätigung führt aus.
    const { id } = turn.pending[0];
    assert.equal((await executePending(store, 'sitzung-fremd', id, tools)).ok, false, 'fremde Sitzung');
    assert.deepEqual(await executePending(store, session, id, tools), { ok: true, detail: '{"ok":true}' });
    assert.deepEqual(notes, ['Milch kaufen', 'Brot']);
    assert.equal((await executePending(store, session, id, tools)).ok, false, 'nur einmal');
    assert.deepEqual(notes, ['Milch kaufen', 'Brot']);

    const loop = await runAgent({ chat, system: 'Du bist ein Notiz-Helfer.', history, userText: 'Und jetzt?', tools, maxRounds: 2, store, session });
    assert.match(loop.reply, /im Kreis/);
    console.log('ok: Agent-Schleife geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

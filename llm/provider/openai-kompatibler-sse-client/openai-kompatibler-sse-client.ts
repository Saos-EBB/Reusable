/*
 * Client für OpenAI-kompatible Chat-APIs mit SSE-Streaming und Tool-Calls
 *
 * Wozu:      Viele Server sprechen dasselbe Format (POST /v1/chat/completions): llama.cpp,
 *            vLLM, gehostete Anbieter. Ein kleiner Client ohne SDK reicht: neutrales Request
 *            rein, fertiger Text (oder Tool-Aufrufe) raus. Streaming ist dabei nur ein
 *            Transportdetail, der Aufrufer bekommt in beiden Fällen den ganzen Text.
 * Ablauf:    1. Body aus dem neutralen Request bauen; backend-eigene Felder über extraBody.
 *            2. POST; bei nicht-2xx mit Status und Anfang des Fehlertexts werfen.
 *            3. Ohne Stream: choices[0].message.content.
 *            4. Mit Stream: Bytes dekodieren, in Zeilen schneiden (Puffer über Chunk-Grenzen),
 *               "data:"-Zeilen parsen, delta.content anhängen, bis [DONE] bzw. Stream-Ende.
 *            5. Tool-Runden: Verlauf ins Wire-Format übersetzen (tool_calls, tool_call_id) und
 *               die Aufrufe der Antwort zurück ins neutrale Format.
 * Herkunft:  eigenes Projekt (privat): lib/llm/openai-compat.ts, lib/llm/types.ts, lib/llm/llamacpp.ts
 *            (thinkKwargs)
 * Braucht:   Node 22 (fetch, Web Streams); ein OpenAI-kompatibler Server
 * Starten:   node openai-kompatibler-sse-client.ts
 * Geprüft:   ja, am 2026-11-16 mit node openai-kompatibler-sse-client.ts (und tsc --noEmit
 *            --strict) gegen einen In-Process-HTTP-Server, der /v1/chat/completions als JSON und
 *            als SSE-Stream beantwortet; kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// ---- neutrales Format -------------------------------------------------------------------

export interface ChatRequest {
  model: string;
  messages: { role: string; content: string }[];
  stream?: boolean;
  json?: boolean; // Antwort als JSON-Objekt erzwingen
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
export interface ToolCall { id: string; name: string; arguments: string } // arguments: roher JSON-String
export interface ToolChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; toolCalls?: ToolCall[]; toolCallId?: string }
export interface ToolChatRequest extends Omit<ChatRequest, 'messages' | 'json' | 'stream'> { messages: ToolChatMessage[]; tools: ToolSpec[] }

// ---- SSE --------------------------------------------------------------------------------

interface Delta {
  choices?: { delta?: { content?: string | null } }[];
  error?: { message?: string } | string;
}

export async function readSseContent(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';

  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    // Alles ohne "data:" überspringen: Kommentare (": ping" als Lebenszeichen), "event:", Leerzeilen.
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') return;
    const chunk = JSON.parse(payload) as Delta;
    // Der Status war schon 200, als der Fehler passierte (z. B. Kontext übergelaufen): Server
    // melden das dann als Event mitten im Stream. Ignoriert man es, sieht es aus wie ein
    // kurzer, aber gültiger Text.
    if (chunk.error) {
      const msg = typeof chunk.error === 'string' ? chunk.error : chunk.error.message;
      throw new Error(`Stream-Fehler: ${msg ?? 'unbekannt'}`);
    }
    // Nur delta.content. reasoning_content (versteckter Denkanteil mancher Modelle) kommt in
    // einem eigenen Feld und gehört nicht in die Antwort.
    content += chunk.choices?.[0]?.delta?.content ?? '';
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // {stream:true}: Ein Netzwerk-Chunk kann mitten in einem Mehrbyte-Zeichen enden. Der
    // Decoder hält die angefangenen Bytes zurück, statt ein Ersatzzeichen auszugeben.
    buffer += decoder.decode(value, { stream: true });
    // Nur vollständige Zeilen verarbeiten; ein Chunk endet auch mitten in einer JSON-Zeile.
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      consumeLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  buffer += decoder.decode(); // zurückgehaltene Bytes abholen
  if (buffer.trim()) consumeLine(buffer); // letzte Zeile ohne Zeilenumbruch
  return content;
}

// ---- Chat -------------------------------------------------------------------------------

// Kontextgröße und Threads fehlen absichtlich: Bei diesen Servern sind das Startparameter
// des Modells, nicht Teil des Requests.
export function buildBody(req: ChatRequest, extraBody: Record<string, unknown> = {}): Record<string, unknown> {
  const { model, messages, stream = false, json, temperature, maxTokens } = req;
  const body: Record<string, unknown> = { model, messages, stream, ...extraBody };
  // Nur setzen, was gesetzt wurde: ein mitgeschicktes `null` lehnen manche Server ab.
  if (temperature !== undefined) body.temperature = temperature;
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (json) body.response_format = { type: 'json_object' };
  return body;
}

async function post(host: string, body: Record<string, unknown>, signal: AbortSignal | undefined, headers: Record<string, string>): Promise<Response> {
  const res = await fetch(`${host}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`/v1/chat/completions ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  return res;
}

// Wirft bei Netzwerkfehler und nicht-2xx. Wiederholen ist Sache des Aufrufers: Nur er weiß,
// ob eine Antwort inhaltlich brauchbar war.
//
// Wann stream: true? Bei langsamen (lokalen) Modellen immer. Ohne Stream kommen die HTTP-Header
// erst nach der ganzen Generierung, und Nodes fetch (undici) bricht nach seinem headersTimeout
// (Standard 5 Minuten) ab, egal welches eigene Signal man mitgibt.
//
// extraBody: Felder, die nur ein Backend kennt, z. B. bei llama.cpp
//   { chat_template_kwargs: { enable_thinking: false } }
// headers: z. B. { Authorization: `Bearer ${apiKey}` } bei gehosteten Anbietern.
export async function openAiChat(host: string, req: ChatRequest, extraBody?: Record<string, unknown>, headers: Record<string, string> = {}): Promise<string> {
  const res = await post(host, buildBody(req, extraBody), req.signal, headers);
  if (req.stream) return readSseContent(res);
  const data = await res.json() as { choices?: { message?: { content?: string | null } }[] };
  return data.choices?.[0]?.message?.content ?? ''; // content ist null, wenn nur Tool-Aufrufe kamen
}

// ---- Tool-Calling -----------------------------------------------------------------------

function toWireMessage(m: ToolChatMessage): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if (m.toolCalls?.length) {
    return {
      role: m.role,
      content: m.content,
      tool_calls: m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })),
    };
  }
  return { role: m.role, content: m.content };
}

interface WireToolCall { id?: string; function?: { name?: string; arguments?: string } }

// Ohne Streaming: Im Stream kämen die Argumente eines Aufrufs in Bruchstücken, die man pro
// Index zusammensetzen müsste. Ein Chat-Turn kann auf die fertige Antwort warten.
export async function openAiChatTools(host: string, req: ToolChatRequest, extraBody: Record<string, unknown> = {}): Promise<{ text: string; toolCalls: ToolCall[] }> {
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages.map(toWireMessage),
    tools: req.tools.map(t => ({ type: 'function', function: t })),
    stream: false,
    ...extraBody,
  };
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
  const res = await post(host, body, req.signal, {});
  const data = await res.json() as { choices?: { message?: { content?: string | null; tool_calls?: WireToolCall[] } }[] };
  const message = data.choices?.[0]?.message;
  const toolCalls = (message?.tool_calls ?? [])
    .filter(c => c.function?.name)
    // Nicht jeder Server vergibt ids. Ohne id lässt sich das Ergebnis dem Aufruf nicht zuordnen.
    .map((c, i) => ({ id: c.id ?? `call-${i}`, name: c.function!.name!, arguments: c.function!.arguments ?? '{}' }));
  return { text: message?.content ?? '', toolCalls };
}

// ---- Demo -------------------------------------------------------------------------------

type Scenario = 'text' | 'stream' | 'stream-error' | 'tools' | 'http-error';

async function startMock() {
  const bodies: Record<string, unknown>[] = [];
  const auth: (string | undefined)[] = [];
  let scenario: Scenario = 'text';
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', async () => {
      bodies.push(JSON.parse(raw));
      auth.push(req.headers.authorization);
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (scenario === 'http-error') return json(400, { error: { message: 'context size exceeded' } });
      if (scenario === 'text') return json(200, { choices: [{ message: { role: 'assistant', content: 'Hallo.' } }] });
      if (scenario === 'tools') {
        return json(200, { choices: [{ message: { role: 'assistant', content: null, tool_calls: [
          { type: 'function', function: { name: 'lookup', arguments: '{"q":"wetter"}' } }, // ohne id
          { id: 'abc', type: 'function', function: { name: 'lookup' } }, // ohne arguments
          { id: 'leer', type: 'function', function: {} }, // ohne Namen: unbrauchbar
        ] } }] });
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const event = (delta: Record<string, unknown>) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
      const sse = scenario === 'stream-error'
        ? event({ content: 'Anfang' }) + `data: ${JSON.stringify({ error: { message: 'slot unavailable' } })}\n\n`
        : ': ping\n\n' + event({ role: 'assistant' }) + event({ reasoning_content: 'geheimes Grübeln' })
          + event({ content: 'Grüße ' }) + 'event: note\n' + event({ content: 'aus Köln 🚀' }) + event({ content: null }) + 'data: [DONE]';
      // In 5-Byte-Stücken senden: trennt Zeilen und Mehrbyte-Zeichen (ü, ö, 🚀) mittendurch.
      const bytes = Buffer.from(sse);
      for (let i = 0; i < bytes.length; i += 5) {
        res.write(bytes.subarray(i, i + 5));
        await new Promise(r => setImmediate(r));
      }
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, bodies, auth, set: (s: Scenario) => { scenario = s; }, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  assert.deepEqual(buildBody({ model: 'm', messages: [], json: true, maxTokens: 4 }, { chat_template_kwargs: { enable_thinking: false } }), {
    model: 'm', messages: [], stream: false, chat_template_kwargs: { enable_thinking: false }, max_tokens: 4, response_format: { type: 'json_object' },
  });

  const mock = await startMock();
  const messages = [{ role: 'user', content: 'Sag hallo' }];
  try {
    assert.equal(await openAiChat(mock.host, { model: 'demo', messages, temperature: 0 }, undefined, { Authorization: 'Bearer PLATZHALTER' }), 'Hallo.');
    assert.equal(mock.auth[0], 'Bearer PLATZHALTER');
    assert.equal(mock.bodies[0].temperature, 0);
    assert.ok(!('max_tokens' in mock.bodies[0]), 'ungesetzte Felder fehlen im Body');

    mock.set('stream');
    assert.equal(await openAiChat(mock.host, { model: 'demo', messages, stream: true }), 'Grüße aus Köln 🚀', 'zerstückelte Zeilen und Zeichen korrekt zusammengesetzt, Denkanteil draußen');
    assert.equal(mock.bodies[1].stream, true);

    mock.set('stream-error');
    await assert.rejects(openAiChat(mock.host, { model: 'demo', messages, stream: true }), /Stream-Fehler: slot unavailable/);

    mock.set('http-error');
    await assert.rejects(openAiChat(mock.host, { model: 'demo', messages }), /\/v1\/chat\/completions 400: .*context size exceeded/);

    mock.set('tools');
    const result = await openAiChatTools(mock.host, {
      model: 'demo',
      tools: [{ name: 'lookup', description: 'Nachschlagen', parameters: { type: 'object', properties: { q: { type: 'string' } } } }],
      messages: [
        { role: 'user', content: 'Wetter?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'lookup', arguments: '{"q":"wetter"}' }] },
        { role: 'tool', toolCallId: 'c1', content: 'sonnig' },
      ],
    }, { chat_template_kwargs: { enable_thinking: false } });
    assert.deepEqual(result, { text: '', toolCalls: [{ id: 'call-0', name: 'lookup', arguments: '{"q":"wetter"}' }, { id: 'abc', name: 'lookup', arguments: '{}' }] });
    const sent = mock.bodies.at(-1) as { messages: Record<string, unknown>[]; tools: { type: string; function: { name: string } }[] };
    assert.deepEqual(sent.messages[1].tool_calls, [{ id: 'c1', type: 'function', function: { name: 'lookup', arguments: '{"q":"wetter"}' } }]);
    assert.deepEqual(sent.messages[2], { role: 'tool', tool_call_id: 'c1', content: 'sonnig' });
    assert.equal(sent.tools[0].function.name, 'lookup');
    console.log('ok: OpenAI-kompatibler Client geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

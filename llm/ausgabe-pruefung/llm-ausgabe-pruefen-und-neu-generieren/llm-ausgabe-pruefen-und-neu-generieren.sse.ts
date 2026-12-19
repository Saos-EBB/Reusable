/*
 * LLM-Text hart validieren und gestuft neu generieren
 * (Variante: OpenAI-kompatibler SSE-Stream, z. B. llama.cpp, mit Timeout-Plan und Stop-Signal)
 *
 * Wozu:      Verbote im Prompt reichen nicht: Im Ursprungsprojekt stand eine ausdrücklich
 *            verbotene Floskel in 107 von 110 erzeugten Texten. Deshalb wird jede Antwort nach
 *            der Generierung mit harten Regeln geprüft und bei Verstoß neu erzeugt.
 * Ablauf:    1. Pro Versuch ein eigener Timeout aus einer Liste (Index = Versuch).
 *            2. Timeout und Stop-Knopf mit AbortSignal.any zu EINEM Signal bündeln.
 *            3. Mit stream: true anfragen und den SSE-Stream zu Text zusammensetzen.
 *            4. Prüfen: Absatzzahl, Floskel-Regexe, verbotene Mengenangaben, Pflichtbegriffe.
 *            5. Verstoß oder Netzfehler → nächster Versuch. Stop → sofort Schluss.
 *            6. Kein Versuch besteht → überspringen und den letzten Grund protokollieren.
 * Herkunft:  eigenes Projekt (privat): lib/anschreiben.ts (parseAnschreibenResponse, generateAnschreiben),
 *            lib/llm/openai-compat.ts (readSseContent)
 * Braucht:   OpenAI-kompatibler Server (llama.cpp llama-server, vLLM, ...); Node ≥ 20.3
 * Starten:   node llm-ausgabe-pruefen-und-neu-generieren.sse.ts
 * Geprüft:   ja, am 2026-11-16 mit node llm-ausgabe-pruefen-und-neu-generieren.sse.ts (und tsc
 *            --noEmit --strict) gegen einen In-Process-HTTP-Server, der /v1/chat/completions
 *            als SSE-Stream beantwortet; kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// ---- Prüfung ----------------------------------------------------------------------------

// Was der Prompt als abgedroschen verbietet, wird hier noch einmal hart geprüft.
const PHRASES: RegExp[] = [/\bhiermit bewerbe\b/i, /\bfreue mich (sehr )?(darauf|auf)\b/i, /\bTeamfähigkeit\b/i];
// Mengenangaben aus dem Lebenslauf wirken im Fließtext prahlerisch.
const QUANTITY = /\d[\d.,]*\s*(m²|Quadratmeter|Kunden)/i;
const PARAGRAPHS = 3;

// Wirft bei einem Regelverstoß (→ neu generieren).
export function validateLetter(raw: string, required: string[] = []): string {
  const trimmed = raw.trim();
  let paragraphs = trimmed.split(/\n\s*\n/).filter(p => p.trim());
  // Nicht strenger prüfen als nötig, wenn ein Neuversuch 30 s und mehr kostet: Manche Modelle
  // trennen Absätze nur mit einem einfachen Zeilenumbruch. Drei Zeilen sind dann drei Absätze.
  const lines = trimmed.split('\n').filter(l => l.trim());
  if (paragraphs.length !== PARAGRAPHS && lines.length === PARAGRAPHS) paragraphs = lines;
  if (paragraphs.length !== PARAGRAPHS) throw new Error(`Absatz-Anzahl ist ${paragraphs.length}, erwartet ${PARAGRAPHS}`);
  const text = paragraphs.map(p => p.trim()).join('\n\n');

  const phrase = PHRASES.find(p => p.test(text));
  if (phrase) throw new Error(`Floskel gefunden: "${phrase.exec(text)![0]}"`);
  const quantity = QUANTITY.exec(text);
  if (quantity) throw new Error(`Mengenangabe gefunden: "${quantity[0]}"`);
  const missing = required.filter(word => !text.toLowerCase().includes(word.toLowerCase()));
  if (missing.length) throw new Error(`Pflichtbegriffe fehlen: ${missing.join(', ')}`);
  return text;
}

// ---- SSE lesen --------------------------------------------------------------------------

async function readSseContent(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return; // Kommentare, leere Zeilen
    const payload = trimmed.slice('data:'.length).trim();
    if (!payload || payload === '[DONE]') return;
    const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string | null } }[] };
    content += chunk.choices?.[0]?.delta?.content ?? '';
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // {stream:true}: ein Umlaut kann über zwei Netzwerk-Chunks verteilt sein.
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      consumeLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer);
  return content;
}

// ---- Schleife ---------------------------------------------------------------------------

export interface GenerateResult { text: string | null; attempts: number; skippedBecause?: string }

export async function generateValidated(opts: {
  host: string;
  prompt: string;
  required?: string[];
  timeoutsMs: number[]; // Länge = Anzahl Versuche
  signal?: AbortSignal; // Stop-Knopf
  log?: (line: string) => void;
}): Promise<GenerateResult> {
  const { host, prompt, required, timeoutsMs, signal, log = () => {} } = opts;
  let lastError = '';
  let attempts = 0;

  for (const timeoutMs of timeoutsMs) {
    if (signal?.aborted) { lastError = 'Abgebrochen'; break; }
    attempts++;
    const timeout = AbortSignal.timeout(timeoutMs);
    let raw: string;
    try {
      const res = await fetch(`${host}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // stream: true ist hier ein Transportdetail: Der Server schickt die HTTP-Header sofort
        // statt erst nach der ganzen Generierung. Ohne das reißt bei langsamen Modellen der
        // headersTimeout von Nodes fetch (undici), lange bevor der eigene Timeout greift.
        body: JSON.stringify({ model: 'demo-model', stream: true, messages: [{ role: 'user', content: prompt }] }),
        // Zwei unabhängige Gründe, denselben Aufruf abzubrechen, in einem Signal.
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      if (!res.ok) throw new Error(`/v1/chat/completions ${res.status}`);
      raw = await readSseContent(res);
    } catch (err) {
      lastError = signal?.aborted ? 'Abgebrochen' : timeout.aborted ? `Timeout nach ${timeoutMs} ms` : err instanceof Error ? err.message : String(err);
      log(`Versuch ${attempts}/${timeoutsMs.length}: ${lastError}`);
      continue; // der Kopf der Schleife beendet den Lauf, falls der Nutzer gestoppt hat
    }
    try {
      return { text: validateLetter(raw, required), attempts };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      log(`Versuch ${attempts}/${timeoutsMs.length}: ${lastError}`);
    }
  }
  // Nicht werfen: In einem Stapellauf soll EIN hartnäckiger Fall die anderen nicht stoppen.
  // Der Grund gehört in ein Protokoll, sonst sucht man später, warum ein Text fehlt.
  // Speichert man danach einen Status, dann nur dieses eine Feld auf den aktuellen Stand
  // schreiben (update statt save): Die Generierung dauert Minuten, in denen jemand denselben
  // Datensatz geändert haben kann.
  return { text: null, attempts, skippedBecause: lastError };
}

// ---- Demo -------------------------------------------------------------------------------

type Reply = { text: string; delayMs?: number };

async function startMock(replies: Reply[]) {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const reply = replies.shift() ?? { text: '' };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); // Header sofort
      const timer = setTimeout(() => {
        // In kleine Stücke teilen, damit der Zeilenpuffer etwas zu tun hat.
        for (const part of reply.text.match(/[\s\S]{1,7}/g) ?? []) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      }, reply.delayMs ?? 0);
      res.on('close', () => clearTimeout(timer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

const GOOD = 'Ihre Stelle passt zu meiner Arbeit mit TypeScript.\nIch habe Werkzeuge für Prüfläufe gebaut.\nGern zeige ich das im Gespräch.';

async function demo(): Promise<void> {
  assert.equal(validateLetter(GOOD).split('\n\n').length, 3, 'einfache Umbrüche zählen als Absätze');
  assert.throws(() => validateLetter('Nur ein Block.'), /Absatz-Anzahl ist 1/);
  assert.throws(() => validateLetter('A\n\nIch betreute 500 Kunden.\n\nC'), /Mengenangabe gefunden: "500 Kunden"/);

  // 1) Floskel, dann Pflichtbegriff fehlt, dann gut.
  const log: string[] = [];
  let mock = await startMock([
    { text: 'Hiermit bewerbe ich mich.\n\nZweiter Absatz.\n\nDritter Absatz.' },
    { text: 'Erster Absatz.\n\nZweiter Absatz.\n\nDritter Absatz.' },
    { text: GOOD },
  ]);
  let result = await generateValidated({ host: mock.host, prompt: 'Schreibe drei Absätze.', required: ['TypeScript'], timeoutsMs: [2000, 2000, 2000], log: l => log.push(l) });
  assert.equal(result.attempts, 3);
  assert.match(result.text ?? '', /TypeScript\.\n\nIch habe/);
  assert.match(log[0], /Floskel gefunden: "Hiermit bewerbe"/);
  assert.match(log[1], /Pflichtbegriffe fehlen: TypeScript/);
  await mock.close();

  // 2) Jeder Versuch läuft in seinen Timeout → übersprungen, mit Grund.
  mock = await startMock([{ text: GOOD, delayMs: 500 }, { text: GOOD, delayMs: 500 }]);
  result = await generateValidated({ host: mock.host, prompt: 'x', timeoutsMs: [60, 80] });
  assert.deepEqual(result, { text: null, attempts: 2, skippedBecause: 'Timeout nach 80 ms' });
  await mock.close();

  // 3) Stop-Knopf während des ersten Versuchs → kein zweiter Versuch.
  mock = await startMock([{ text: GOOD, delayMs: 5000 }, { text: GOOD }]);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  result = await generateValidated({ host: mock.host, prompt: 'x', timeoutsMs: [10_000, 10_000], signal: stop.signal });
  assert.deepEqual(result, { text: null, attempts: 1, skippedBecause: 'Abgebrochen' });
  await mock.close();
  console.log('ok: Validierung mit Neu-Generierung (SSE) geprüft');
}

demo().catch(err => { console.error(err); process.exit(1); });

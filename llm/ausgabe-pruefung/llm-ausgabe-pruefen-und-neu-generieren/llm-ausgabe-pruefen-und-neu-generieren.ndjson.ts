/*
 * LLM-Text hart validieren und gestuft neu generieren
 * (Variante: Ollama-NDJSON-Stream mit Retry-Stufen)
 *
 * Wozu:      Ein lokales Modell liefert manchmal Text, der formale Regeln bricht, oder es
 *            läuft in einen Timeout, weil der Rechner nebenbei ausgelastet ist. Die Antwort wird
 *            geprüft und bis zu zweimal neu erzeugt; jede Stufe hat eigene Einstellungen, die
 *            letzte läuft schonender (weniger Threads) und darf dafür länger brauchen.
 * Ablauf:    1. Stufen als Array: Index = Versuch, Eintrag = { numThread, timeoutMs }.
 *            2. POST /api/chat mit stream: true und options.num_thread der Stufe.
 *            3. NDJSON zeilenweise lesen (ein JSON-Objekt pro Zeile), message.content anhängen.
 *            4. Text prüfen; Verstoß oder Timeout → nächste Stufe.
 *            5. Keine Stufe besteht → überspringen, Grund in eine Logdatei schreiben.
 * Herkunft:  eigenes Projekt (privat): tools/scrape-to-mail/lib/anschreiben.ts (readNdjsonContent, RETRY_CONFIG,
 *            generateAnschreiben)
 * Braucht:   Ollama (lokal, /api/chat); Node 22
 * Starten:   node llm-ausgabe-pruefen-und-neu-generieren.ndjson.ts
 * Geprüft:   ja, am 2026-11-16 mit node llm-ausgabe-pruefen-und-neu-generieren.ndjson.ts (und tsc
 *            --noEmit --strict) gegen einen In-Process-HTTP-Server, der Ollamas /api/chat als
 *            NDJSON-Stream nachbildet; kein echtes Ollama
 */
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- NDJSON lesen -----------------------------------------------------------------------

// Unterschied zu SSE: kein "data:"-Präfix und kein [DONE]; jede Zeile ist ein vollständiges
// JSON-Objekt, das letzte trägt done: true.
export async function readNdjsonContent(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const chunk = JSON.parse(trimmed) as { message?: { content?: string } };
    content += chunk.message?.content ?? '';
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }); // Mehrbyte-Zeichen über Chunk-Grenzen
    // Nur VOLLSTÄNDIGE Zeilen parsen; der angefangene Rest bleibt im Puffer. Ein Netzwerk-Chunk
    // endet beliebig mitten in einem JSON-Objekt.
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      consumeLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  // Im Original fehlte dieser abschließende decode(): Bytes, die der Decoder noch zurückhält,
  // gingen verloren. Danach den Restpuffer verarbeiten (letzte Zeile ohne Zeilenumbruch).
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer);
  return content;
}

// ---- Prüfung ----------------------------------------------------------------------------

// null = unbrauchbar und nicht zu retten; throw = Regelverstoß, ein neuer Versuch lohnt sich.
export function validateText(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 20) return null;
  if (/[[\]]/.test(trimmed)) return null; // "[Firmenname]": Platzhalter nicht ersetzt
  const paragraphs = trimmed.split(/\n\s*\n/).filter(p => p.trim());
  if (paragraphs.length !== 3) throw new Error(`Absatz-Anzahl ist ${paragraphs.length}, erwartet 3`);
  const banned = /\b(motiviert|begeistert|leidenschaftlich)\b/i.exec(trimmed);
  if (banned) throw new Error(`Verbotswort gefunden: "${banned[0]}"`);
  return trimmed;
}

// ---- Stufen -----------------------------------------------------------------------------

export interface Stage { numThread: number; timeoutMs: number }

// Ein Eintrag pro Versuch. Die Länge des Arrays IST die Zahl der Versuche: so können
// "maximale Wiederholungen" und "Einstellungen pro Versuch" nicht auseinanderlaufen.
export const STAGES: Stage[] = [
  { numThread: 6, timeoutMs: 600_000 },
  { numThread: 6, timeoutMs: 600_000 },
  { numThread: 4, timeoutMs: 1_000_000 }, // letzter Versuch: weniger Last, mehr Geduld
];

export async function generate(opts: { host: string; prompt: string; stages?: Stage[]; logPath: string; id: string }): Promise<string | null> {
  const { host, prompt, stages = STAGES, logPath, id } = opts;
  let lastError = '';
  for (const [attempt, { numThread, timeoutMs }] of stages.entries()) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raw: string;
    try {
      const res = await fetch(`${host}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        // stream: true, damit die HTTP-Header sofort kommen (sonst greift der headersTimeout von
        // Nodes fetch, bevor ein langsames Modell fertig ist).
        body: JSON.stringify({ model: 'demo-model', stream: true, options: { num_thread: numThread }, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
      raw = await readNdjsonContent(res);
    } catch (err) {
      lastError = controller.signal.aborted ? `Timeout nach ${timeoutMs} ms (${numThread} Threads)` : err instanceof Error ? err.message : String(err);
      continue;
    } finally {
      clearTimeout(timer); // sonst hält der Timer den Prozess bis zu 16 Minuten am Leben
    }
    try {
      const text = validateText(raw);
      if (text) return text;
      lastError = 'Antwort unbrauchbar (zu kurz oder Platzhalter)';
      break; // hier hilft Würfeln selten, eher stimmt der Prompt nicht
    } catch (err) {
      lastError = `Versuch ${attempt + 1}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  // Übersprungene Fälle mit Grund festhalten; ein Stapellauf über Nacht hat keinen Zuschauer.
  appendFileSync(logPath, `- Skip ${new Date().toISOString().slice(0, 16)}: ${id}: ${lastError}\n`);
  return null;
}

// ---- Demo -------------------------------------------------------------------------------

type Reply = { text: string; delayMs?: number };

async function startMock(replies: Reply[]) {
  const threads: number[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      threads.push(JSON.parse(raw).options.num_thread);
      const reply = replies.shift() ?? { text: '' };
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const timer = setTimeout(() => {
        const lines = (reply.text.match(/[\s\S]{1,9}/g) ?? []).map(part => JSON.stringify({ message: { content: part }, done: false }));
        const body = Buffer.from([...lines, JSON.stringify({ message: { content: '' }, done: true })].join('\n')); // ohne Schluss-\n
        // Absichtlich an krummen Stellen teilen: mitten in Zeilen und mitten in Umlauten.
        for (let i = 0; i < body.length; i += 13) res.write(body.subarray(i, i + 13));
        res.end();
      }, reply.delayMs ?? 0);
      res.on('close', () => clearTimeout(timer));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, threads, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

const GOOD = 'Die Stelle passt, weil ich Prüfläufe für Größen baue.\n\nZwei Projekte belegen das.\n\nGern erkläre ich die Details persönlich.';

async function demo(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'ndjson-demo-'));
  const logPath = join(dir, 'skips.md');
  const fast: Stage[] = [{ numThread: 6, timeoutMs: 80 }, { numThread: 6, timeoutMs: 2000 }, { numThread: 4, timeoutMs: 2000 }];
  try {
    // 1) Timeout, dann Verbotswort, dann gut: die dritte Stufe läuft mit weniger Threads.
    let mock = await startMock([{ text: GOOD, delayMs: 400 }, { text: 'Ich bin motiviert.\n\nZwei.\n\nDrei.' }, { text: GOOD }]);
    assert.equal(await generate({ host: mock.host, prompt: 'x', stages: fast, logPath, id: 'fall-1' }), GOOD, 'Umlaute überstehen die Chunk-Grenzen');
    assert.deepEqual(mock.threads, [6, 6, 4]);
    await mock.close();

    // 2) Keine Stufe besteht → null und ein Eintrag im Log.
    mock = await startMock([{ text: 'Nur ein einziger langer Absatz ohne Gliederung.' }, { text: 'A, immer noch ein Absatz.' }, { text: 'B, immer noch ein Absatz.' }]);
    assert.equal(await generate({ host: mock.host, prompt: 'x', stages: fast, logPath, id: 'fall-2' }), null);
    assert.match(readFileSync(logPath, 'utf8'), /fall-2: Versuch 3: Absatz-Anzahl ist 1, erwartet 3/);
    await mock.close();

    // 3) Platzhalter stehen geblieben → kein weiterer Versuch.
    mock = await startMock([{ text: 'Sehr gern arbeite ich bei [Firmenname] mit.' }, { text: GOOD }]);
    assert.equal(await generate({ host: mock.host, prompt: 'x', stages: fast, logPath, id: 'fall-3' }), null);
    assert.equal(mock.threads.length, 1);
    await mock.close();
    console.log('ok: Validierung mit Retry-Stufen (NDJSON) geprüft');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

/*
 * JSON aus einer LLM-Antwort holen (Variante: Fences/Prosa abschneiden, Schema im System-Prompt)
 *
 * Wozu:      Modelle packen JSON gern in ```json-Blöcke oder schreiben einen Satz davor, auch
 *            wenn man es verbietet. Statt den ganzen Lauf scheitern zu lassen, wird das äußerste
 *            Objekt/Array herausgeschnitten. Für Anbieter ohne JSON-Modus steht das Schema im
 *            System-Prompt. Die Schwester-Datei json-aus-llm-antwort.ollama-format.ts zeigt den
 *            strengeren Weg (Server erzwingt das Schema).
 * Ablauf:    1. System-Prompt um die JSON-Regel (+ Schema) ergänzen.
 *            2. Antwort holen, Code-Fences am Anfang/Ende entfernen.
 *            3. Ein klammerbewusster Scanner (Tiefe, Strings) nimmt das ERSTE vollständige, parsebare
 *               Objekt/Array; Text davor und danach (auch hinter dem Fence) fällt weg. Mit `expect`
 *               ('object') wird nur nach dieser Klammer gesucht, damit "siehe [1]: {…}" das Objekt liefert.
 *            4. JSON.parse; bei Fehler mit einem Ausschnitt der Antwort werfen.
 *            5. Felder selbst prüfen: Das Schema im Prompt ist nur eine Bitte, keine Garantie.
 * Herkunft:  eigenes Projekt (privat): llm/provider.ts (extrahiereJson, systemMitSchema)
 * Braucht:   beliebiger LLM-Anbieter; hier OpenAI-kompatibles /v1/chat/completions; Node 22
 * Starten:   node json-aus-llm-antwort.fences.ts
 * Geprüft:   ja, am 2026-11-16 mit node json-aus-llm-antwort.fences.ts (und tsc --noEmit --strict)
 *            gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions antwortet;
 *            kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Index der passenden schließenden Klammer ab `start` (Tiefe und Strings beachtet), sonst -1. */
function matchingEnd(text: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++; // maskiertes Zeichen überspringen
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') stack.push('}');
    else if (c === '[') stack.push(']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1; // nicht geschlossen (abgeschnittene Antwort)
}

/**
 * Das ERSTE vollständige, parsebare JSON-Objekt/-Array der Antwort. Klammerbewusst (Tiefe, Strings),
 * statt vom ersten { bis zum letzten } zu schneiden: Text NACH dem JSON ("Hoffe, das hilft!"), eine
 * Erklärung hinter dem Fence und zwei Objekte hintereinander verschlucken das Ergebnis nicht mehr.
 * `expect` legt fest, was gesucht wird; ohne Angabe zählt auch ein Array. Steht Prosa wie "siehe [1]:"
 * vor dem Objekt, ist ohne `expect` das Array der erste Treffer: wer ein Objekt erwartet, sagt es an.
 */
export function extractJson(answer: string, expect?: 'object' | 'array'): string {
  const fenced = answer.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const text = (fenced && /[[{]/.test(fenced[1]) ? fenced[1] : answer).trim();
  const opener = expect === 'object' ? /\{/g : expect === 'array' ? /\[/g : /[[{]/g;
  let tries = 0;
  for (let m = opener.exec(text); m && tries < 50; m = opener.exec(text), tries++) {
    const end = matchingEnd(text, m.index);
    if (end === -1) continue;
    const candidate = text.slice(m.index, end + 1);
    try {
      JSON.parse(candidate);
      return candidate;
    } catch { /* kein JSON (z. B. "[siehe unten]"): nächste Klammer probieren */ }
  }
  return text; // kein JSON drin: der Aufrufer bekommt den Parse-Fehler
}

// Ersatz für Anbieter ohne JSON-Modus. Schwächer als ein erzwungenes Schema, deshalb nur Ersatz.
export function systemWithSchema(system: string, jsonSchema?: Record<string, unknown>): string {
  const rule = jsonSchema
    ? `Antworte ausschließlich mit JSON nach diesem JSON-Schema. Kein Fließtext, keine Code-Fences.\n${JSON.stringify(jsonSchema)}`
    : 'Antworte ausschließlich mit gültigem JSON. Kein Fließtext, keine Code-Fences.';
  return `${system}\n\n${rule}`;
}

export function parseModelJson(answer: string, expect?: 'object' | 'array'): unknown {
  const json = extractJson(answer, expect);
  try {
    return JSON.parse(json);
  } catch {
    // Mit Ausschnitt: ohne ihn weiß man später nicht, ob das Modell Prosa, HTML oder halbes JSON schrieb.
    throw new Error(`Modell lieferte kein gültiges JSON: ${answer.slice(0, 200)}`);
  }
}

// ---- Anwendung: ein Urteil mit festen Werten --------------------------------------------

const VERDICTS = ['fits', 'unsure', 'no'] as const;
type Verdict = (typeof VERDICTS)[number];
interface Judgment { verdict: Verdict; reason: string }

const SCHEMA = {
  type: 'object',
  properties: { verdict: { type: 'string', enum: VERDICTS }, reason: { type: 'string' } },
  required: ['verdict', 'reason'],
};

// Prüfung von Hand statt per Bibliothek, damit die Datei für sich steht (im Projekt: zod).
function toJudgment(value: unknown): Judgment {
  const v = value as { verdict?: unknown; reason?: unknown } | null;
  if (!v || typeof v !== 'object') throw new Error('Antwort ist kein Objekt');
  if (!VERDICTS.includes(v.verdict as Verdict)) throw new Error(`Unbekanntes Urteil: ${String(v.verdict)}`);
  return { verdict: v.verdict as Verdict, reason: typeof v.reason === 'string' ? v.reason : '' };
}

export async function judge(host: string, text: string): Promise<Judgment> {
  const res = await fetch(`${host}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'demo-model',
      temperature: 0,
      messages: [
        { role: 'system', content: systemWithSchema('Bewerte, ob der Text zur Suche passt.', SCHEMA) },
        // Eingabe hart kappen: läuft der Kontext über, schneidet der Server still vorne ab.
        { role: 'user', content: text.slice(0, 12_000) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`/v1/chat/completions ${res.status}`);
  const data = await res.json() as { choices?: { message?: { content?: string | null } }[] };
  return toJudgment(parseModelJson(data.choices?.[0]?.message?.content ?? '', 'object'));
}

// ---- Demo -------------------------------------------------------------------------------

async function startMock(answers: string[]) {
  const systems: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      systems.push(JSON.parse(raw).messages[0].content);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answers.shift() } }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, systems, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  assert.equal(extractJson('```json\n{"a":1}\n```'), '{"a":1}');
  assert.equal(extractJson('Gern! Hier:\n{"a":{"b":2}}\nGruß'), '{"a":{"b":2}}');
  assert.equal(extractJson('Liste: [1,2,3] fertig'), '[1,2,3]');
  assert.equal(extractJson('gar kein json'), 'gar kein json');
  assert.equal(extractJson('} verdreht {'), '} verdreht {');
  // Text NACH dem JSON, Erklärung hinter dem Fence, zwei Objekte, Prosa mit [1], Klammern in Strings.
  assert.equal(extractJson('{"a":1}\nHoffe, das hilft!'), '{"a":1}');
  assert.equal(extractJson('```json\n{"a":1}\n```\nErklärung: das Feld a ist 1.'), '{"a":1}');
  assert.equal(extractJson('{"a":1} und {"b":2}'), '{"a":1}');
  assert.equal(extractJson('Siehe [1]: {"a":1}', 'object'), '{"a":1}');
  assert.equal(extractJson('{"a":"} ] [ {","b":[1,{"c":"\\"}"}]} Ende'), '{"a":"} ] [ {","b":[1,{"c":"\\"}"}]}');
  assert.equal(extractJson('Antwort: [siehe unten] {"a":1}'), '{"a":1}');
  assert.equal(extractJson('{"a":1, abgeschnitten'), '{"a":1, abgeschnitten');

  const mock = await startMock([
    'Hier ist mein Urteil:\n```json\n{"verdict":"fits","reason":"Stack passt"}\n```',
    '{"verdict":"perfekt","reason":"erfunden"}',
    'Dazu kann ich nichts sagen.',
  ]);
  try {
    assert.deepEqual(await judge(mock.host, 'Stellentext'), { verdict: 'fits', reason: 'Stack passt' });
    assert.match(mock.systems[0], /JSON-Schema[\s\S]*"enum":\["fits","unsure","no"\]/);
    await assert.rejects(judge(mock.host, 'x'), /Unbekanntes Urteil: perfekt/);
    await assert.rejects(judge(mock.host, 'x'), /kein gültiges JSON: Dazu kann ich/);
    console.log('ok: JSON-Extraktion geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

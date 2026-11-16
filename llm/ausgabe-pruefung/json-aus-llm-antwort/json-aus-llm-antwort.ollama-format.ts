/*
 * JSON aus einer LLM-Antwort holen (Variante: Ollama `format` mit JSON-Schema)
 *
 * Wozu:      Ollama kann die Ausgabe an ein JSON-Schema binden: Das Modell kann dann nur noch
 *            gültiges JSON mit den erlaubten Enum-Werten erzeugen. Damit entfallen erfundene
 *            Kategorien ("rework", "adjustment"). Die Schwester-Datei
 *            json-aus-llm-antwort.fences.ts zeigt den Weg ohne Schema-Zwang.
 * Ablauf:    1. POST /api/chat mit `format: <JSON-Schema>`, `stream: false`, `temperature: 0`.
 *            2. Eingabe vorher hart kappen (Kontextgrenze).
 *            3. Doppelt parsen: res.json() öffnet die Hülle von Ollama, message.content ist
 *               selbst ein JSON-STRING und wird noch einmal geparst.
 *            4. Bei ungültigem JSON mit Ausschnitt der Antwort werfen.
 *            5. Vom Modell eine FLACHE Liste verlangen und im Code nach Typ gruppieren.
 * Herkunft:  monorepo: tools/discord-bot/src/commands/patchnotes/ai/analyze.ts
 * Braucht:   Ollama (lokal, /api/chat mit Schema-`format`); Node 22
 * Starten:   node json-aus-llm-antwort.ollama-format.ts
 * Geprüft:   ja, am 2026-11-16 mit node json-aus-llm-antwort.ollama-format.ts (und tsc --noEmit
 *            --strict) gegen einen In-Process-HTTP-Server, der die Hülle von Ollamas /api/chat
 *            nachbildet; kein echtes Ollama, der Schema-Zwang selbst ist also nicht geprüft
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

const CHANGE_TYPES = ['buff', 'nerf', 'neutral'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];
export interface Change { subject: string; detail: string; type: ChangeType }
export interface ParsedNotes { summary: string; changes: Change[] }

// Geht als `format` an Ollama. Das enum ist der eigentliche Gewinn: ohne es erfindet ein
// kleines Modell eigene Kategorien, die der Code dann nicht einsortieren kann.
const FORMAT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          detail: { type: 'string' },
          type: { type: 'string', enum: CHANGE_TYPES },
        },
        required: ['subject', 'detail', 'type'],
      },
    },
  },
  required: ['summary', 'changes'],
};

// Das Schema regelt die Form, der Prompt die Bedeutung. Die Regel "Effekt, nicht Zahlenrichtung"
// ist nötig, weil Modelle sonst "Abklingzeit reduziert" als Schwächung lesen.
const SYSTEM = `Lies die Änderungsnotizen und extrahiere die Änderungen.
- Bewerte den EFFEKT, nicht die Richtung der Zahl: Schaden reduziert = nerf, Abklingzeit reduziert = buff.
- Jede Änderung steht GENAU EINMAL in der Liste.
- Gib eine flache Liste zurück, keine Gruppierung nach Typ.
- Antworte nur mit dem JSON-Objekt.`;

const MAX_INPUT_CHARS = 12_000;

export async function analyze(host: string, rawText: string, model = 'demo-model'): Promise<ParsedNotes> {
  const res = await fetch(`${host}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      options: { temperature: 0 }, // gleiche Eingabe → gleiche Einordnung
      format: FORMAT_SCHEMA,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: rawText.slice(0, MAX_INPUT_CHARS) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  // Hülle: { message: { content: "<JSON als String>" }, ... }
  const envelope = await res.json() as { message?: { content?: string } };
  const content = envelope.message?.content ?? '';
  try {
    return JSON.parse(content) as ParsedNotes;
  } catch {
    // Kommt trotz Schema vor, wenn die Antwort an der Token-Grenze abgeschnitten wurde.
    throw new Error(`Modell lieferte ungültiges JSON: ${content.slice(0, 200)}`);
  }
}

// Gruppieren macht der Code. Lässt man das Modell gruppieren, taucht derselbe Eintrag in
// mehreren Gruppen auf.
export function bucket(changes: Change[]): Record<ChangeType, Change[]> {
  return {
    buff: changes.filter(c => c.type === 'buff'),
    nerf: changes.filter(c => c.type === 'nerf'),
    neutral: changes.filter(c => c.type === 'neutral'),
  };
}

// ---- Demo -------------------------------------------------------------------------------

async function startMock(contents: string[]) {
  const bodies: { format: unknown; stream: boolean; messages: { content: string }[] }[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ model: 'demo-model', done: true, message: { role: 'assistant', content: contents.shift() } }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { host, bodies, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

async function demo(): Promise<void> {
  const answer: ParsedNotes = {
    summary: 'Zwei Anpassungen',
    changes: [
      { subject: 'Feuerball', detail: 'Schaden um 10 % reduziert', type: 'nerf' },
      { subject: 'Schild', detail: 'Abklingzeit 30 s → 20 s', type: 'buff' },
    ],
  };
  const mock = await startMock([JSON.stringify(answer), '{"summary":"abgeschn']);
  try {
    const parsed = await analyze(mock.host, 'x'.repeat(20_000));
    assert.equal(parsed.changes.length, 2);
    const groups = bucket(parsed.changes);
    assert.deepEqual([groups.buff.length, groups.nerf.length, groups.neutral.length], [1, 1, 0]);

    const sent = mock.bodies[0];
    assert.deepEqual(sent.format, JSON.parse(JSON.stringify(FORMAT_SCHEMA)), 'Schema geht als format mit');
    assert.equal(sent.stream, false);
    assert.equal(sent.messages[1].content.length, MAX_INPUT_CHARS, 'Eingabe gekappt');

    await assert.rejects(analyze(mock.host, 'x'), /ungültiges JSON: \{"summary":"abgeschn/);
    console.log('ok: Ollama-format-Variante geprüft');
  } finally {
    await mock.close();
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

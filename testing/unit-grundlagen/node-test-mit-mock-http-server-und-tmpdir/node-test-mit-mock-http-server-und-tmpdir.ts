/*
 * Tests mit node:test: Temp-Verzeichnis pro Test und In-Process-Mock-Server auf Port 0
 *
 * Wozu:      Code testen, der Dateien schreibt und eine fremde HTTP-API aufruft, ohne Test-Framework,
 *            ohne Netz und ohne dass Tests sich gegenseitig stören. Der Mock ist ein echter HTTP-Server
 *            im Testprozess, kein gemocktes SDK: so wird die wirklich gesendete Anfrage geprüft.
 * Ablauf:    1. `tmpDir()` legt je Test ein eigenes Verzeichnis an, `t.after()` räumt es weg.
 *            2. `mockApi([...])` startet einen node:http-Server auf Port 0 (Betriebssystem wählt einen
 *               freien Port) und liefert pro Aufruf die nächste vorbereitete Antwort.
 *            3. Der Code unter Test bekommt die Basis-URL des Mocks als Parameter.
 *            4. Der Test prüft das Ergebnis UND die aufgezeichneten Anfragen (Pfad, Methode, Body).
 *            5. `t.after()` schließt den Server, auch wenn der Test scheitert.
 * Herkunft:  eigenes Projekt (privat): test/helpers.ts, test/storage.test.ts
 *            eigenes Projekt (privat): test/helpers/http-server.ts, test/openai-compatible.test.ts
 *            eigenes Projekt (privat)/tools/scrape-to-mail: test/helpers.ts
 * Braucht:   nichts (Node 22: node:test, node:assert/strict, node:http, globales fetch).
 *            Vor Node 22.18 läuft .ts nicht direkt; dann `node --import tsx --test <datei>` (Paket tsx).
 * Starten:   node --test --test-reporter spec node-test-mit-mock-http-server-und-tmpdir.ts
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (Node 22) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Fester Port (z. B. 8080) kollidiert, sobald zwei Testdateien parallel laufen (node --test startet
 *   je Datei einen Prozess). Deshalb `listen(0, '127.0.0.1')` und den Port aus `server.address()` lesen.
 * - `server.close()` wartet auf offene Keep-Alive-Verbindungen; fetch hält sie offen, der Testlauf
 *   hängt dann am Ende. Vorher `closeAllConnections()` aufrufen.
 * - Aufräumen in `t.after()`, nicht am Ende des Tests: nach einer gescheiterten Zusicherung würde die
 *   letzte Zeile nie erreicht, Server und Verzeichnis blieben liegen.
 * - Die URL muss sich hineinreichen lassen. Liest der Code sie nur aus einer Konstante oder beim Laden
 *   aus der Umgebung, lässt er sich nicht auf den Mock umlenken.
 * - Nebenrouten (hier die Modell-Liste) beantworten, aber nicht mitzählen. Sonst verschiebt ein
 *   zusätzlicher Statusaufruf des Clients die vorbereitete Antwortfolge.
 */

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- Test-Helfer (im Projekt: test/helpers.ts) -----------------------------------------------------------

/** Frisches Verzeichnis unterhalb des System-Temp-Ordners; wird nach dem Test automatisch gelöscht. */
async function tmpDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'example-test-'));
  // force: kein Fehler, wenn der Test das Verzeichnis selbst schon entfernt hat.
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

/** Vorbereitete Antwort: Text der Chat-Antwort oder ein HTTP-Fehlerstatus. */
type Reply = string | { status: number };

interface MockApi {
  url: string;
  /** Alle Chat-Anfragen in Reihenfolge, ohne Nebenrouten. */
  requests: RecordedRequest[];
}

/**
 * Stellt eine OpenAI-artige Chat-API nach. Aufruf n bekommt `replies[n]`; sind die Antworten
 * aufgebraucht, bleibt es bei der letzten (praktisch für "erst Fehler, dann immer gut").
 */
async function mockApi(t: TestContext, replies: Reply[]): Promise<MockApi> {
  const requests: RecordedRequest[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = req.url ?? '/';
      const json = (status: number, body: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      // Nebenroute: beantworten, aber weder aufzeichnen noch die Antwortfolge weiterschalten.
      if (!path.startsWith('/v1/chat/completions')) return json(200, { data: [] });

      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as { stream?: boolean }) : {};
      const reply = replies[Math.min(requests.length, replies.length - 1)];
      requests.push({ method: req.method ?? 'GET', path, body });

      if (reply === undefined) return json(500, { error: 'mockApi: no reply prepared' });
      if (typeof reply !== 'string') return json(reply.status, { error: 'prepared failure' });

      if (body.stream === true) {
        // Server-Sent Events wie die echte API: Datenzeilen, Leerzeile als Trenner, [DONE] am Ende.
        // Zwei Stücke, damit der Client das Zusammensetzen wirklich leisten muss.
        const half = Math.ceil(reply.length / 2);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const part of [reply.slice(0, half), reply.slice(half)]) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      } else {
        json(200, { choices: [{ message: { role: 'assistant', content: reply } }] });
      }
    });
  });

  server.listen(0, '127.0.0.1'); // Port 0 = freien Port zuteilen lassen; nur Loopback, nichts verlässt den Rechner
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  t.after(async () => {
    server.closeAllConnections(); // sonst wartet close() auf Keep-Alive-Verbindungen von fetch
    server.close();
    await once(server, 'close');
  });

  return { url: `http://127.0.0.1:${port}`, requests };
}

// ---- Code unter Test (im Projekt: eigene Module) --------------------------------------------------------

const DEFAULT_API_URL = 'http://localhost:8089';

interface ChatOptions {
  /** Naht für Tests: ohne Angabe gilt die echte Adresse. */
  baseUrl?: string;
  stream?: boolean;
  retries?: number;
}

/** Schickt eine Frage an die Chat-API und gibt den Antworttext zurück; bei HTTP-Fehler neuer Versuch. */
async function askModel(prompt: string, options: ChatOptions = {}): Promise<string> {
  const { baseUrl = DEFAULT_API_URL, stream = false, retries = 0 } = options;

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'example-model', stream, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (attempt < retries) continue;
      throw new Error(`chat api answered ${response.status}`);
    }
    if (!stream) {
      const data = (await response.json()) as { choices: { message: { content: string } }[] };
      return data.choices[0]?.message.content ?? '';
    }
    // SSE: Datenzeilen einsammeln und die Textstücke aneinanderhängen.
    let text = '';
    for (const line of (await response.text()).split('\n')) {
      if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
      const event = JSON.parse(line.slice(6)) as { choices: { delta: { content?: string } }[] };
      text += event.choices[0]?.delta.content ?? '';
    }
    return text;
  }
}

async function listModels(baseUrl: string = DEFAULT_API_URL): Promise<string[]> {
  const response = await fetch(`${baseUrl}/v1/models`);
  return ((await response.json()) as { data: { id: string }[] }).data.map((model) => model.id);
}

/** Eine JSON-Datei je Eintrag. Erst in eine Temp-Datei schreiben, dann umbenennen: nie halbe Dateien. */
class NoteStore {
  // Feld ausgeschrieben statt `constructor(private dir)`: Nodes eingebautes Typ-Entfernen kann keine
  // Parameter-Properties (auch keine enums), weil dafür Code erzeugt werden müsste.
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  // id wird Teil eines Pfads: nur einfache Namen, sonst schriebe `../../x` außerhalb des Verzeichnisses.
  private file(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error(`ungültige id: ${id}`);
    return join(this.dir, `${id}.json`);
  }

  async save(id: string, note: { text: string }): Promise<void> {
    const target = this.file(id);
    await writeFile(`${target}.tmp`, JSON.stringify(note));
    await rename(`${target}.tmp`, target);
  }

  async get(id: string): Promise<{ text: string } | null> {
    try {
      return JSON.parse(await readFile(this.file(id), 'utf8')) as { text: string };
    } catch {
      return null;
    }
  }
}

// ---- Tests ----------------------------------------------------------------------------------------------

test('save legt genau eine Datei an und get liest sie zurück', async (t) => {
  const dir = await tmpDir(t);
  const store = new NoteStore(dir);

  await store.save('a1', { text: 'hello' });

  assert.deepEqual(await store.get('a1'), { text: 'hello' });
  assert.equal(await store.get('missing'), null);
  assert.deepEqual(await readdir(dir), ['a1.json'], 'keine liegengebliebene .tmp-Datei');
});

test('ids mit Pfadteilen werden abgelehnt (kein Schreiben außerhalb des Verzeichnisses)', async (t) => {
  const dir = await tmpDir(t);
  const store = new NoteStore(join(dir, 'notes'));

  for (const bad of ['../x', 'a/b', '..', '']) {
    await assert.rejects(store.save(bad, { text: 'x' }), /ungültige id/);
    assert.equal(await store.get(bad), null); // get meldet ungültige ids wie "nicht gefunden"
  }
  assert.deepEqual(await readdir(dir), [], 'nichts angelegt');
});

test('jeder Test bekommt ein eigenes, leeres Verzeichnis', async (t) => {
  const first = await tmpDir(t);
  const second = await tmpDir(t);

  assert.notEqual(first, second);
  assert.deepEqual(await readdir(second), []);
});

test('askModel schickt die erwartete Anfrage und liefert den Antworttext', async (t) => {
  const api = await mockApi(t, ['Antworttext']);

  const answer = await askModel('Wie geht es?', { baseUrl: api.url });

  assert.equal(answer, 'Antworttext');
  // Die exakte Form der Anfrage prüfen: das ist der Grund für einen echten Server statt eines SDK-Mocks.
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0]?.method, 'POST');
  assert.equal(api.requests[0]?.path, '/v1/chat/completions');
  assert.deepEqual(api.requests[0]?.body, {
    model: 'example-model',
    stream: false,
    messages: [{ role: 'user', content: 'Wie geht es?' }],
  });
});

test('askModel setzt eine gestreamte Antwort aus den SSE-Stücken zusammen', async (t) => {
  const api = await mockApi(t, ['in zwei Teilen']);

  assert.equal(await askModel('x', { baseUrl: api.url, stream: true }), 'in zwei Teilen');
});

test('askModel versucht es nach einem Fehler erneut (Antwortfolge)', async (t) => {
  const api = await mockApi(t, [{ status: 503 }, 'zweiter Versuch']);

  const answer = await askModel('x', { baseUrl: api.url, retries: 1 });

  assert.equal(answer, 'zweiter Versuch');
  assert.equal(api.requests.length, 2);
});

test('ohne Wiederholung wird der HTTP-Fehler gemeldet', async (t) => {
  const api = await mockApi(t, [{ status: 503 }]);

  // rejects mit await: ohne await wäre der Test grün, bevor das Promise scheitert.
  await assert.rejects(askModel('x', { baseUrl: api.url }), /answered 503/);
});

test('Nebenrouten werden beantwortet, zählen aber nicht als Aufruf', async (t) => {
  const api = await mockApi(t, ['erste Antwort']);

  assert.deepEqual(await listModels(api.url), []);
  assert.equal(api.requests.length, 0);
  assert.equal(await askModel('x', { baseUrl: api.url }), 'erste Antwort');
});

test('zwei Mock-Server laufen nebeneinander auf verschiedenen Ports', async (t) => {
  const [a, b] = await Promise.all([mockApi(t, ['A']), mockApi(t, ['B'])]);

  assert.notEqual(a.url, b.url);
  assert.deepEqual(await Promise.all([askModel('x', { baseUrl: a.url }), askModel('x', { baseUrl: b.url })]), ['A', 'B']);
});

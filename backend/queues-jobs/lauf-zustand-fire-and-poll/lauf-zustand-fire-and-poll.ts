/*
 * Lang laufende Aktion per HTTP: synchroner Lock, sofortige Antwort, Status pollen
 *
 * Wozu:      Eine Aktion dauert Minuten (Scrapen, Texte generieren). Der HTTP-Request soll nicht so lange
 *            offen bleiben, und ein zweiter Klick darf keinen zweiten Lauf starten. Lösung ohne Queue:
 *            ein Zustandsobjekt im Prozess, POST startet und antwortet sofort, GET liefert den Stand.
 * Ablauf:    1. createRunState() hält idle | running | done | error | stopped plus runId.
 *            2. POST: start() aufrufen. Liefert es null, läuft schon etwas → 409.
 *            3. Sonst sofort 200 mit runId antworten; die Arbeit läuft im Hintergrund weiter.
 *            4. finishRun() setzt am Ende Ergebnis oder Fehler.
 *            5. Der Client fragt GET …/status ab, bis der Status nicht mehr "running" ist.
 * Herkunft:  eigenes Projekt (privat): scripts/routes/run-state.ts, scripts/routes/runnable-route.ts
 *            (Nutzung in scripts/routes/scrape.ts, filter.ts, anschreiben.ts)
 * Braucht:   nichts (Node 22, nur node:http und node:crypto)
 * Starten:   node lauf-zustand-fire-and-poll.ts
 * Geprüft:   ja, am 2026-11-15 mit node lauf-zustand-fire-and-poll.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Der Lock muss VOR dem ersten await gesetzt werden. Schon das Lesen des Request-Bodys ist async:
 *   steht start() dahinter, sehen zwei fast gleichzeitige POSTs beide noch "idle" und starten beide
 *   (TOCTOU). Darum ist start() synchron und steht ganz oben im Handler.
 * - Der laufspezifische Fortschritt ("3 von 20") gehört nicht in den gemeinsamen Zustand. Seine Form
 *   ist je Route anders; er bleibt beim Aufrufer und wird im Status nur dazugemischt.
 * - Ein fehlender oder kaputter Body ist kein Serverfehler, sondern "keine Auswahl": Standardwert nehmen.
 * - Der Zustand lebt im Speicher eines Prozesses. Nach einem Neustart ist er weg, und bei mehreren
 *   Instanzen hat jede ihren eigenen. Dafür braucht es dann doch eine Queue oder eine DB-Zeile.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// --- Lauf-Zustand -----------------------------------------------------------------------------

export interface RunSnapshot<TResult> {
  status: 'idle' | 'running' | 'done' | 'error' | 'stopped';
  runId: string | null;
  result?: TResult;
  error?: string;
}

export function createRunState<TResult>() {
  let snapshot: RunSnapshot<TResult> = { status: 'idle', runId: null };
  return {
    isRunning: (): boolean => snapshot.status === 'running',
    // Synchron: Prüfen und Setzen passieren im selben Tick, dazwischen kann nichts anderes laufen.
    start(): string | null {
      if (snapshot.status === 'running') return null;
      const runId = randomUUID();
      snapshot = { status: 'running', runId };
      return runId;
    },
    succeed(result: TResult, status: 'done' | 'stopped' = 'done'): void {
      snapshot = { status, runId: snapshot.runId, result };
    },
    fail(err: unknown): void {
      snapshot = { status: 'error', runId: snapshot.runId, error: err instanceof Error ? err.message : String(err) };
    },
    get: (): RunSnapshot<TResult> => snapshot,
  };
}
type RunState<T> = ReturnType<typeof createRunState<T>>;

// --- HTTP-Hülle -------------------------------------------------------------------------------

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

// Lock nehmen und sofort antworten. onStart setzt den Fortschritt des Aufrufers zurück.
export function beginRun<T>(res: ServerResponse, run: RunState<T>, onStart: () => void): string | null {
  const runId = run.start();
  if (!runId) {
    respondJson(res, 409, { started: false, reason: 'already-running' });
    return null;
  }
  onStart();
  respondJson(res, 200, { started: true, runId });
  return runId;
}

// Die Arbeit selbst. Fängt alles ab: nach der Antwort gibt es niemanden mehr, dem man einen Fehler
// zuwerfen könnte, er muss im Zustand landen.
export async function finishRun<T>(run: RunState<T>, work: () => Promise<T>): Promise<void> {
  try {
    run.succeed(await work());
  } catch (err) {
    run.fail(err);
  }
}

export async function parseBodyOrDefault<T>(req: IncomingMessage, fallback: T): Promise<T> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
  } catch {
    return fallback;
  }
}

// --- Eine Route, die das benutzt --------------------------------------------------------------

interface ImportResult { imported: number }
const importRun = createRunState<ImportResult>();
let progress: { current: number; total: number } | undefined; // Form gehört dieser Route

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'GET' && req.url === '/api/import/status') {
    respondJson(res, 200, { ...importRun.get(), progress });
    return;
  }
  if (req.method === 'POST' && req.url === '/api/import') {
    // Erste Zeile, vor jedem await:
    const runId = beginRun(res, importRun, () => { progress = undefined; });
    if (!runId) return;
    const body = await parseBodyOrDefault<{ count?: number; fail?: boolean }>(req, {});
    // Der Handler wartet hier zwar, aber die Antwort ist längst draußen.
    await finishRun(importRun, async () => {
      const total = body.count ?? 3;
      for (let i = 1; i <= total; i++) {
        progress = { current: i, total };
        await new Promise((r) => setTimeout(r, 30)); // steht für die eigentliche Arbeit
        if (body.fail) throw new Error('Quelle nicht erreichbar');
      }
      return { imported: total };
    });
    return;
  }
  respondJson(res, 404, { error: 'not found' });
}

// --- Demo -------------------------------------------------------------------------------------

async function demo(): Promise<void> {
  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body?: string) => fetch(`${base}/api/import`, { method: 'POST', body });
  const pollUntilFinished = async () => {
    for (;;) {
      const snap = await (await fetch(`${base}/api/import/status`)).json() as RunSnapshot<ImportResult>;
      if (snap.status !== 'running') return snap;
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  // Zwei POSTs gleichzeitig: genau einer startet.
  const [a, b] = await Promise.all([post(JSON.stringify({ count: 4 })), post(JSON.stringify({ count: 4 }))]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const started = await (a.status === 200 ? a : b).json() as { runId: string };
  const done = await pollUntilFinished();
  assert.equal(done.status, 'done');
  assert.equal(done.runId, started.runId);
  assert.deepEqual(done.result, { imported: 4 });

  // Nach dem Ende ist der Lock frei. Kaputter Body → Standardwerte statt 500.
  assert.equal((await post('{kaputt')).status, 200);
  assert.deepEqual((await pollUntilFinished()).result, { imported: 3 });

  // Fehler in der Hintergrundarbeit landet im Status.
  assert.equal((await post(JSON.stringify({ fail: true }))).status, 200);
  const failed = await pollUntilFinished();
  assert.equal(failed.status, 'error');
  assert.equal(failed.error, 'Quelle nicht erreichbar');

  server.close();
  console.log('ok: ein Lauf zur Zeit, sofortige Antwort, Ergebnis und Fehler über den Status');
}

await demo();

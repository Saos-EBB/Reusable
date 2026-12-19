/*
 * Wiederholung über eine Timeout-Liste; Nutzer-Abbruch gewinnt sofort
 *
 * Wozu:      LLM-Aufrufe hängen oder dauern je nach Anbieter Sekunden (Cloud) bis Minuten
 *            (lokal). Ein Array von Timeouts beschreibt beides auf einmal: Länge = Anzahl der
 *            Versuche, Wert = Geduld pro Versuch. Bricht der Nutzer ab, wird NICHT wiederholt.
 * Ablauf:    1. Plan = Timeout-Liste des Anbieters (leer → Standardplan).
 *            2. Vor jedem Versuch prüfen, ob der Aufrufer schon abgebrochen hat.
 *            3. Pro Versuch ein Signal aus AbortSignal.timeout(ms) UND dem Signal des Aufrufers.
 *            4. Fehler: hat der Aufrufer abgebrochen → sofort werfen; sonst nächster Versuch.
 *            5. Nach dem letzten Versuch ein Fehler mit Anbieter, Versuchszahl und `cause`.
 * Herkunft:  eigenes Projekt (privat): llm/provider.ts (versuchsSignal, mitWiederholung, LlmFehler)
 * Braucht:   Node ≥ 20.3 (AbortSignal.any); geprüft mit Node 22
 * Starten:   node retry-mit-timeout-plan-und-abbruch.ts
 * Geprüft:   ja, am 2026-11-16 mit node retry-mit-timeout-plan-und-abbruch.ts (und tsc --noEmit
 *            --strict) gegen einen In-Process-HTTP-Server, der wie /v1/chat/completions
 *            antwortet (wahlweise verzögert); kein echtes Sprachmodell
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

// Cloud-Anbieter antworten in Sekunden: zwei Versuche reichen. Ein lokales Modell bekäme
// z. B. [300_000, 600_000]. Der Plan gehört deshalb zu den Fähigkeiten des Anbieters.
export const DEFAULT_TIMEOUTS_MS: readonly number[] = [60_000, 90_000];

// Eigene Klasse, damit die Oberfläche "kann der Nutzer beheben" von Programmfehlern trennt.
export class LlmError extends Error {
  readonly provider: string;
  constructor(message: string, provider: string, options?: { cause?: unknown }) {
    super(message, options); // cause behält den ursprünglichen Fehler samt Stack
    this.name = 'LlmError';
    this.provider = provider;
  }
}

export function attemptSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

// Als Funktion, damit `aborted` jedes Mal frisch gelesen wird. Schreibt man `signal.aborted`
// direkt in zwei if-Abfragen hintereinander, engt TypeScript den Wert nach der ersten auf
// `false` ein. Diese Einengung gilt für den Compiler über das await hinweg weiter, obwohl
// sich das Flag in der Zwischenzeit ändern kann: der Typ würde lügen.
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

export async function withRetry<T>(
  provider: string,
  timeouts: readonly number[],
  signal: AbortSignal | undefined,
  attempt: (timeoutMs: number, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const plan = timeouts.length > 0 ? timeouts : DEFAULT_TIMEOUTS_MS;
  let lastError: unknown;
  for (const timeoutMs of plan) {
    if (isAborted(signal)) throw new LlmError(`Der Aufruf an ${provider} wurde abgebrochen.`, provider);
    try {
      return await attempt(timeoutMs, attemptSignal(timeoutMs, signal));
    } catch (err) {
      // Timeout und Abbruch sehen im catch gleich aus (AbortError/TimeoutError). Unterscheiden
      // lässt es sich nur am Signal des Aufrufers.
      if (isAborted(signal)) throw new LlmError(`Der Aufruf an ${provider} wurde abgebrochen.`, provider, { cause: err });
      lastError = err;
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new LlmError(`Anbieter ${provider} hat nach ${plan.length} Versuchen nicht geantwortet: ${reason}`, provider, { cause: lastError });
}

// ---- Demo -------------------------------------------------------------------------------

// Antwortet pro Anfrage nach der nächsten Verzögerung aus `delaysMs`.
async function startMock(delaysMs: number[]) {
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    requests++;
    const timer = setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'fertig' } }] }));
    }, delaysMs.shift() ?? 0);
    res.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    host,
    count: () => requests,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

async function complete(host: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(`${host}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'demo-model', messages: [{ role: 'user', content: 'Hallo' }] }),
    signal, // ohne das Signal läuft der Request trotz Timeout weiter und belegt den Server
  });
  const data = await res.json() as { choices: { message: { content: string } }[] };
  return data.choices[0].message.content;
}

async function demo(): Promise<void> {
  // 1) Erster Versuch zu langsam, zweiter schnell genug.
  let mock = await startMock([400, 0]);
  const seen: number[] = [];
  const text = await withRetry('demo', [80, 2000], undefined, (ms, signal) => { seen.push(ms); return complete(mock.host, signal); });
  assert.equal(text, 'fertig');
  assert.deepEqual(seen, [80, 2000], 'jeder Versuch bekommt seinen Timeout');
  await mock.close();

  // 2) Alle Versuche zu langsam → Fehler nennt Anbieter und Versuchszahl, cause bleibt erhalten.
  mock = await startMock([400, 400]);
  await assert.rejects(
    withRetry('demo', [50, 50], undefined, (_ms, signal) => complete(mock.host, signal)),
    (err: unknown) => err instanceof LlmError && err.provider === 'demo' && /nach 2 Versuchen/.test(err.message) && err.cause instanceof Error,
  );
  assert.equal(mock.count(), 2);
  await mock.close();

  // 3) Nutzer bricht im ersten Versuch ab → kein zweiter Versuch, obwohl der Plan drei hätte.
  mock = await startMock([5000, 0, 0]);
  const user = new AbortController();
  setTimeout(() => user.abort(), 50);
  const started = Date.now();
  await assert.rejects(
    withRetry('demo', [10_000, 10_000, 10_000], user.signal, (_ms, signal) => complete(mock.host, signal)),
    /wurde abgebrochen/,
  );
  assert.equal(mock.count(), 1, 'Abbruch wird nicht wiederholt');
  assert.ok(Date.now() - started < 2000, 'Abbruch wartet nicht auf den Timeout');
  // Schon abgebrochen → gar kein Versuch.
  await assert.rejects(withRetry('demo', [], user.signal, async () => 'nie'), /wurde abgebrochen/);
  await mock.close();
  console.log('ok: Timeout-Plan und Abbruch geprüft');
}

demo().catch(err => { console.error(err); process.exit(1); });

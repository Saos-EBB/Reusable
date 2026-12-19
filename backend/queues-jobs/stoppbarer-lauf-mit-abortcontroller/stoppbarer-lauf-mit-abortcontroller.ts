/*
 * Stopp-Knopf: ein AbortController pro Lauf, Signal bis in jede Schleife durchreichen
 *
 * Wozu:      Ein Lauf über viele Elemente (je Element ein Abruf oder ein LLM-Aufruf) soll sich per Knopf
 *            anhalten lassen, ohne den Prozess zu beenden und ohne das bisher Erledigte zu verlieren.
 * Ablauf:    1. Beim Start einen AbortController anlegen und sein signal an den Runner geben.
 *            2. Die Stop-Route ruft nur controller.abort() und antwortet sofort.
 *            3. Der Runner prüft signal.aborted VOR jedem Element und reicht das Signal an alles
 *               Abbrechbare weiter (fetch, Wartezeiten, LLM-Client).
 *            4. Jedes fertige Element wird sofort gespeichert, nicht erst am Ende.
 *            5. Das Ergebnis trägt "stopped" statt "done". Solange der Lauf noch ausläuft, zeigt der
 *               Status "stopping".
 * Herkunft:  eigenes Projekt (privat): scripts/routes/auto.ts, lib/anschreiben-runner.ts, lib/mail-check.ts, lib/auto-entwurf.ts
 * Braucht:   nichts (Node 22: AbortController, fetch und AbortSignal sind eingebaut)
 * Starten:   node stoppbarer-lauf-mit-abortcontroller.ts
 * Geprüft:   ja, am 2026-11-15 mit node stoppbarer-lauf-mit-abortcontroller.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Nur den laufenden fetch abzubrechen reicht nicht: der Abbruch beendet das aktuelle Element, und die
 *   Schleife macht brav mit dem nächsten weiter. Darum die Prüfung am Schleifenkopf.
 * - Ein abgebrochener Aufruf wirft (AbortError). Das ist kein Fehler des Elements: abfangen und die
 *   Schleife verlassen, nicht als "fehlgeschlagen" zählen.
 * - Pro Lauf ein NEUER Controller. Ein einmal abgebrochenes Signal bleibt für immer abgebrochen.
 * - Den Controller im finally auf null setzen, sonst meldet der Status nach dem Ende weiter "stopping".
 * - Stopp ohne laufenden Lauf mit 409 beantworten statt stillschweigend 200.
 */
import assert from 'node:assert/strict';

// --- Runner: kennt nur das Signal, nichts von HTTP oder Knöpfen ---------------------------------

interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (index: number, total: number) => void;
  save: (item: string, result: string) => Promise<void>;
}

// Abbrechbare Wartezeit, steht für fetch(url, { signal }) oder einen LLM-Aufruf mit Signal.
function work(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

export async function processAll(items: string[], opts: RunOptions): Promise<{ processed: number; failed: number }> {
  let processed = 0, failed = 0;
  for (let i = 0; i < items.length; i++) {
    // Die entscheidende Zeile: vor jedem NEUEN Element nachsehen.
    if (opts.signal?.aborted) break;
    opts.onProgress?.(i + 1, items.length);
    try {
      await work(40, opts.signal);
      await opts.save(items[i], `Ergebnis für ${items[i]}`); // sofort sichern: bleibt bei Stopp erhalten
      processed++;
    } catch (err) {
      if (opts.signal?.aborted) break; // Abbruch mitten im Element: kein Fehler
      failed++;                        // echter Fehler: zählen, mit dem nächsten weitermachen
      void err;
    }
  }
  return { processed, failed };
}

// --- Steuerung: entspricht den Routen POST /run, POST /run/stop, GET /run/status ---------------

type Status = 'idle' | 'running' | 'stopping' | 'done' | 'stopped' | 'error';
let state: { status: Exclude<Status, 'stopping'>; result?: { processed: number; failed: number } } = { status: 'idle' };
let abort: AbortController | null = null;
let current: { index: number; total: number } | undefined;
const saved = new Map<string, string>(); // steht für den Speicher

export function start(items: string[]): { started: boolean } {
  if (state.status === 'running') return { started: false }; // → 409
  state = { status: 'running' };
  current = undefined;
  const controller = (abort = new AbortController());
  // Nicht awaiten: die Antwort geht sofort raus, der Lauf geht im Hintergrund weiter.
  void (async () => {
    try {
      const result = await processAll(items, {
        signal: controller.signal,
        onProgress: (index, total) => { current = { index, total }; },
        save: async (item, result) => { saved.set(item, result); },
      });
      state = { status: controller.signal.aborted ? 'stopped' : 'done', result };
    } catch {
      state = { status: 'error' };
    } finally {
      abort = null;
    }
  })();
  return { started: true };
}

export function stop(): { stopped: boolean } {
  if (state.status !== 'running' || !abort) return { stopped: false }; // → 409 "not-running"
  abort.abort();
  return { stopped: true };
}

export function status(): { status: Status; current?: { index: number; total: number }; result?: { processed: number; failed: number } } {
  // "stopping" wird nicht gespeichert, sondern abgeleitet: Lauf läuft noch, Signal ist schon gesetzt.
  const stopping = state.status === 'running' && (abort?.signal.aborted ?? false);
  return { ...state, status: stopping ? 'stopping' : state.status, current };
}

// --- Demo -------------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const items = Array.from({ length: 10 }, (_, i) => `item-${i + 1}`);

assert.deepEqual(stop(), { stopped: false }, 'ohne Lauf gibt es nichts zu stoppen');
assert.deepEqual(start(items), { started: true });
assert.deepEqual(start(items), { started: false }, 'kein zweiter Lauf daneben');

await sleep(100); // zwei Elemente fertig, das dritte läuft
assert.deepEqual(stop(), { stopped: true });
assert.equal(status().status, 'stopping', 'Signal gesetzt, Lauf noch nicht ausgelaufen');

await sleep(20);
const end = status();
assert.equal(end.status, 'stopped');
assert.equal(end.result?.processed, 2);
assert.equal(end.result?.failed, 0, 'das abgebrochene Element zählt nicht als Fehler');
assert.equal(saved.size, 2, 'bisher Erledigtes bleibt gespeichert');
assert.equal(end.current?.index, 3, 'nach dem Stopp wurde kein weiteres Element begonnen');

// Neuer Lauf, neuer Controller: läuft ungestört durch.
start(items.slice(0, 2));
await sleep(120);
assert.equal(status().status, 'done');

// Ein schon abgebrochenes Signal: die Schleife beginnt gar nicht erst.
const dead = AbortSignal.abort();
assert.deepEqual(await processAll(items, { signal: dead, save: async () => {} }), { processed: 0, failed: 0 });

console.log('ok: Stopp beendet das laufende Element, beginnt kein neues, Erledigtes bleibt');

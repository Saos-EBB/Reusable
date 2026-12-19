/*
 * Pipeline-Sperre: bestimmte Läufe schließen sich gegenseitig aus
 *
 * Wozu:      Mehrere lang laufende Aktionen haben je ihren eigenen "läuft gerade"-Zustand. Manche davon
 *            dürfen trotzdem nicht gleichzeitig laufen, weil sie dieselben Daten schreiben oder sich ein
 *            knappes Betriebsmittel teilen (im Original: ein Modell-Slot und ein Browser). Eine kleine
 *            Registry beantwortet vor jedem Start: "Wer blockiert mich gerade?"
 * Ablauf:    1. Jede Route meldet ihren Lauf-Zustand unter einem Namen an (registerPipelineRun).
 *            2. Vor dem Start fragt sie blockedBy(name). Die Regel steht an EINER Stelle.
 *            3. Ist jemand im Weg: 409 mit reason "blocked" und dem Namen des Blockierers.
 *            4. Sonst den eigenen Lock nehmen, im selben Tick und ohne await dazwischen.
 * Herkunft:  eigenes Projekt (privat): scripts/routes/pipeline-lock.ts, Prüfung in scripts/routes/runnable-route.ts (beginRun)
 * Braucht:   nichts
 * Starten:   node pipeline-lock.ts
 * Geprüft:   ja, am 2026-11-15 mit node pipeline-lock.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Sperr-Prüfung und eigener Lock müssen synchron hintereinander stehen. Liegt ein await dazwischen,
 *   kann der andere Lauf in der Lücke starten.
 * - Die Regel hier: der Sammellauf "all" und jeder Einzellauf schließen sich aus, Einzelläufe
 *   untereinander nicht. Die Registry speichert nur "läuft er?", nicht die Läufe selbst.
 * - Den Namen des Blockierers mitliefern, damit die Oberfläche sagen kann, worauf gewartet wird.
 * - Gilt nur innerhalb eines Prozesses. Mehrere Instanzen brauchen eine Sperre in DB oder Redis.
 */
import assert from 'node:assert/strict';

export type PipelineRun = 'all' | 'scrape' | 'filter' | 'write';

const runs = new Map<PipelineRun, { isRunning(): boolean }>();

export function registerPipelineRun(name: PipelineRun, run: { isRunning(): boolean }): void {
  runs.set(name, run);
}

// Der Lauf, der den Start von `name` gerade verhindert, oder null.
export function blockedBy(name: PipelineRun): PipelineRun | null {
  for (const [other, run] of runs) {
    if (other === name || !run.isRunning()) continue; // sich selbst prüft der eigene Lock
    if (name === 'all' || other === 'all') return other;
  }
  return null;
}

// --- Verwendung: kleinster möglicher Lauf-Zustand und ein Start mit Sperr-Prüfung -------------

function createRun() {
  let running = false;
  return {
    isRunning: () => running,
    start(): boolean { if (running) return false; running = true; return true; },
    finish(): void { running = false; },
  };
}

type StartReply =
  | { status: 200; started: true }
  | { status: 409; started: false; reason: 'blocked'; by: PipelineRun }
  | { status: 409; started: false; reason: 'already-running' };

// Entspricht dem Anfang eines POST-Handlers. Vollständig synchron.
export function tryStart(name: PipelineRun, run: ReturnType<typeof createRun>): StartReply {
  const by = blockedBy(name);
  if (by) return { status: 409, started: false, reason: 'blocked', by };
  if (!run.start()) return { status: 409, started: false, reason: 'already-running' };
  return { status: 200, started: true };
}

// --- Demo -------------------------------------------------------------------------------------

const all = createRun(), scrape = createRun(), filter = createRun();
registerPipelineRun('all', all);
registerPipelineRun('scrape', scrape);
registerPipelineRun('filter', filter);

// Einzelläufe dürfen nebeneinander laufen.
assert.equal(tryStart('scrape', scrape).status, 200);
assert.equal(tryStart('filter', filter).status, 200);
// Derselbe Lauf zweimal: das meldet der eigene Lock, nicht die Pipeline-Sperre.
assert.deepEqual(tryStart('scrape', scrape), { status: 409, started: false, reason: 'already-running' });
// Der Sammellauf wartet auf jeden Einzellauf und nennt den ersten, der im Weg ist.
assert.deepEqual(tryStart('all', all), { status: 409, started: false, reason: 'blocked', by: 'scrape' });
scrape.finish();
assert.deepEqual(tryStart('all', all), { status: 409, started: false, reason: 'blocked', by: 'filter' });
filter.finish();
assert.equal(tryStart('all', all).status, 200);
// Läuft der Sammellauf, startet kein Einzellauf.
assert.deepEqual(tryStart('filter', filter), { status: 409, started: false, reason: 'blocked', by: 'all' });
all.finish();
assert.equal(tryStart('filter', filter).status, 200);

console.log('ok: Sammellauf und Einzelläufe schließen sich aus, Einzelläufe untereinander nicht');

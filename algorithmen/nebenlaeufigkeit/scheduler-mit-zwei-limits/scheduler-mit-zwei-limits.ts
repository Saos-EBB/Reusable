/*
 * Ein Scheduler für zwei gekoppelte Limits ohne Verhungern
 * Wozu:      Aufgaben laufen parallel, aber höchstens N insgesamt UND höchstens M von einer teuren Sorte
 *            (hier: "browser", z. B. ein Headless-Browser, von dem nie zwei gleichzeitig laufen sollen).
 *            Zwei getrennte Semaphoren hintereinander lösen das nicht: eine Aufgabe hält dann den knappen
 *            Browser-Platz, während sie auf einen Gesamt-Platz wartet, und sperrt damit andere aus, die
 *            sofort laufen könnten.
 * Ablauf:    1. Alle Aufgaben starten sofort, jede ruft zuerst acquire(isBrowser).
 *            2. tryAcquire prüft BEIDE Limits und belegt nur, wenn beide frei sind. Nie nur eines.
 *            3. Geht es nicht, legt sich die Aufgabe in die Warteliste.
 *            4. release (immer im finally) gibt frei und weckt ALLE Wartenden; jede prüft erneut.
 *            5. Promise.allSettled sammelt Erfolge und Fehler; ein Fehler stoppt die anderen nicht.
 *            6. Erst danach wird sequenziell dedupliziert und gespeichert.
 * Herkunft:  eigenes Projekt (privat): lib/scrape-runner.ts, test/scrape-runner.test.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: lib/scrape-runner.ts, findings/TIMING-FINDINGS.md
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node scheduler-mit-zwei-limits.ts
 * Geprüft:   ja, am 2026-11-15 mit node scheduler-mit-zwei-limits.ts und tsc --noEmit --strict --module esnext
 *            --moduleResolution bundler (ES-Modul wegen await auf oberster Ebene; mit --module nodenext braucht
 *            es daneben eine package.json mit "type": "module")
 */
import assert from "node:assert/strict";

export function createScheduler(maxConcurrent: number, maxBrowsers: number) {
  let active = 0;
  let activeBrowsers = 0;
  let queue: (() => void)[] = [];

  // "Atomar" heißt in JavaScript: zwischen Prüfen und Belegen steht kein await. Der Code läuft in einem
  // Thread, also kann nichts dazwischenkommen. In Sprachen mit echten Threads gehört hier ein Lock hin.
  function tryAcquire(isBrowser: boolean): boolean {
    if (active >= maxConcurrent) return false;
    if (isBrowser && activeBrowsers >= maxBrowsers) return false;
    active++;
    if (isBrowser) activeBrowsers++;
    return true;
  }

  async function acquire(isBrowser: boolean): Promise<void> {
    // while, nicht if: release weckt alle auf einmal. Bis diese Aufgabe drankommt, kann eine andere den
    // Platz schon genommen haben. Dann wird einfach wieder gewartet.
    while (!tryAcquire(isBrowser)) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
  }

  function release(isBrowser: boolean): void {
    active--;
    if (isBrowser) activeBrowsers--;
    // Alle wecken statt nur den Ersten: der Erste in der Liste könnte ein Browser-Auftrag sein, der wegen
    // des Browser-Limits gar nicht darf. Dann bliebe der frei gewordene Platz liegen. Erst die Liste
    // austauschen, dann wecken: wer wieder warten muss, landet so in der neuen Liste.
    const waiting = queue;
    queue = [];
    waiting.forEach((resolve) => resolve());
  }

  return { acquire, release };
}

export interface Task<T> {
  name: string;
  isBrowser: boolean;
  run: () => Promise<T>;
}

export async function runAll<T>(tasks: Task<T>[], maxConcurrent = 2, maxBrowsers = 1): Promise<PromiseSettledResult<T>[]> {
  const scheduler = createScheduler(maxConcurrent, maxBrowsers);
  // allSettled statt all: Promise.all bricht beim ersten Fehler ab und wirft die Ergebnisse der anderen weg.
  return Promise.allSettled(
    tasks.map(async (task) => {
      await scheduler.acquire(task.isBrowser);
      try {
        return await task.run();
      } finally {
        // Ohne finally bleibt der Platz nach einem Fehler für immer belegt, und irgendwann wartet alles.
        scheduler.release(task.isBrowser);
      }
    }),
  );
}

// ---- Demo ----
interface Item {
  id: string;
  source: string;
}

let running = 0;
let runningBrowsers = 0;
let peak = 0;
let peakBrowsers = 0;

function source(name: string, isBrowser: boolean, ids: string[], fail = false): Task<Item[]> {
  return {
    name,
    isBrowser,
    run: async () => {
      running++;
      if (isBrowser) runningBrowsers++;
      peak = Math.max(peak, running);
      peakBrowsers = Math.max(peakBrowsers, runningBrowsers);
      await new Promise((resolve) => setTimeout(resolve, 5)); // steht für die eigentliche Arbeit
      running--;
      if (isBrowser) runningBrowsers--;
      if (fail) throw new Error(`${name} nicht erreichbar`);
      return ids.map((id) => ({ id, source: name }));
    },
  };
}

const tasks = [
  source("browser-a", true, ["1", "2"]),
  source("browser-b", true, ["2", "3"]),
  source("http-a", false, ["3", "4"]),
  source("http-b", false, [], true),
  source("browser-c", true, ["5"]),
  source("http-c", false, ["1"]),
];
const settled = await runAll(tasks, 2, 1);

assert.equal(peak, 2); // Gesamtlimit ausgenutzt, nie überschritten
assert.equal(peakBrowsers, 1); // nie zwei Browser gleichzeitig
assert.equal(running, 0);
assert.deepEqual(settled.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled"]);

// Zusammenführen erst NACH allen Ergebnissen und der Reihe nach. Würde jede Aufgabe selbst speichern,
// könnten zwei Quellen dieselbe ID gleichzeitig prüfen ("gibt es noch nicht") und beide schreiben.
const store = new Map<string, Item>();
for (const result of settled) {
  if (result.status === "rejected") continue; // im echten Code: Fehler mit Quellennamen melden
  for (const item of result.value) {
    // Sofort in die Map, nicht erst am Ende: sonst zählt dieselbe ID aus einer zweiten Quelle doppelt.
    if (!store.has(item.id)) store.set(item.id, item);
  }
}
assert.deepEqual([...store.keys()].sort(), ["1", "2", "3", "4", "5"]);
assert.equal(store.get("1")!.source, "browser-a"); // die erste Quelle gewinnt, Reihenfolge der Aufgabenliste
console.log("ok");

/*
 * Threads ohne Locks (Node worker_threads): eigener Kontext pro Thread, zwei Atomics, Auswertung am Ende
 * Wozu:      Mehrere Threads erledigen dieselbe Art Arbeit und sollen sich nicht ausbremsen. Statt gemeinsame
 *            Daten zu schützen, bekommt jeder Thread alles, was er anfasst, für sich allein. Geteilt wird nur,
 *            was in ein einzelnes Atomic passt.
 * Ablauf:    1. Der Hauptthread legt einen SharedArrayBuffer mit zwei Zahlen an: Stopp-Flag und Zähler.
 *            2. Jeder Worker bekommt per workerData seine Nummer, die Konfig (als Kopie) und den geteilten Puffer.
 *            3. Der Worker sammelt Messwerte in einem eigenen Array und erhöht den Zähler mit Atomics.add.
 *            4. Der Hauptthread zeigt Fortschritt (liest nur die Atomics).
 *            5. Am Ende schickt jeder Worker seine Messwerte in EINER Nachricht; erst dann wird ausgewertet.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/main.cpp, engine/cpp/src/worker.hpp (dort C++ mit std::thread)
 * Braucht:   node:worker_threads (geprüft mit node v22, tsc 6)
 * Starten:   node cpp-threads-ohne-locks.ts
 * Geprüft:   ja, am 2026-11-15 mit node cpp-threads-ohne-locks.ts und tsc --noEmit --strict --module esnext
 *            --moduleResolution bundler (ES-Modul wegen import.meta und await auf oberster Ebene; mit
 *            --module nodenext braucht es daneben eine package.json mit "type": "module")
 *
 * Unterschied zu C++: JavaScript-Threads teilen keine Objekte. Was per workerData oder postMessage wandert,
 * wird kopiert. Das "jeder hat seinen eigenen Kontext" bekommt man hier also geschenkt; echt geteilt ist nur
 * ein SharedArrayBuffer. Und statt join() gibt es das exit-Ereignis des Workers.
 */
import assert from "node:assert/strict";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

interface Sample {
  status: number;
  durationUs: number;
}

interface WorkerInput {
  index: number;
  jobsPerThread: number;
  shared: SharedArrayBuffer;
}

// Plätze im geteilten Puffer
const STOP = 0;
const TOTAL_DONE = 1;

function workerLoop(input: WorkerInput): Sample[] {
  const shared = new Int32Array(input.shared);
  const samples: Sample[] = []; // gehört nur diesem Thread
  for (let i = 0; i < input.jobsPerThread && Atomics.load(shared, STOP) === 0; i++) {
    const begin = process.hrtime.bigint();
    for (let k = 0; k < 20_000; k++); // steht für die eigentliche Arbeit
    samples.push({ status: 200, durationUs: Number((process.hrtime.bigint() - begin) / 1000n) });
    // shared[TOTAL_DONE]++ wäre lesen, erhöhen, schreiben in drei Schritten: zwei Threads dazwischen
    // verlieren einen Zählschritt. Atomics.add macht es in einem.
    Atomics.add(shared, TOTAL_DONE, 1);
  }
  return samples;
}

async function main(): Promise<void> {
  const config = { threads: 4, jobsPerThread: 50 };
  const sharedBuffer = new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT);
  const shared = new Int32Array(sharedBuffer);

  // Strg+C setzt nur das Flag. Die Worker sehen es in ihrer Schleife und liefern, was sie bis dahin haben.
  process.once("SIGINT", () => Atomics.store(shared, STOP, 1));

  const results = Array.from({ length: config.threads }, (_, index) => {
    const input: WorkerInput = { index, jobsPerThread: config.jobsPerThread, shared: sharedBuffer };
    // Dieselbe Datei startet als Worker noch einmal; isMainThread unten trennt die beiden Rollen.
    const worker = new Worker(new URL(import.meta.url), { workerData: input });
    return new Promise<Sample[]>((resolve, reject) => {
      let samples: Sample[] | undefined;
      worker.once("message", (value: Sample[]) => (samples = value));
      worker.once("error", reject);
      // "exit" ist das join(): erst danach ist sicher, dass der Thread nichts mehr tut.
      worker.once("exit", (code) => (samples ? resolve(samples) : reject(new Error(`Worker ${index} endete mit ${code}`))));
    });
  });

  const progress = setInterval(() => console.log(`${Atomics.load(shared, TOTAL_DONE)} fertig`), 20);
  const perWorker = await Promise.all(results).finally(() => clearInterval(progress));

  const all = perWorker.flat();
  const expected = config.threads * config.jobsPerThread;
  assert.equal(all.length, expected);
  assert.equal(Atomics.load(shared, TOTAL_DONE), expected); // kein Zählschritt ging verloren
  assert.ok(perWorker.every((samples) => samples.length === config.jobsPerThread));
  console.log("ok");
}

if (isMainThread) {
  await main();
} else {
  // Eine Nachricht am Ende statt einer pro Messwert: jede Nachricht wird kopiert und landet in der
  // Ereignisschleife des Hauptthreads.
  parentPort!.postMessage(workerLoop(workerData as WorkerInput));
}

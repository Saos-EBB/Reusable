/*
 * Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung
 *
 * Wozu:      Grundmuster für jeden Zellautomaten und jede Raster-Simulation: aus einem Feld das nächste berechnen,
 *            ohne dass sich Lesen und Schreiben stören, Ränder ohne Sonderfälle behandeln und erkennen, wann sich
 *            die Simulation nur noch wiederholt.
 * Ablauf:    1. Startfeld als boolean[][] anlegen.
 *            2. Für jede Zelle die 8 Nachbarn zählen; über den Rand hinaus geht es auf der anderen Seite weiter (Torus).
 *            3. Regel anwenden und das Ergebnis in ein NEUES Feld schreiben.
 *            4. Jedes Feld unter einem Schlüssel mit seiner Generationsnummer merken.
 *            5. Taucht ein Schlüssel wieder auf, wiederholt sich ab hier alles: abbrechen und die Generation nennen.
 * Herkunft:  eigenes Projekt (privat): GameOfLife/GameOfLife.java (Java; hier nach TypeScript übertragen).
 *            Abweichung: Map vom Feld auf die Generation statt Vergleich mit der ganzen Historie.
 * Braucht:   nichts. Geprüft mit node v22.
 * Starten:   node game-of-life-torus-zykluserkennung.ts          (Prüfungen und Ergebnis)
 *            node game-of-life-torus-zykluserkennung.ts watch    (zufälliges Feld als Animation im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions, kurzer Lauf mit "watch") und tsc --noEmit --strict
 */

import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

type Grid = boolean[][];

// Einstellwerte an einer Stelle oben.
const CONFIG = { rows: 20, cols: 50, maxGenerations: 1000, aliveProbability: 0.2, frameMs: 120 };

// Nachbarn zählen mit Umlauf am Rand.
// (x + dx + rows) % rows: das "+ rows" ist nötig, weil -1 % rows in JavaScript -1 ergibt und nicht rows - 1.
function countNeighbors(grid: Grid, x: number, y: number): number {
  const rows = grid.length, cols = grid[0].length;
  let count = 0;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (dx === 0 && dy === 0) continue;             // die Zelle selbst ist kein Nachbar
      if (grid[(x + dx + rows) % rows][(y + dy + cols) % cols]) count++;
    }
  }
  return count;
}

// Conways Regeln in einer Zeile: Geburt bei genau 3 Nachbarn, Überleben bei 2 oder 3.
const rule = (alive: boolean, neighbors: number) => neighbors === 3 || (alive && neighbors === 2);

// map erzeugt ein neues Feld; das gelesene bleibt unberührt. Würde man an Ort und Stelle ändern, zählten die
// Zellen weiter unten schon mit den neuen Nachbarn oben.
const nextGeneration = (grid: Grid): Grid => grid.map((row, x) => row.map((alive, y) => rule(alive, countNeighbors(grid, x, y))));

// Schlüssel für die Map. Ein Array als Schlüssel vergleicht nach Identität (zwei gleiche Felder = zwei Einträge),
// ein String nach Inhalt. Der Zeilenumbruch trennt Zeilen, damit 2x6 und 3x4 nicht denselben Schlüssel ergeben.
const render = (grid: Grid) => grid.map(row => row.map(cell => (cell ? '#' : '.')).join('')).join('\n');

type Result = { generations: number; repeatsGeneration: number };   // repeatsGeneration -1 = keine Wiederholung

// Generator: liefert jede Generation; der Aufrufer entscheidet, ob er anzeigt, wartet oder abbricht.
// Der Rückgabewert (nach dem letzten yield) ist das Ergebnis.
function* simulate(start: Grid, maxGenerations: number): Generator<Grid, Result> {
  const seen = new Map<string, number>();
  let current = start;
  for (let generation = 0; generation < maxGenerations; generation++) {
    seen.set(render(current), generation);
    yield current;
    const next = nextGeneration(current);
    const match = seen.get(render(next));
    // Der Automat ist deterministisch: gleiches Feld -> gleiche Zukunft. Ein Treffer heißt Endlosschleife.
    if (match !== undefined) return { generations: generation + 1, repeatsGeneration: match };
    current = next;
  }
  return { generations: maxGenerations, repeatsGeneration: -1 };
}

function run(start: Grid, maxGenerations: number): Result {
  const sim = simulate(start, maxGenerations);
  for (;;) { const step = sim.next(); if (step.done) return step.value; }
}

const parse = (...lines: string[]): Grid => lines.map(line => [...line].map(ch => ch === '#'));
const randomGrid = (rows: number, cols: number, p: number): Grid =>
  Array.from({ length: rows }, () => Array.from({ length: cols }, () => Math.random() < p));

// ---------------------------------------------------------------- Demo
async function watch() {
  const sim = simulate(randomGrid(CONFIG.rows, CONFIG.cols, CONFIG.aliveProbability), CONFIG.maxGenerations);
  for (;;) {
    const step = sim.next();
    if (step.done) {
      const r = step.value;
      console.log(r.repeatsGeneration >= 0 ? `Generation ${r.generations} gleicht Generation ${r.repeatsGeneration}` : `Keine Wiederholung in ${r.generations} Generationen`);
      return;
    }
    process.stdout.write('\x1b[2J\x1b[H' + render(step.value) + '\n');
    await sleep(CONFIG.frameMs);                      // await statt Schleife mit Date.now(): blockiert den Prozess nicht
  }
}

function demo() {
  // Blinker: wechselt zwischen waagrecht und senkrecht, Periode 2.
  const blinker = parse('.....', '.....', '.###.', '.....', '.....');
  assert.equal(render(nextGeneration(blinker)), '.....\n..#..\n..#..\n..#..\n.....');
  assert.equal(render(blinker).split('\n')[2], '.###.', 'das Eingabefeld bleibt unverändert');
  assert.deepEqual(run(blinker, 100), { generations: 2, repeatsGeneration: 0 });

  // Block: Stillleben, schon die nächste Generation ist gleich.
  assert.deepEqual(run(parse('....', '.##.', '.##.', '....'), 100), { generations: 1, repeatsGeneration: 0 });

  // Umlauf: der Blinker liegt über dem Rand (Spalten 4, 0, 1) und verhält sich wie in der Mitte.
  const wrapped = parse('.....', '.....', '##..#', '.....', '.....');
  assert.equal(countNeighbors(wrapped, 2, 0), 2);
  assert.equal(render(nextGeneration(wrapped)), '.....\n#....\n#....\n#....\n.....');

  // Gleiter auf einem 6x6-Torus: wandert je 4 Generationen ein Feld diagonal, nach 24 ist er wieder am Start.
  const glider = ['.#....', '..#...', '###...', '......', '......', '......'];
  assert.deepEqual(run(parse(...glider), 100), { generations: 24, repeatsGeneration: 0 });
  assert.deepEqual(run(parse(...glider), 3), { generations: 3, repeatsGeneration: -1 });   // Obergrenze greift

  console.log('demo ok: Blinker, Block, Umlauf und Gleiter geprüft');
}

if (process.argv[2] === 'watch') watch(); else demo();

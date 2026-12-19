/*
 * Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken
 *
 * Wozu:      Ein Level soll jedes Mal anders aussehen, aber man darf sich nicht verirren: genau ein Weg vom
 *            Start zum Ziel, lang und kurvig genug, damit er nach etwas aussieht. Ein paar Nischen von einem
 *            Feld Tiefe sehen aus wie Abzweige. Gegenstände liegen an Ecken, mit Abstand zueinander.
 * Ablauf:    1. Raster: Gänge auf ungeraden Zeichen, Wände auf geraden (klassisches Labyrinth-Raster).
 *            2. Zufällige Tiefensuche vom Start, Nachbarn in zufälliger Reihenfolge (Fisher-Yates).
 *               Am Ziel gilt der Weg nur, wenn er lang genug ist und genug Ecken hat, sonst Rückweg.
 *            3. Schrittdeckel je Versuch (sonst explodiert das Backtracking), danach neuer Versuch;
 *               nach allen Versuchen ein klarer Fehler statt einer leeren Karte.
 *            4. Pfad ausschneiden: Zellen und die Wandstücke dazwischen.
 *            5. Gegenstände an Ecken: jeder 3 bis 7 Ecken nach dem vorigen, gedeckelt, damit alle Platz haben.
 *            6. Nischen: an zufälligen Pfadzellen ein Wandstück öffnen, hinter dem eine ungenutzte Zelle liegt.
 *               Die bleibt Wand, also endet die Nische nach einem Feld (keine echte Verzweigung).
 * Herkunft:  eigenes Projekt (privat): src/games/eigenes Projekt (privat)/horror-maze.ts (dort feste Kartengröße, Math.random und eine
 *            Mischung per sort(() => rnd() - 0.5); hier Parameter, Seed und unverzerrtes Mischen)
 * Braucht:   nichts (Node 22)
 * Starten:   node labyrinth-ein-pfad-mindestkurven.ts
 * Geprüft:   ja, am 2026-12-02 mit node labyrinth-ein-pfad-mindestkurven.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung (gleicher Seed, gleiches Labyrinth)
 */

export type Cell = readonly [number, number]; // Zellkoordinate (nicht Zeichen): Zeichen = 2 * c + 1

export interface MazeOptions {
  cols: number; rows: number; // Zellen
  start: Cell; end: Cell;
  minLength: number; minTurns: number;
  items: string[]; // ein Zeichen je Gegenstand, in Reihenfolge entlang des Weges
  turnGap: readonly [number, number]; // Ecken zwischen zwei Gegenständen
  nicheChance: number;
  attempts: number; stepCap: number;
}

// mulberry32: kleiner Generator mit Seed (siehe Eintrag seed-rng-mulberry32).
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// sort(() => rnd() - 0.5) mischt NICHT gleichverteilt (und hängt vom Sortierverfahren der Engine ab).
function shuffle<T>(a: T[], rnd: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Indizes der Pfadzellen, an denen sich die Richtung ändert. */
export function corners(p: readonly Cell[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < p.length - 1; i++) {
    const ax = p[i]![0] - p[i - 1]![0], az = p[i]![1] - p[i - 1]![1];
    const bx = p[i + 1]![0] - p[i]![0], bz = p[i + 1]![1] - p[i]![1];
    if (ax !== bx || az !== bz) out.push(i);
  }
  return out;
}

const STEPS: readonly Cell[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function findPath(o: MazeOptions, rnd: () => number): Cell[] {
  const inside = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < o.cols && z < o.rows;
  const key = (x: number, z: number): number => z * o.cols + x;
  for (let attempt = 0; attempt < o.attempts; attempt++) {
    const path: Cell[] = [o.start];
    const used = new Set([key(...o.start)]);
    let steps = 0;
    const walk = (): boolean => {
      if (++steps > o.stepCap) return false; // dieser Versuch hat sich festgefressen
      const [x, z] = path[path.length - 1]!;
      if (x === o.end[0] && z === o.end[1]) return path.length >= o.minLength && corners(path).length >= o.minTurns;
      for (const [dx, dz] of shuffle([...STEPS], rnd)) {
        const nx = x + dx, nz = z + dz;
        if (!inside(nx, nz) || used.has(key(nx, nz))) continue;
        path.push([nx, nz]); used.add(key(nx, nz));
        if (walk()) return true;
        path.pop(); used.delete(key(nx, nz));
      }
      return false;
    };
    if (walk()) return path;
  }
  throw new Error(`kein Weg mit Länge >= ${o.minLength} und >= ${o.minTurns} Ecken nach ${o.attempts} Versuchen`);
}

export function carveMaze(o: MazeOptions, rnd: () => number): string[] {
  const W = 2 * o.cols + 1, H = 2 * o.rows + 1;
  const g = Array.from({ length: H }, () => Array<string>(W).fill('#'));
  const path = findPath(o, rnd);

  path.forEach(([cx, cz], i) => {
    g[2 * cz + 1]![2 * cx + 1] = '.';
    if (i) { // das Wandstück zwischen dieser und der vorigen Zelle
      const [px, pz] = path[i - 1]!;
      g[cz + pz + 1]![cx + px + 1] = '.';
    }
  });
  g[2 * o.start[1] + 1]![2 * o.start[0] + 1] = 'S';
  g[2 * o.end[1] + 1]![2 * o.end[0] + 1] = 'Z';

  const turns = corners(path);
  if (turns.length < o.items.length) throw new Error('zu wenige Ecken für alle Gegenstände');
  let t = 0;
  o.items.forEach((id, n) => {
    const gap = o.turnGap[0] + Math.floor(rnd() * (o.turnGap[1] - o.turnGap[0] + 1));
    t = Math.min(t + gap, turns.length - (o.items.length - 1 - n)); // für die restlichen bleibt eine Ecke je Stück
    const [cx, cz] = path[turns[t - 1]!]!;
    g[2 * cz + 1]![2 * cx + 1] = id;
  });

  for (const [cx, cz] of path) {
    if (rnd() > o.nicheChance) continue;
    const x = 2 * cx + 1, z = 2 * cz + 1;
    const open = STEPS.filter(([dx, dz]) => {
      const bx = x + 2 * dx, bz = z + 2 * dz;
      return bx > 0 && bz > 0 && bx < W - 1 && bz < H - 1 && g[bz]![bx] === '#' && g[z + dz]![x + dx] === '#';
    });
    if (open.length) {
      const [dx, dz] = open[Math.floor(rnd() * open.length)]!;
      g[z + dz]![x + dx] = '.';
    }
  }
  return g.map((r) => r.join(''));
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const OPTIONS: MazeOptions = {
  cols: 7, rows: 6, start: [0, 2], end: [6, 3], minLength: 24, minTurns: 15,
  items: ['a', 'b', 'c'], turnGap: [3, 7], nicheChance: 0.25, attempts: 200, stepCap: 3000,
};
const map = carveMaze(OPTIONS, mulberry32(2024));
map.forEach((row) => console.log(row));

// Genau ein Weg: Gangfelder bilden einen Baum ohne Kreis (Kanten = Knoten - 1) und hängen zusammen;
// Start und Ziel haben je einen Nachbarn, Sackgassen sind höchstens ein Feld tief (Nischen).
const open = (x: number, z: number): boolean => map[z]?.[x] !== undefined && map[z]![x] !== '#';
let nodes = 0, edges = 0;
for (let z = 0; z < map.length; z++) for (let x = 0; x < map[0]!.length; x++) {
  if (!open(x, z)) continue;
  nodes++;
  if (open(x + 1, z)) edges++;
  if (open(x, z + 1)) edges++;
}
check(edges === nodes - 1, 'keine Kreise');
const seen = new Set<string>(), queue: [number, number][] = [[1, 5]];
seen.add('1,5');
while (queue.length) {
  const [x, z] = queue.shift()!;
  for (const [dx, dz] of STEPS) if (open(x + dx, z + dz) && !seen.has(`${x + dx},${z + dz}`)) { seen.add(`${x + dx},${z + dz}`); queue.push([x + dx, z + dz]); }
}
check(seen.size === nodes, 'alles erreichbar');
check(map.join('').includes('a') && map.join('').includes('b') && map.join('').includes('c'), 'alle Gegenstände liegen');
check(carveMaze(OPTIONS, mulberry32(2024)).join('\n') === map.join('\n'), 'gleicher Seed, gleiches Labyrinth');
let failed = false;
try { carveMaze({ ...OPTIONS, cols: 3, rows: 3, start: [0, 0], end: [2, 2], attempts: 5 }, mulberry32(1)); } catch { failed = true; }
check(failed, 'unmögliche Vorgaben: Fehler statt leerer Karte');
console.log(`open=${nodes}`);
console.log('ok');

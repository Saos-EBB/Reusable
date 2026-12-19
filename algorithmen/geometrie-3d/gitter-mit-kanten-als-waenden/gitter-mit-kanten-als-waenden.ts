/*
 * Gitterkarte: Wände als Kanten-Set, Koordinaten als Template-Literal-Typen
 * Wozu:      Karte aus Feldern, zwischen denen Wände stehen können (Labyrinth, Dungeon). Die Wand gehört zu
 *            keinem der beiden Felder, sondern zur Kante dazwischen. So gibt es genau eine Stelle, an der sie
 *            steht, und "von A nach B gesperrt, von B nach A offen" kann nicht passieren.
 * Ablauf:    1. Feld = String "x,y". Wand = Kanten-Schlüssel "a|b", die beiden Felder sortiert.
 *            2. Alle Wände liegen in EINEM Set<EdgeKey>.
 *            3. neighbor(): Nachbarfeld über eine Delta-Tabelle pro Richtung, null am Kartenrand.
 *            4. move(): Nachbar holen, Kante im Set nachschlagen, Ergebnis als Union { ok: true } | { ok: false }.
 * Herkunft:  eigenes Projekt (privat): games/text-adventure/newPke/logik/map/types.ts, logik/map/grid.ts, daten/map/fixeMap.ts,
 *            test/map.test.ts
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node gitter-mit-kanten-als-waenden.ts
 * Geprüft:   ja, am 2026-11-15 mit node gitter-mit-kanten-als-waenden.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

// ---- Typen ----
// Template-Literal-Typen: der Compiler lehnt "8,0" oder "3;4" als Coord ab, obwohl es zur Laufzeit nur Strings sind.
// Grenze: das geht nur, solange die Achsenwerte eine kleine Union sind. Für große oder variable Karten nimmt man
// `${number},${number}` (prüft nur noch die Form) oder ein Objekt {x, y}.
type Axis = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
type Coord = `${Axis},${Axis}`; // x = links -> rechts, y = unten -> oben
type EdgeKey = `${Coord}|${Coord}`;
type Dir = "n" | "e" | "s" | "w";

interface Grid {
  size: number;
  goal: Coord;
  /** EINE Wahrheit für Wände: Kanten, keine Booleans pro Feld (wallNorth, wallEast ... wären pro Wand zwei
   *  Einträge, die auseinanderlaufen können). */
  walls: Set<EdgeKey>;
}

interface RunState {
  pos: Coord;
  steps: number;
  grid: Grid;
}

// Record<Dir, ...> statt switch: fehlt eine Richtung, meldet es der Compiler. Wer eine fünfte ergänzt
// (z. B. diagonal), muss hier einen Eintrag liefern.
const DELTA: Record<Dir, readonly [dx: number, dy: number]> = {
  n: [0, 1],
  e: [1, 0],
  s: [0, -1],
  w: [-1, 0],
};

// ---- Logik ----
/** Kante = beide Koordinaten sortiert. edge(a, b) === edge(b, a), darum reicht EIN Eintrag pro Wand.
 *  Der String-Vergleich ist keine Zahlenordnung ("10,0" < "2,0"), das ist egal: er muss nur für jedes Paar
 *  immer dieselbe Reihenfolge liefern. */
function edge(a: Coord, b: Coord): EdgeKey {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function parse(c: Coord): [x: number, y: number] {
  const [x, y] = c.split(",");
  return [Number(x), Number(y)];
}

/** Nachbarfeld in Richtung dir, oder null am Rand. Nur hier wird gerechnet; der Cast auf Axis ist durch die
 *  Randprüfung direkt darüber gedeckt. */
function neighbor(grid: Grid, from: Coord, dir: Dir): Coord | null {
  const [dx, dy] = DELTA[dir];
  const [x, y] = parse(from);
  const nx = x + dx;
  const ny = y + dy;
  if (nx < 0 || ny < 0 || nx >= grid.size || ny >= grid.size) return null;
  return `${nx as Axis},${ny as Axis}`;
}

function canMove(grid: Grid, from: Coord, dir: Dir): boolean {
  const to = neighbor(grid, from, dir);
  return to !== null && !grid.walls.has(edge(from, to));
}

// Ergebnis als Union mit "ok" als Unterscheider: nach "if (result.ok)" kennt der Compiler die übrigen Felder.
// Kein throw, denn gegen die Wand laufen ist ein normaler Spielzug, kein Fehler.
type MoveResult = { ok: true; to: Coord; goal: boolean } | { ok: false; message: "Blocked." };

function move(state: RunState, dir: Dir): MoveResult {
  const to = neighbor(state.grid, state.pos, dir);
  if (to === null || state.grid.walls.has(edge(state.pos, to))) {
    return { ok: false, message: "Blocked." }; // Zustand bleibt unverändert
  }
  state.pos = to;
  state.steps++;
  return { ok: true, to, goal: to === state.grid.goal };
}

// ---- Demo ----
// Die Wände stehen als Literale da und werden gegen EdgeKey geprüft: "2,0|9,0" wäre ein Compilerfehler.
// Fallstrick: der Typ erzwingt NICHT die Sortierung. "3,0|2,0" kompiliert, würde aber nie gefunden.
// Darum unten durch edge() schicken, statt den Literalen zu trauen.
const WALLS: readonly [Coord, Coord][] = [
  ["2,0", "3,0"], ["3,1", "2,1"], // Barriere unten (zweite absichtlich "falsch herum" notiert)
  ["4,3", "4,4"], ["5,3", "5,4"], // Barriere Mitte
];

const grid: Grid = { size: 8, goal: "7,7", walls: new Set(WALLS.map(([a, b]) => edge(a, b))) };
const run: RunState = { pos: "0,0", steps: 0, grid };

assert.equal(edge("3,2", "4,2"), edge("4,2", "3,2"));

assert.equal(move(run, "s").ok, false); // Kartenrand
move(run, "e");
move(run, "e");
assert.equal(run.pos, "2,0");
const blocked = move(run, "e"); // Wand 2,0|3,0
assert.deepEqual(blocked, { ok: false, message: "Blocked." });
assert.equal(run.steps, 2); // ein blockierter Zug zählt nicht
assert.equal(canMove(grid, "3,0", "w"), false); // dieselbe Wand von der anderen Seite
assert.equal(canMove(grid, "3,1", "w"), false); // die "falsch herum" notierte Wand

// Breitensuche über canMove: kürzester Weg zum Ziel trotz Wänden.
const dist = new Map<Coord, number>([["0,0", 0]]);
const queue: Coord[] = ["0,0"];
for (let i = 0; i < queue.length; i++) { // Lesezeiger statt shift(): shift ist O(n)
  const cur = queue[i]!;
  for (const dir of Object.keys(DELTA) as Dir[]) {
    const next = neighbor(grid, cur, dir);
    if (next === null || dist.has(next) || !canMove(grid, cur, dir)) continue;
    dist.set(next, dist.get(cur)! + 1);
    queue.push(next);
  }
}
assert.equal(dist.size, 64); // jedes Feld erreichbar
assert.equal(dist.get("7,7"), 14);
console.log("ok");

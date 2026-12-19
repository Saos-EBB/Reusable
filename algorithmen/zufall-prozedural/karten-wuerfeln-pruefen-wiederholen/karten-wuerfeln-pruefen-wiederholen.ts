/*
 * Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu"
 *
 * Wozu:      Zufällige Karten (Räume, Höhlen, Felder mit Wänden) sollen immer spielbar sein: alles
 *            erreichbar, Start frei, Ziel weit genug weg. Statt einen Generator zu bauen, der das von
 *            sich aus garantiert, würfelt man ein Layout, prüft es und würfelt bei Problemen neu.
 *            Das hält den Generator einfach, und die Regeln stehen an EINER Stelle (der Prüfung).
 * Ablauf:    1. Seed für den Versuch ableiten: mixSeed(name, seed, versuch).
 *            2. Layout aufs Raster würfeln (hier: zufällige Rechteck-Räume bzw. zufällige Wand-Kanten).
 *            3. Prüfen: BFS ab dem Start. Erreichte Felder = alle Bodenfelder? Start-Umgebung frei?
 *               Fernstes Feld weit genug weg (wird der Ausgang)?
 *            4. Bei Problem: nächster Versuch, höchstens `tries` Mal.
 *            5. Danach: Notlösung (leere Halle) statt Endlosschleife, und das Problem melden.
 * Herkunft:  AoeGrinder: src/mapgen/grid.ts (flood, steps, check), src/mapgen/genZone.ts (generate, GEN.tries);
 *            eigenes Projekt (privat): PainInTextForm/logik/map/gen.ts, grid.ts, types.ts (Wände als Kanten);
 *            eigenes Projekt (privat): src/eigenes Projekt (privat)/horror-maze.ts (gewundener Gang)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node karten-wuerfeln-pruefen-wiederholen.ts
 * Geprüft:   ja, am 2026-11-15 mit node karten-wuerfeln-pruefen-wiederholen.ts und tsc --noEmit --strict;
 *            Ausgabe stimmt zeichengleich mit der Java-, Python- und C++-Fassung überein
 */

// ---------------------------------------------------------------- Zufall mit Seed
// Nie Math.random im Generator: nur mit durchgereichtem Seed-Generator ist eine Karte wiederholbar
// (Fehler nachstellen, Karte teilen, Tests). mulberry32, ausführlich im Eintrag seed-rng-mulberry32.
type Rng = () => number; // 0 <= x < 1

function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (rng: Rng, a: number, b: number): number => Math.floor(a + rng() * (b - a + 1)); // a..b inklusive

// Aus Name + Seed + Versuchsnummer einen neuen Seed mischen (FNV-1a). Jeder Versuch bekommt so einen
// eigenen, aber aus dem Start-Seed ableitbaren Generator: derselbe Seed liefert dieselbe Karte, auch
// wenn sie erst im dritten Versuch gelingt.
function mixSeed(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------------------------------------------------------------- Variante A: Zellen-Raster
// Jede Zelle ist Boden oder Wand. Das Raster des Generators muss deckungsgleich mit dem Raster sein,
// auf dem später Kollision und Wegsuche rechnen (gleiche Zellgröße, gleicher Ursprung), sonst steht
// eine Figur in einer Wand, die der Generator für Boden hielt.
const SIZE = 20;
const RULES = { tries: 20, rooms: 8, minExitSteps: 16 };

interface CaveLayout {
  floor: boolean[]; // Index = y * SIZE + x
  spawn: number;
  exit: number; // wird von check() gesetzt: das vom Start am weitesten entfernte Feld
}

// Schritte vom Start zu jedem Bodenfeld (Breitensuche), -1 = unerreichbar. Ein Flood-Fill ist dasselbe
// ohne die Entfernungen; die BFS liefert Erreichbarkeit UND Abstände in einem Durchlauf.
function bfsSteps(floor: readonly boolean[], start: number): Int32Array {
  const dist = new Int32Array(SIZE * SIZE).fill(-1);
  if (!floor[start]) return dist;
  const queue = [start];
  dist[start] = 0;
  // Lesezeiger statt queue.shift(): shift() ist O(n) und macht die Suche auf großen Karten quadratisch.
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head]!;
    const x = k % SIZE;
    const y = (k - x) / SIZE;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue; // ohne Randprüfung läuft x über die Zeile hinaus
      const nk = ny * SIZE + nx;
      if (floor[nk] && dist[nk] === -1) {
        dist[nk] = dist[k]! + 1;
        queue.push(nk);
      }
    }
  }
  return dist;
}

// Würfeln: Räume als Rechtecke an zufällige Stellen. Ob sie zusammenhängen, ist dem Würfeln egal.
// Die Reihenfolge der rng()-Aufrufe ist Teil des "Formats": wer sie ändert, bekommt für alte Seeds andere Karten.
function rollCave(rng: Rng, rules: typeof RULES): CaveLayout {
  const floor = new Array<boolean>(SIZE * SIZE).fill(false);
  let spawn = 0;
  for (let r = 0; r < rules.rooms; r++) {
    const w = randInt(rng, 3, 6);
    const h = randInt(rng, 3, 6);
    const x0 = randInt(rng, 1, SIZE - 1 - w); // ab 1 und bis SIZE-2: der Rand bleibt immer Wand
    const y0 = randInt(rng, 1, SIZE - 1 - h);
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) floor[y * SIZE + x] = true;
    if (r === 0) spawn = (y0 + 1) * SIZE + (x0 + 1); // mitten im ersten Raum: 3x3 um den Start ist frei
  }
  return { floor, spawn, exit: spawn };
}

// Prüfen: gibt den Grund zurück oder null, wenn alles passt. Ein Text statt true/false, damit man beim
// Abstimmen der Zahlen sieht, WORAN die Versuche scheitern.
function checkCave(layout: CaveLayout, rules: typeof RULES): string | null {
  const dist = bfsSteps(layout.floor, layout.spawn);
  const floorCount = layout.floor.filter(Boolean).length;
  let reached = 0;
  let far = layout.spawn;
  for (let k = 0; k < dist.length; k++) {
    if (dist[k]! < 0) continue;
    reached++;
    if (dist[k]! > dist[far]!) far = k; // bei Gleichstand bleibt der kleinere Index: eindeutig
  }
  if (reached !== floorCount) return `Boden nicht verbunden (${reached}/${floorCount})`;
  if (dist[far]! < rules.minExitSteps) return `Ausgang zu nah (${dist[far]} Schritte)`;
  layout.exit = far;
  return null;
}

interface CaveResult { layout: CaveLayout; tries: number; problem: string | null }

function generateCave(seed: number, rules = RULES): CaveResult {
  let problem: string | null = null;
  for (let n = 0; n < rules.tries; n++) {
    const layout = rollCave(makeRng(mixSeed('cave', seed, n)), rules);
    problem = checkCave(layout, rules);
    if (!problem) return { layout, tries: n + 1, problem: null };
  }
  // Obergrenze erreicht: lieber eine langweilige leere Halle als eine Endlosschleife oder eine
  // Karte, in der man feststeckt. Das letzte Problem geht mit zurück, damit es jemand bemerkt.
  const floor = new Array<boolean>(SIZE * SIZE).fill(false);
  for (let y = 1; y < SIZE - 1; y++) for (let x = 1; x < SIZE - 1; x++) floor[y * SIZE + x] = true;
  return { layout: { floor, spawn: SIZE + 1, exit: (SIZE - 2) * SIZE + SIZE - 2 }, tries: rules.tries, problem };
}

function drawCave(l: CaveLayout): string {
  const rows: string[] = [];
  for (let y = 0; y < SIZE; y++) {
    let row = '';
    for (let x = 0; x < SIZE; x++) {
      const k = y * SIZE + x;
      row += k === l.spawn ? 'S' : k === l.exit ? 'E' : l.floor[k] ? '.' : '#';
    }
    rows.push(row);
  }
  return rows.join('\n');
}

// ---------------------------------------------------------------- Variante B: Wände als Kanten
// Kleines Feld (Brettspiel-Karte): jedes Feld ist begehbar, Wände stehen ZWISCHEN zwei Feldern.
// Eine Wand ist dann ein Eintrag in einer Menge, mit einem Schlüssel aus beiden Feldern in fester
// Reihenfolge. So gibt es genau eine Wahrheit pro Wand; mit "Wand im Norden"-Flags je Feld müsste
// man immer zwei Felder gleich halten.
const N = 6;
const WALL_CHANCE = 0.3;

const edgeKey = (a: number, b: number): number => (a < b ? a * N * N + b : b * N * N + a); // edgeKey(a,b) === edgeKey(b,a)

function neighbors(k: number): number[] {
  const x = k % N;
  const y = (k - x) / N;
  const out: number[] = [];
  if (x + 1 < N) out.push(k + 1);
  if (x > 0) out.push(k - 1);
  if (y + 1 < N) out.push(k + N);
  if (y > 0) out.push(k - N);
  return out;
}

function rollWalls(rng: Rng): Set<number> {
  const walls = new Set<number>();
  for (let k = 0; k < N * N; k++) {
    // Nur nach Osten und Süden schauen: so kommt jede Kante genau einmal dran.
    if (k % N + 1 < N && rng() < WALL_CHANCE) walls.add(edgeKey(k, k + 1));
    if (k + N < N * N && rng() < WALL_CHANCE) walls.add(edgeKey(k, k + N));
  }
  return walls;
}

function reachableCount(walls: ReadonlySet<number>, start: number): number {
  const seen = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    for (const next of neighbors(queue[head]!)) {
      if (seen.has(next) || walls.has(edgeKey(queue[head]!, next))) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen.size;
}

function generateBoard(seed: number, tries = 100): { walls: Set<number>; tries: number } {
  for (let n = 0; n < tries; n++) {
    const walls = rollWalls(makeRng(mixSeed('board', seed, n)));
    if (reachableCount(walls, 0) === N * N) return { walls, tries: n + 1 };
  }
  return { walls: new Set(), tries }; // Notlösung: Feld ohne Wände
}

// Dritte Größenordnung, nur als Hinweis: ein Labyrinth legt Gänge auf ungerade und Wände auf gerade
// Zellen (Schrittweite 2, die Zelle dazwischen wird mit aufgebrochen). Wer dabei Richtungen mischt:
// Fisher-Yates mit dem Seed-Generator, nicht sort(() => rng() - 0.5). Letzteres mischt ungleichmäßig
// und hängt von der Sortier-Implementierung der Laufzeit ab.

// ---------------------------------------------------------------- Demo
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const cave = generateCave(3);
const steps = bfsSteps(cave.layout.floor, cave.layout.spawn)[cave.layout.exit];
console.log(`cave seed=3 tries=${cave.tries} spawn=${cave.layout.spawn} exit=${cave.layout.exit} steps=${steps}`);
console.log(drawCave(cave.layout));
check(cave.problem === null && cave.tries >= 1 && cave.tries <= RULES.tries, 'Karte gelingt innerhalb der Versuche');
check(checkCave(cave.layout, RULES) === null, 'Ergebnis besteht die Prüfung');
check(drawCave(generateCave(3).layout) === drawCave(cave.layout), 'gleicher Seed, gleiche Karte');
check(drawCave(generateCave(4).layout) !== drawCave(cave.layout), 'anderer Seed, andere Karte');

const impossible = generateCave(3, { ...RULES, tries: 3, minExitSteps: 999 });
check(impossible.problem !== null && impossible.tries === 3, 'unerfüllbare Regel: Notlösung nach 3 Versuchen');
check(impossible.layout.floor.filter(Boolean).length === (SIZE - 2) * (SIZE - 2), 'Notlösung ist die leere Halle');

const board = generateBoard(3);
console.log(`board seed=3 tries=${board.tries} walls=${board.walls.size}`);
check(reachableCount(board.walls, 0) === N * N, 'jedes Feld erreichbar');
check(edgeKey(3, 9) === edgeKey(9, 3), 'Kante ist richtungslos');
console.log('ok');

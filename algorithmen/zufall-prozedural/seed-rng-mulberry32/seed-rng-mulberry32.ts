/*
 * Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL
 *
 * Wozu:      Math.random() lässt sich nicht auf einen Startwert setzen. Für erzeugte Karten, Tests mit
 *            Zufall oder "alle spielen dieselbe Runde" braucht man einen Generator, der aus demselben
 *            Seed immer dieselbe Zahlenfolge liefert, und einen Weg, aus einem Start-Seed beliebig viele
 *            weitere Seeds abzuleiten (Karte 1, Karte 2, Versuch 3 …).
 * Ablauf:    1. makeRng(seed) liefert eine Funktion, die bei jedem Aufruf eine Zahl in [0, 1) gibt
 *               (mulberry32: ein 32-Bit-Zähler, dessen Wert durchgemischt wird).
 *            2. Helfer darauf: range (Kommazahl), int (ganze Zahl, beide Grenzen inklusive), pick, chance.
 *            3. mixSeed(...teile) macht per FNV-1a-Hash aus Text und Zahlen einen neuen Seed.
 *            4. seedFromUrl liest ?seed=<n>; ohne gültigen Wert 0 = "kein fester Seed, selbst würfeln".
 *            5. Der Generator wird an alle Funktionen durchgereicht, die Zufall brauchen.
 * Herkunft:  AoeGrinder: src/mapgen/rng.ts, tests/rng.test.ts; eigenes Projekt (privat): PainInTextForm/test/seed.ts;
 *            eigenes Projekt (privat): src/ct/dots.ts (mulberry)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node seed-rng-mulberry32.ts
 * Geprüft:   ja, am 2026-11-15 mit node seed-rng-mulberry32.ts und tsc --noEmit --strict; Ausgabe
 *            zeichengleich mit der Java-, Python- und C++-Fassung
 *
 * Fallstricke:
 * - Die Reihenfolge der rng()-Aufrufe ist Teil des Formats. Ein zusätzlicher Aufruf mitten im Generator
 *   verschiebt alles danach: alte Seeds ergeben dann andere Karten. Die festen Werte in der Demo sind
 *   deshalb als Test gedacht, der nie rot werden darf.
 * - Nirgends daneben Math.random() verwenden, sonst ist der Lauf nicht mehr nachspielbar.
 * - Nicht für Sicherheit (Tokens, Passwörter): die Folge ist aus wenigen Werten vorhersagbar.
 */

type Rng = {
  (): number; // 0 <= x < 1
  range(a: number, b: number): number; // a <= x < b
  int(a: number, b: number): number; // a … b, beide inklusive
  pick<T>(items: readonly T[]): T;
  chance(p: number): boolean; // true mit Wahrscheinlichkeit p
};

function makeRng(seed: number): Rng {
  // JavaScript-Zahlen sind Kommazahlen. `>>> 0` zwingt den Wert auf 32 Bit ohne Vorzeichen, Math.imul
  // multipliziert wie ein 32-Bit-Register (ein normales * würde ab 2^53 Stellen verlieren).
  let state = seed >>> 0;
  const next = (() => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296; // durch 2^32: die 1 wird nie erreicht
  }) as Rng;
  next.range = (a, b) => a + next() * (b - a);
  next.int = (a, b) => Math.floor(a + next() * (b - a + 1)); // +1, damit b selbst vorkommt
  next.pick = (items) => {
    // Im Original gäbe ein leeres Feld still undefined zurück; besser früh und laut scheitern.
    if (items.length === 0) throw new Error('pick: leere Liste');
    return items[Math.floor(next() * items.length)]!;
  };
  next.chance = (p) => next() < p;
  return next;
}

// FNV-1a über die mit "|" verbundenen Teile. Das Trennzeichen sorgt dafür, dass ('ab', 'c') und
// ('a', 'bc') verschiedene Seeds ergeben. Gehasht werden die UTF-8-Bytes: das Original nahm
// charCodeAt, was bei Umlauten einen anderen Wert liefert als jede andere Sprache. Nur ganze Zahlen
// übergeben: Kommazahlen schreibt jede Sprache anders als Text.
function mixSeed(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const byte of new TextEncoder().encode(parts.join('|'))) {
    h ^= byte;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ?seed=<n> aus der Adresse (im Browser: seedFromUrl(location.search)). Nur 1 bis 9 Ziffern gelten;
// alles andere ergibt 0 = kein fester Seed. Number(...) allein wäre zu großzügig ("1e3", "0x10", " 7 ").
function seedFromUrl(search: string): number {
  const raw = new URLSearchParams(search).get('seed') ?? '';
  return /^[0-9]{1,9}$/.test(raw) ? Number(raw) : 0;
}

// --- Demo ---
// Eine Funktion mit Zufall bekommt den Generator als Parameter, statt selbst zu würfeln.
function buildRow(rng: Rng, length: number): string {
  let row = '';
  for (let i = 0; i < length; i++) row += rng.chance(0.2) ? '#' : rng.pick(['.', '.', '~']);
  return row;
}

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const fixed = makeRng(4242);
const first = [fixed(), fixed(), fixed()].map((x) => Math.floor(x * 1e9 + 0.5));
console.log(`first=${first.join(',')}`);
check(first.join(',') === '546706134,278608789,931236917', 'feste Werte mulberry32 (dürfen sich nie ändern)');

const mixed = [mixSeed('wald', 4242, 0), mixSeed(4242, 'portal', 1), mixSeed()];
console.log(`mix=${mixed.join(',')}`);
check(mixed.join(',') === '2037677191,3029907482,2166136261', 'feste Werte FNV-1a (dürfen sich nie ändern)');
check(mixSeed('ab', 'c') !== mixSeed('a', 'bc'), 'Trennzeichen hält die Teile auseinander');

const rng = makeRng(7);
const dice = Array.from({ length: 8 }, () => rng.int(1, 6));
const picked = rng.pick(['a', 'b', 'c']);
const coin = rng.chance(0.5);
const ranged = Math.floor(rng.range(-3, 5) * 1000);
console.log(`dice=${dice.join(',')} pick=${picked} chance=${coin} range=${ranged}`);
check(dice.every((d) => d >= 1 && d <= 6), 'int bleibt in den Grenzen');
check(ranged >= -3000 && ranged < 5000, 'range bleibt in den Grenzen');

// Ein Start-Seed, daraus je Karte ein eigener Seed: derselbe Start-Seed spielt denselben Lauf nach.
const runSeed = 4242;
const rows = [1, 2, 3].map((n) => buildRow(makeRng(mixSeed(runSeed, 'map', n)), 16));
console.log(`maps=${rows.join('|')}`);
check(buildRow(makeRng(mixSeed(runSeed, 'map', 1)), 16) === rows[0], 'gleicher Seed, gleiche Karte');
check(new Set(rows).size === 3, 'abgeleitete Seeds ergeben verschiedene Karten');

const fromUrl = ['?seed=4242', '?seed=abc', '?other=1', '?seed=-5', ''].map(seedFromUrl);
console.log(`url=${fromUrl.join(',')}`);
check(fromUrl.join(',') === '4242,0,0,0,0', 'Seed aus der URL');

let threw = false;
try { rng.pick([]); } catch { threw = true; }
check(threw, 'pick auf leerer Liste wirft');
console.log('ok');

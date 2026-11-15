/*
 * Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern (TypeScript-Fassung)
 *
 * Wozu:      Zählen, wie viele Werte in zwei Arrays übereinstimmen (z. B. Tipp gegen Ziehung),
 *            in O(n+m) statt O(n·m).
 * Ablauf:    1. Beide Arrays müssen aufsteigend sortiert sein.
 *            2. Zwei Indizes am Anfang; bei Gleichheit zählen und beide weiter.
 *            3. Sonst nur den Index mit dem kleineren Wert weiter.
 *            4. Ende, sobald ein Array durchlaufen ist.
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (Java-Original)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node zwei-zeiger-treffer-zaehlen.ts
 * Geprüft:   ja, am 2026-11-15 mit node zwei-zeiger-treffer-zaehlen.ts und tsc --noEmit --strict
 */

// Vorher: jedes mit jedem (includes ist selbst eine Schleife, also O(n·m)).
function countMatchesNaive(a: readonly number[], b: readonly number[]): number {
  return a.filter((x) => b.includes(x)).length;
}

// Nachher: ein Durchlauf. Unsortierte Eingabe liefert still eine zu kleine Zahl, keinen Fehler.
function countMatchesSorted(a: readonly number[], b: readonly number[]): number {
  let count = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    // Die Schleifenbedingung garantiert gültige Indizes; das "!" sagt das dem Compiler
    // (nötig mit noUncheckedIndexedAccess, sonst ohne Wirkung).
    const x = a[i]!;
    const y = b[j]!;
    if (x === y) {
      count++;
      i++;
      j++;
    } else if (x < y) {
      i++;
    } else {
      j++;
    }
  }
  return count;
}

// Fallstrick in JS/TS: sort() ohne Vergleichsfunktion sortiert als TEXT ([10, 9] bleibt [10, 9]).
// Für Zahlen immer (x, y) => x - y angeben. Die Kopie ([...values]) lässt die Eingabe unverändert.
function sortedCopy(values: readonly number[]): number[] {
  return [...values].sort((x, y) => x - y);
}

// In JS gibt es für den Normalfall noch die Mengen-Variante: O(n+m) ohne Sortierung, dafür mit
// zusätzlichem Speicher. Zwei Zeiger lohnen sich, wenn die Daten ohnehin sortiert vorliegen.
function countMatchesWithSet(a: readonly number[], b: readonly number[]): number {
  const seen = new Set(b);
  return a.filter((x) => seen.has(x)).length;
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const tip = [3, 11, 17, 24, 38, 45];
const draw = [5, 11, 24, 30, 38, 41];
check(countMatchesNaive(tip, draw) === 3, 'naiv');
check(countMatchesSorted(tip, draw) === 3, 'zwei Zeiger');
check(countMatchesWithSet(tip, draw) === 3, 'Set');
check(countMatchesSorted([], draw) === 0, 'leeres Array');

const unsorted = [45, 38, 24, 17, 11, 3];
check(countMatchesSorted(unsorted, draw) < 3, 'unsortiert zählt falsch');
check(countMatchesSorted(sortedCopy(unsorted), draw) === 3, 'nach dem Sortieren stimmt es');
check([10, 9, 100].sort().join() === '10,100,9', 'sort() ohne Vergleich sortiert als Text');

const big1 = sortedCopy(Array.from({ length: 20_000 }, (_, k) => k * 3));
const big2 = sortedCopy(Array.from({ length: 20_000 }, (_, k) => k * 5));
let t = performance.now();
const naive = countMatchesNaive(big1, big2);
const naiveMs = performance.now() - t;
t = performance.now();
const fast = countMatchesSorted(big1, big2);
const fastMs = performance.now() - t;
check(naive === fast, 'beide Fassungen gleich');
console.log(`Treffer ${fast} | jedes mit jedem: ${naiveMs.toFixed(1)} ms | zwei Zeiger: ${fastMs.toFixed(2)} ms`);
console.log('ok');

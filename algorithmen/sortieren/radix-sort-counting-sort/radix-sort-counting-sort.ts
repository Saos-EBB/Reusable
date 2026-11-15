/*
 * Radixsort über Countingsort je Dezimalstelle
 *
 * Wozu:      Ganze Zahlen ohne einen einzigen Vergleich sortieren. Der Aufwand wächst mit
 *            Anzahl × Stellenzahl statt mit n·log n; das lohnt sich bei vielen Zahlen mit wenigen
 *            Stellen (Postleitzahlen, IDs, Zeitstempel).
 * Ablauf:    1. Größten Wert suchen: er bestimmt, wie viele Stellen es gibt.
 *            2. Für jede Stelle von rechts nach links (Einer, Zehner, Hunderter ...):
 *               a. zählen, wie oft jede Ziffer 0-9 an dieser Stelle vorkommt,
 *               b. die Zähler aufsummieren: Fach d enthält danach die Endposition der Ziffer d,
 *               c. die Zahlen von HINTEN nach vorn in ein Ausgabefeld an ihre Position schreiben.
 *            3. Nach der höchsten Stelle ist das Feld sortiert.
 * Herkunft:  java-learning: first-steps-in-java/src/SortRadix.java (Lehrbuchfassung), dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node radix-sort-counting-sort.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node radix-sort-counting-sort.ts
 */

/** exp = 1: Einer, 10: Zehner, 100: Hunderter. */
function digit(value: number, exp: number): number {
  // Math.floor ist nötig: "/" liefert in JS Kommazahlen, 170 / 100 % 10 wäre 1.7.
  return Math.floor(value / exp) % 10;
}

function countingSortByDigit(numbers: number[], exp: number): number[] {
  const count = new Array<number>(10).fill(0);
  for (const value of numbers) count[digit(value, exp)]!++;

  // Aus Häufigkeiten werden Endpositionen: count[d] = Anzahl der Zahlen mit Ziffer <= d,
  // also der Index HINTER dem letzten Platz für Ziffer d.
  for (let d = 1; d < 10; d++) count[d]! += count[d - 1]!;

  // Von hinten nach vorn! Die Positionen werden absteigend vergeben (--count). Läuft man dabei
  // auch rückwärts durch die Eingabe, bleiben Zahlen mit gleicher Ziffer in ihrer bisherigen
  // Reihenfolge (stabil). Vorwärts würde sie umgedreht, und die Ordnung der bereits sortierten
  // niedrigeren Stellen wäre zerstört: das ganze Verfahren ginge kaputt.
  const output = new Array<number>(numbers.length);
  for (let i = numbers.length - 1; i >= 0; i--) {
    const value = numbers[i]!;
    output[--count[digit(value, exp)]!] = value;
  }
  return output;
}

/** Liefert ein neues, sortiertes Array nicht-negativer ganzer Zahlen. */
function radixSort(numbers: readonly number[]): number[] {
  for (const value of numbers) {
    // Negative Zahlen ergäben negative Ziffern, Kommazahlen keine ganzen: beides sprengt die
    // zehn Fächer. isSafeInteger schließt auch NaN, Infinity und Werte über 2^53 aus.
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`nur nicht-negative ganze Zahlen: ${value}`);
  }
  // reduce statt Math.max(...numbers): das Spreizen sehr großer Arrays sprengt den Aufruf-Stack.
  const max = numbers.reduce((a, b) => Math.max(a, b), 0);
  let result = [...numbers];
  for (let exp = 1; Math.floor(max / exp) > 0; exp *= 10) {
    result = countingSortByDigit(result, exp);
  }
  return result;
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}

check(radixSort([170, 45, 75, 90, 802, 24, 2, 66]).join() === "2,24,45,66,75,90,170,802", "kleines Beispiel");

let seed = 42; // fester Startwert, damit die Demo jedes Mal gleich läuft
const numbers = Array.from({ length: 1000 }, () => (seed = (seed * 16807) % 2147483647) % 100000);
check(radixSort(numbers).join() === [...numbers].sort((a, b) => a - b).join(), "gleich wie die eingebaute Sortierung");

check(radixSort([2 ** 31 - 1, 0, 9_000_000_000_000, 7]).join() === "0,7,2147483647,9000000000000", "große Werte");
check(radixSort([]).length === 0 && radixSort([0, 0]).join() === "0,0", "Sonderfälle");

for (const bad of [[3, -1], [1.5], [NaN]]) {
  let rejected = false;
  try {
    radixSort(bad);
  } catch (error) {
    rejected = error instanceof RangeError;
  }
  check(rejected, `abgelehnt: ${bad}`);
}
console.log("ok");

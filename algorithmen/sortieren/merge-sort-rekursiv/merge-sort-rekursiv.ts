/*
 * Mergesort (rekursiv, Teile-und-herrsche)
 *
 * Wozu:      Sortieren mit garantiert n·log n Vergleichen, auch im schlechtesten Fall, und stabil:
 *            Elemente mit gleichem Schlüssel behalten ihre Reihenfolge. Das braucht man, wenn
 *            nacheinander nach mehreren Spalten sortiert wird. Zugleich das Standardbeispiel für
 *            Rekursion nach dem Muster "teilen, Teile lösen, zusammenführen".
 * Ablauf:    1. Abbruch: ein Bereich mit höchstens einem Element ist sortiert.
 *            2. Bereich in der Mitte teilen, beide Hälften rekursiv sortieren.
 *            3. Zusammenführen: beide Hälften kopieren; zwei Lesezeiger wandern durch die Kopien, das
 *               jeweils kleinere Element wird zurückgeschrieben. Bei Gleichstand zuerst das linke.
 *            4. Den Rest der Hälfte anhängen, die noch nicht leer ist.
 * Herkunft:  java-learning: first-steps-in-java/src/SortMerge.java, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node merge-sort-rekursiv.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node merge-sort-rekursiv.ts
 */

/**
 * Liefert ein neues, sortiertes Array; die Eingabe bleibt unverändert.
 * Die Vergleichsfunktion folgt der Konvention von Array.prototype.sort (negativ, 0, positiv).
 * Im Alltag: array.toSorted(compare) oder [...array].sort(compare), seit ES2019 ebenfalls stabil.
 */
function mergeSort<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  if (items.length <= 1) return [...items]; // Abbruchbedingung: ohne sie endet die Rekursion nie
  // Math.floor: "/" liefert in JS eine Kommazahl, 5 / 2 ist 2.5 und kein gültiger Index.
  const mid = Math.floor(items.length / 2);
  // slice nimmt die Obergrenze ausschließend: slice(0, mid) und slice(mid) teilen lückenlos.
  return merge(mergeSort(items.slice(0, mid), compare), mergeSort(items.slice(mid), compare), compare);
}

function merge<T>(left: T[], right: T[], compare: (a: T, b: T) => number): T[] {
  const merged: T[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    // "<= 0", nicht "< 0": bei Gleichstand gewinnt das linke Element. Nur so bleiben gleiche
    // Elemente in ihrer ursprünglichen Reihenfolge (stabile Sortierung).
    if (compare(left[i]!, right[j]!) <= 0) merged.push(left[i++]!);
    else merged.push(right[j++]!);
  }
  // Eine der Hälften ist leer, die andere hat noch (bereits sortierte) Elemente übrig.
  // Nicht left.shift() in der Schleife benutzen: das verschiebt jedes Mal das ganze Array.
  while (i < left.length) merged.push(left[i++]!);
  while (j < right.length) merged.push(right[j++]!);
  return merged;
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
const byNumber = (a: number, b: number) => a - b;

check(mergeSort([38, 27, 43, 10, 3, 9, 82, 10], byNumber).join() === "3,9,10,10,27,38,43,82", "kleines Beispiel");

let seed = 42; // fester Startwert, damit die Demo jedes Mal gleich läuft
const numbers = Array.from({ length: 1000 }, () => (seed = (seed * 16807) % 2147483647) % 500);
const original = numbers.join();
check(mergeSort(numbers, byNumber).join() === [...numbers].sort(byNumber).join(), "gleich wie die eingebaute Sortierung");
check(numbers.join() === original, "Eingabe unverändert");

// Stabilität: nach Alter sortiert bleiben Gleichaltrige in der Eingabereihenfolge.
const people = [
  { name: "Dora", age: 30 },
  { name: "Anton", age: 25 },
  { name: "Cäsar", age: 30 },
  { name: "Berta", age: 25 },
];
const byAge = mergeSort(people, (a, b) => a.age - b.age);
check(byAge.map((p) => p.name).join() === "Anton,Berta,Dora,Cäsar", "stabil");

check(mergeSort([], byNumber).length === 0 && mergeSort([7], byNumber)[0] === 7, "Sonderfälle");
console.log("ok");

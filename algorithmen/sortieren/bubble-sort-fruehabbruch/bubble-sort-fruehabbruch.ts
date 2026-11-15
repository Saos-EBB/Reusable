/*
 * Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde
 *
 * Wozu:      Das einfachste Sortierverfahren, zum Verstehen und für sehr kleine oder fast sortierte
 *            Listen. In echten Programmen nimmt man die Sortierfunktion der Sprache; Bubblesort
 *            braucht im schlechtesten Fall n²/2 Vergleiche.
 * Ablauf:    1. Von vorn nach hinten je zwei Nachbarn vergleichen; stehen sie falsch herum, tauschen.
 *            2. Nach jedem Durchlauf steht das größte übrige Element am Ende; der nächste Durchlauf
 *               kann eine Stelle früher aufhören.
 *            3. Kam in einem Durchlauf kein Tausch vor, ist alles sortiert: sofort aufhören.
 * Herkunft:  java-learning: first-steps-in-java/src/ListeSortieren.java, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node bubble-sort-fruehabbruch.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node bubble-sort-fruehabbruch.ts
 */

/**
 * Sortiert das Array an Ort und Stelle und liefert die Zahl der Durchläufe.
 *
 * Der Typparameter T macht die Funktion für Zahlen, Strings und Objekte nutzbar. Die
 * Vergleichsfunktion folgt der Konvention von Array.prototype.sort: negativ, 0 oder positiv.
 * Im Alltag nimmt man array.sort(compare). Achtung dort: ohne compare sortiert sort() Zahlen
 * als Text, also 10 vor 9.
 */
function bubbleSort<T>(items: T[], compare: (a: T, b: T) => number): number {
  let passes = 0;
  // Das Flag heißt so, wie es gemeint ist: true = in diesem Durchlauf wurde getauscht.
  // (Im Original hieß es "swapped", bedeutete aber "nichts getauscht".)
  let swapped = true;
  for (let end = items.length - 1; end > 0 && swapped; end--) {
    swapped = false;
    passes++;
    // Nur bis "end": dahinter stehen die schon fertigen größten Elemente. Wer immer bis zum
    // Ende läuft, sortiert auch richtig, vergleicht aber doppelt so oft.
    for (let j = 0; j < end; j++) {
      const left = items[j]!;
      const right = items[j + 1]!;
      // Nur bei echtem "größer" tauschen. Mit ">= 0" würden gleiche Elemente die Plätze wechseln
      // (nicht mehr stabil) und der Frühabbruch griffe nie, sobald Doppelte vorkommen.
      if (compare(left, right) > 0) {
        items[j] = right;
        items[j + 1] = left;
        swapped = true;
      }
    }
  }
  return passes;
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
const byNumber = (a: number, b: number) => a - b;

// Kleiner Zufallsgenerator mit festem Startwert, damit die Demo jedes Mal gleich läuft.
let seed = 42;
const nextRandom = () => (seed = (seed * 16807) % 2147483647) % 1000;
const numbers = Array.from({ length: 100 }, nextRandom);
const expected = [...numbers].sort(byNumber);

bubbleSort(numbers, byNumber);
check(numbers.join() === expected.join(), "gleich wie die eingebaute Sortierung");

// Frühabbruch: ein sortiertes Array braucht genau einen Durchlauf, keine 99.
check(bubbleSort(numbers, byNumber) === 1, "sortiert: ein Durchlauf");
// Schlechtester Fall: absteigend sortiert, jeder Durchlauf tauscht.
const descending = [5, 4, 3, 2, 1];
check(bubbleSort(descending, byNumber) === 4 && descending.join() === "1,2,3,4,5", "absteigend: n-1 Durchläufe");

const words = ["Birne", "Apfel", "Zitrone", "Apfel"];
bubbleSort(words, (a, b) => a.localeCompare(b, "de")); // localeCompare sortiert Umlaute richtig ein
check(words.join() === "Apfel,Apfel,Birne,Zitrone", "auch Strings, auch Doppelte");

check(bubbleSort([], byNumber) === 0 && bubbleSort([7], byNumber) === 0, "leer und einelementig");
console.log("ok");

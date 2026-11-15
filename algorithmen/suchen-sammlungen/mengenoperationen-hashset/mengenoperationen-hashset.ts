/*
 * Vereinigung, Schnitt und Differenz mit HashSet
 *
 * Wozu:      Fragen wie "wer steht in beiden Listen?", "wer fehlt in der zweiten?" oder "alle aus
 *            beiden, ohne Doppelte" sind Mengenoperationen. Mit einem HashSet kostet jede davon
 *            nur einen Durchlauf statt zweier verschachtelter Schleifen.
 * Ablauf:    1. Vereinigung A ∪ B: alles aus A und alles aus B; Doppelte fallen von selbst weg.
 *            2. Schnitt A ∩ B: nur was in beiden vorkommt.
 *            3. Differenz A \ B: A ohne alles, was auch in B steht. Nicht symmetrisch: A \ B ≠ B \ A.
 *            Jede Funktion liefert eine NEUE Menge und lässt ihre Eingaben unverändert; nur so
 *            lassen sich die Aufrufe verschachteln, z. B. A ∪ (B ∪ C).
 * Herkunft:  java-learning: first-steps-in-java/src/Mengenlehre.java, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node mengenoperationen-hashset.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node mengenoperationen-hashset.ts
 */

// Hinweis: Seit ES2025 (Node 22, aktuelle Browser) bringt Set die Methoden union(),
// intersection(), difference() und symmetricDifference() selbst mit. Die Funktionen hier
// zeigen, was dahintersteckt, und laufen auch mit älteren Zielen ("target" unter ES2025 kennt
// die Methoden in den Typen nicht).

function union<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> {
  // Der Konstruktor kopiert. Spread mischt beide zusammen, Doppelte verwirft das Set selbst.
  return new Set([...a, ...b]);
}

function intersection<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> {
  // b.has() ist ein Hash-Zugriff. Mit einem Array und includes() wäre das hier quadratisch.
  return new Set([...a].filter((value) => b.has(value)));
}

function difference<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Set<T> {
  return new Set([...a].filter((value) => !b.has(value)));
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
/** Zwei Sets lassen sich nicht mit === vergleichen (das prüft nur, ob es dasselbe Objekt ist). */
function sameMembers<T>(actual: ReadonlySet<T>, ...expected: T[]): boolean {
  return actual.size === expected.length && expected.every((value) => actual.has(value));
}

// ReadonlySet als Typ: ein versehentliches a.add(...) wäre ein Compilerfehler.
const a: ReadonlySet<number> = new Set([1, 3, 5]);
const b: ReadonlySet<number> = new Set([3, 5, 7]);
const c: ReadonlySet<number> = new Set([5, 7, 9]);

check(sameMembers(union(a, b), 1, 3, 5, 7), "A ∪ B");
check(sameMembers(intersection(a, b), 3, 5), "A ∩ B");
check(sameMembers(difference(a, b), 1), "A \\ B");
check(sameMembers(difference(b, a), 7), "B \\ A ist etwas anderes als A \\ B");

// Verschachtelt, weil jede Funktion ein neues Set zurückgibt.
check(sameMembers(union(a, union(b, c)), 1, 3, 5, 7, 9), "A ∪ (B ∪ C)");
check(sameMembers(intersection(a, intersection(b, c)), 5), "A ∩ B ∩ C");
// Symmetrische Differenz (in genau einer der beiden Mengen) aus den Bausteinen:
check(sameMembers(difference(union(a, b), intersection(a, b)), 1, 7), "(A ∪ B) \\ (A ∩ B)");

check(intersection(a, new Set()).size === 0 && sameMembers(union(a, new Set()), 1, 3, 5), "leere Menge");
check(sameMembers(a, 1, 3, 5) && sameMembers(b, 3, 5, 7), "Eingaben unverändert");

// Ein Set merkt sich die Einfügereihenfolge, nicht die Größe. Für die Ausgabe sortieren, und
// zwar mit Vergleichsfunktion: ohne sie sortiert sort() Zahlen als Text (10 vor 9).
console.log("A ∪ B ∪ C =", [...union(a, union(b, c))].sort((x, y) => x - y).join(", "));
console.log("ok");

/*
 * Suche per Stream: filter, findFirst, orElseThrow (TypeScript-Fassung)
 *
 * Wozu:      Ein Element in einem Array nach einem Textfeld suchen und sauber scheitern, wenn es
 *            keins gibt: der Aufrufer bekommt das Objekt oder eine sprechende Ausnahme, nie undefined.
 * Ablauf:    1. Suchbegriff einmal normalisieren (trim, Kleinbuchstaben).
 *            2. Array.find(...) mit dem Prädikat: bricht beim ersten Treffer ab (wie findFirst).
 *            3. undefined ("nichts gefunden") an EINER Stelle in eine Ausnahme übersetzen.
 *            4. Gegenstück zum Löschen: gefiltertes Array, Anzahl der entfernten Elemente zurückgeben.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Management/PM.java (Java-Original)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node stream-suche-mit-optional.ts
 * Geprüft:   ja, am 2026-11-15 mit node stream-suche-mit-optional.ts und tsc --noEmit --strict
 */

interface Person {
  firstName: string;
  lastName: string;
  age: number;
}

class ItemNotFoundError extends Error {
  // Kein Parameter-Property-Kurzschreibweise: Node führt .ts nur mit löschbaren Typen direkt aus.
  constructor(message: string) {
    super(message);
    this.name = 'ItemNotFoundError';
  }
}

// Das Gegenstück zu Optional.orElseThrow: T | undefined wird zu T oder Ausnahme.
// Die Meldung kommt als Funktion, damit sie nur im Fehlerfall gebaut wird.
function orThrow<T>(value: T | undefined, message: () => string): T {
  if (value === undefined) throw new ItemNotFoundError(message());
  return value;
}

function findByLastName(persons: readonly Person[], lastName: string): Person {
  // TypeScript verhindert null schon zur Übersetzungszeit; die Normalisierung bleibt nötig.
  const wanted = lastName.trim().toLowerCase();
  // NICHT persons.filter(...)[0]: filter läuft immer die ganze Liste ab und baut ein neues Array.
  // find hört beim ersten Treffer auf.
  const hit = persons.find((p) => p.lastName.toLowerCase() === wanted);
  return orThrow(hit, () => `Person mit Nachnamen '${lastName.trim()}' nicht gefunden.`);
}

function firstAdultLastNames(persons: readonly Person[], limit: number): string[] {
  return persons
    .filter((p) => p.age >= 18)
    .map((p) => p.lastName)
    // sort() ohne Vergleichsfunktion sortiert nach UTF-16-Codes (Umlaute landen hinten).
    .sort((a, b) => a.localeCompare(b))
    .slice(0, limit);
}

// Löschen ohne die Eingabe zu verändern: neue Liste plus Zähler, damit der Aufrufer weiß, ob etwas passiert ist.
function removeByLastName(persons: readonly Person[], lastName: string): { rest: Person[]; removed: number } {
  const wanted = lastName.trim().toLowerCase();
  const rest = persons.filter((p) => p.lastName.toLowerCase() !== wanted);
  return { rest, removed: persons.length - rest.length };
}

// --- Demo ---
// Eigene Mini-Prüfung statt node:assert, damit die Datei ohne @types/node durch tsc geht.
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const persons: Person[] = [
  { firstName: 'Ada', lastName: 'Lovelace', age: 36 },
  { firstName: 'Alan', lastName: 'Turing', age: 41 },
  { firstName: 'Tim', lastName: 'Turing', age: 12 },
  { firstName: 'Grace', lastName: 'Hopper', age: 85 },
];

check(findByLastName(persons, '  tURING ').firstName === 'Alan', 'tolerante Suche');
let thrown = false;
try {
  findByLastName(persons, 'Nobody');
} catch (e) {
  thrown = e instanceof ItemNotFoundError;
}
check(thrown, 'Ausnahme bei fehlendem Treffer');
check(firstAdultLastNames(persons, 2).join(',') === 'Hopper,Lovelace', 'Kette');
const { rest, removed } = removeByLastName(persons, 'hopper');
check(removed === 1 && rest.length === 3, 'löschen');
check(removeByLastName(rest, 'hopper').removed === 0, 'zweites Löschen');
console.log('ok');

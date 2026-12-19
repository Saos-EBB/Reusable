/*
 * Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen
 * Wozu:      Grundgerüst für "mehrere benannte Sammlungen von Dingen" (Standorte mit Personen,
 *            Projekte mit Aufgaben): oben ein Register nach Namen, darunter je eine Liste mit
 *            Anlegen, Suchen und Löschen. Die Bedienschicht (Konsole, HTTP) liegt darüber und
 *            enthält keine Regeln.
 * Ablauf:    1. Registry hält Directory-Objekte in einer Map nach Name; add() legt nur an, wenn der
 *               Name frei ist, und meldet das als boolean.
 *            2. Directory hält seine Personenliste privat; create() nimmt optionale Angaben.
 *            3. Suche liefert Person | undefined, Löschen liefert, ob etwas entfernt wurde.
 *            4. Nach außen geht die Liste nur als readonly-Kopie.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/PM.java, PM_Appl.java;
 *            Bedienschicht: java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node verwaltung-crud-mit-register.ts
 * Geprüft:   ja, am 2026-11-15 mit node verwaltung-crud-mit-register.ts und tsc --noEmit --strict
 */

interface Person {
  readonly firstName: string;
  readonly lastName: string;
  readonly city: string;
}

// Vergleich ohne Groß/Klein. toLowerCase reicht für Namen; für beliebige Sprachen
// wäre localeCompare(…, undefined, { sensitivity: 'accent' }) === 0 die genauere Wahl.
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Untere Ebene: eine benannte Sammlung. */
class Directory {
  readonly name: string;
  // #persons: von außen nicht erreichbar, auch nicht per directory['persons'].
  #persons: Person[] = [];

  constructor(name: string) {
    this.name = name;
  }

  // Statt überladener Methoden (Java): ein optionaler Parameter mit Vorgabewert.
  create(firstName: string, lastName: string, city = ''): Person {
    const person: Person = { firstName: firstName.trim(), lastName: lastName.trim(), city: city.trim() };
    this.#persons.push(person);
    return person;
  }

  /** undefined statt Ausnahme: "nicht gefunden" ist bei einer Suche ein normales Ergebnis. */
  findByLastName(lastName: string): Person | undefined {
    return this.#persons.find((p) => same(p.lastName, lastName));
  }

  /**
   * Liefert, ob jemand entfernt wurde. Die ältere Fassung im Original verglich per contains() auf
   * dem ganzen Namen ("Li" löschte auch "Lindner") und druckte danach immer "Nicht im System".
   * Deshalb: exakter Vergleich auf dem Nachnamen; die Meldung macht die Bedienschicht.
   */
  remove(lastName: string): boolean {
    const before = this.#persons.length;
    this.#persons = this.#persons.filter((p) => !same(p.lastName, lastName));
    return this.#persons.length < before;
  }

  /**
   * Kopie herausgeben. `readonly Person[]` allein wäre nur ein Versprechen zur Übersetzungszeit:
   * mit einem Cast oder aus reinem JavaScript ließe sich die interne Liste trotzdem ändern.
   */
  get persons(): readonly Person[] {
    return [...this.#persons];
  }
}

/** Obere Ebene: Register nach Namen. */
class Registry {
  // Map statt Objekt: beliebige Schlüssel ohne Ärger mit "constructor" oder "__proto__",
  // und die Einfügereihenfolge bleibt erhalten.
  readonly #directories = new Map<string, Directory>();

  // Schlüssel an EINER Stelle normalisieren. Im Original trimmte das Register und die
  // Konsolenschicht schrieb zusätzlich klein; ohne sie wären "Wien" und "wien" zwei Einträge.
  static #key(name: string): string {
    return name.trim().toLowerCase();
  }

  /** false statt Ausnahme: ein belegter Name ist eine erwartbare Antwort, kein Programmfehler. */
  add(name: string): boolean {
    const key = Registry.#key(name);
    if (key === '' || this.#directories.has(key)) return false;
    this.#directories.set(key, new Directory(name.trim()));
    return true;
  }

  get(name: string): Directory | undefined {
    return this.#directories.get(Registry.#key(name));
  }
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const registry = new Registry();
check(registry.add('Wien'), 'neuer Name');
check(!registry.add('  wien '), 'gleicher Name (andere Schreibweise) wird abgelehnt');
check(!registry.add('  '), 'leerer Name');
check(registry.get('Graz') === undefined, 'unbekannt');

const vienna = registry.get('WIEN');
check(vienna !== undefined, 'gefunden');
vienna.create('Ada', 'Lovelace');
vienna.create(' Alan ', 'Turing', 'Linz');
vienna.create('Emil', 'Lindner', 'Wien');

check(vienna.findByLastName('turing')?.firstName === 'Alan', 'Suche ohne Groß/Klein');
check(vienna.findByLastName('Hopper') === undefined, 'nicht gefunden ist kein Fehler');

(vienna.persons as Person[]).length = 0; // Versuch, die Liste von außen zu leeren
check(vienna.persons.length === 3, 'Kopie schützt die interne Liste');

check(!vienna.remove('Li'), 'Teilwort löscht nichts');
check(vienna.remove('Lovelace') && !vienna.remove('Lovelace'), 'Rückgabewert sagt, ob gelöscht wurde');
// So sähe die Bedienschicht aus: sie übersetzt nur Rückgabewerte in Meldungen.
console.log(vienna.remove('Hopper') ? 'Gelöscht.' : 'Nicht im System.');
console.log(vienna.name, vienna.persons, '\nok');

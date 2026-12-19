/*
 * Konstruktoren verketten und Eingaben im Setter prüfen
 * Wozu:      Eine Klasse soll sich auf mehrere Arten erzeugen lassen (nur Name, Name + Geschlecht, alles),
 *            ohne dass die Prüfung der Eingaben mehrfach dasteht oder umgangen werden kann.
 * Ablauf:    1. TypeScript kennt nur EINEN Konstruktor. Die "kurzen Konstruktoren" aus Java werden zu
 *               einem Options-Objekt mit Vorgabewerten.
 *            2. Der Konstruktor weist den Namen über die Setter zu.
 *            3. Die Setter (set firstName) trimmen, prüfen per Regex und werfen einen eigenen Fehler.
 *            4. Optionale Angaben bekommen Vorgabewerte ('other') statt undefined.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/Person.java, Address.java, Gender.java
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node konstruktor-verkettung-und-pruefende-setter.ts
 * Geprüft:   ja, am 2026-11-15 mit node konstruktor-verkettung-und-pruefende-setter.ts und tsc --noEmit --strict
 */

type Gender = 'man' | 'woman' | 'other';

class InvalidPersonNameError extends Error {
  // Ohne das hieße der Fehler in Logs nur "Error".
  override name = 'InvalidPersonNameError';
}

// Das Original prüfte mit ^[a-zA-Z ÄäÖöÜüß]+$: das weist "Anna-Lena", "O'Neil" und "René" ab.
// \p{L} = jeder Buchstabe (braucht das u-Flag); Trenner nur ZWISCHEN Buchstaben.
const NAME = /^\p{L}+(?:[ '-]\p{L}+)*$/u;

function validName(raw: unknown, label: string): string {
  // Zur Laufzeit kann trotz Typ `string` alles ankommen (JSON, Formular), deshalb typeof.
  if (typeof raw !== 'string') throw new InvalidPersonNameError(`${label} fehlt`);
  // Erst trimmen, dann prüfen. Das Original prüfte vor dem trim(): "   " ging durch.
  const name = raw.trim();
  if (!NAME.test(name)) throw new InvalidPersonNameError(`Ungültiger ${label}: '${raw}'`);
  return name;
}

interface PersonOptions {
  gender?: Gender;
  birthDate?: Date;
}

class Person {
  // #privat: echte Laufzeit-Privatheit. Mit `private` käme man per person['firstName'] = ... an der
  // Prüfung vorbei.
  #firstName = '';
  #lastName = '';
  readonly gender: Gender;
  readonly birthDate: Date | undefined;

  // Vorgabewerte im Destrukturieren ersetzen die verketteten Konstruktoren:
  // new Person('A', 'B') und new Person('A', 'B', { gender: 'woman' }) laufen durch denselben Code.
  constructor(firstName: string, lastName: string, { gender = 'other', birthDate }: PersonOptions = {}) {
    // Zuweisung über die Setter: die Prüfung steht nur einmal.
    // Fallstrick: überschreibt eine Unterklasse den Setter, läuft ihr Code hier, bevor ihr eigener
    // Konstruktor fertig ist. Wer Vererbung plant, ruft stattdessen validName() direkt auf.
    this.firstName = firstName;
    this.lastName = lastName;
    this.gender = gender;
    this.birthDate = birthDate;
  }

  get firstName(): string {
    return this.#firstName;
  }
  set firstName(value: string) {
    this.#firstName = validName(value, 'Vorname');
  }

  get lastName(): string {
    return this.#lastName;
  }
  set lastName(value: string) {
    this.#lastName = validName(value, 'Nachname');
  }

  get name(): string {
    return `${this.#firstName} ${this.#lastName}`;
  }

  toString(): string {
    // padEnd ergibt Spalten wie String.format("%-6s") in Java.
    const born = this.birthDate?.toISOString().slice(0, 10) ?? 'k.A.';
    return `${this.gender.padEnd(6)} | ${this.name.padEnd(16)} | Geb: ${born}`;
  }
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
function rejects(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof InvalidPersonNameError;
  }
}

const minimal = new Person('  Anna-Lena ', 'Müller');
check(minimal.name === 'Anna-Lena Müller', 'getrimmt, Bindestrich erlaubt');
check(minimal.gender === 'other' && minimal.birthDate === undefined, 'Vorgabewerte');

const full = new Person('René', "O'Neil", { gender: 'man', birthDate: new Date('1990-05-17') });
check(full.gender === 'man', 'Optionen übernommen');

check(rejects(() => new Person('R2D2', 'Müller')), 'Ziffern abgelehnt');
check(rejects(() => new Person('   ', 'Müller')), 'nur Leerzeichen abgelehnt');
check(rejects(() => new Person(null as unknown as string, 'Müller')), 'null abgelehnt');
check(rejects(() => { minimal.lastName = '-Meier'; }), 'Setter prüft wie der Konstruktor');
check(minimal.name === 'Anna-Lena Müller', 'nach abgelehntem Setter unverändert');
console.log(`${minimal}\n${full}\nok`);

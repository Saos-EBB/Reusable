/*
 * Eigene Fehlerklassen (TypeScript-Gegenstück zu Javas geprüften und ungeprüften Ausnahmen)
 *
 * Wozu:      Eigene Fehlerklassen geben einem Fehler einen Namen, den der Aufrufer gezielt behandeln kann.
 *            TypeScript kennt keine geprüften Ausnahmen: jede Funktion kann alles werfen, der Compiler sagt
 *            nichts. Wer den Aufrufer zum Behandeln ZWINGEN will, gibt den Fehler als Wert zurück.
 * Ablauf:    1. Fehlerklasse von Error ableiten, name setzen, cause durchreichen.
 *            2. Im catch mit instanceof unterscheiden (es gibt nur EINEN catch-Block), Unbekanntes weiterwerfen.
 *            3. Für erwartbare Fälle ein Ergebnis-Typ { ok: true, value } | { ok: false, error }:
 *               das ist das Gegenstück zur geprüften Ausnahme.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/InvalidPersonNameException.java;
 *            eigenes Projekt (privat): calc/calc/NegativeNumberError.java, Calculator.java, CalculatorApp.java
 *            (Java-Originale, hier übertragen)
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node eigene-exceptions-geprueft-und-ungeprueft.ts
 * Geprüft:   ja, am 2026-11-15 mit node eigene-exceptions-geprueft-und-ungeprueft.ts
 */
import assert from 'node:assert/strict';

// ---------- "Ungeprüft": normale Fehlerklasse ----------
class InvalidNameError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options); // cause seit ES2022: die auslösende Ausnahme bleibt angehängt
    // Ohne diese Zeile steht in Logs und Stacktraces nur "Error: …".
    this.name = 'InvalidNameError';
  }
}

class NegativeNumberError extends Error {
  readonly value: number; // Daten zum Fehler als Feld, nicht nur im Text: der Aufrufer muss nichts parsen
  constructor(value: number) {
    super(`Wurzel aus negativer Zahl nicht möglich: ${value}`);
    this.name = 'NegativeNumberError';
    this.value = value;
  }
}

function requireName(name: string): string {
  if (name.trim() === '') throw new InvalidNameError('Name darf nicht leer sein');
  return name.trim();
}

// Umverpacken mit Ursache.
function parseConfig(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new InvalidNameError('Konfiguration ist kein gültiges JSON', { cause: err });
  }
}

// ---------- "Geprüft": Fehler als Rückgabewert ----------
// Der Rückgabetyp zwingt den Aufrufer, ok zu prüfen, bevor er an value kommt. Das leistet in Java "throws".
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

function squareRoot(a: number): Result<number, NegativeNumberError> {
  if (a < 0) return { ok: false, error: new NegativeNumberError(a) };
  return { ok: true, value: Math.sqrt(a) };
}

function runCalculator(inputs: string[]): string[] {
  const log: string[] = [];
  for (const text of inputs) {
    const value = Number(text);
    // Number('abc') wirft nicht, sondern liefert NaN. Eingaben also selbst prüfen (und '' wäre 0).
    if (text.trim() === '' || Number.isNaN(value)) { log.push('Fehler: ungültige Eingabe'); continue; }
    const result = squareRoot(value);
    // result.value ist hier noch nicht zugreifbar: erst nach der Prüfung von ok kennt der Compiler den Zweig.
    log.push(result.ok ? `sqrt = ${result.value}` : `Fehler: ${result.error.message}`);
  }
  return log;
}

// ---------- Demo ----------
assert.deepEqual(runCalculator(['9', 'abc', '-4', '2.25']), [
  'sqrt = 3',
  'Fehler: ungültige Eingabe',
  'Fehler: Wurzel aus negativer Zahl nicht möglich: -4',
  'sqrt = 1.5',
]);

// catch bekommt "unknown": geworfen werden kann alles, auch ein String. Speziell vor allgemein heißt hier:
// Reihenfolge der instanceof-Prüfungen, und was man nicht kennt, wird weitergeworfen statt verschluckt.
function describe(action: () => unknown): string {
  try {
    action();
    return 'kein Fehler';
  } catch (err) {
    if (err instanceof InvalidNameError) return `Name: ${err.message}`;
    if (err instanceof Error) return `Allgemein: ${err.message}`;
    throw err;
  }
}
assert.equal(describe(() => requireName('   ')), 'Name: Name darf nicht leer sein');
assert.equal(describe(() => { throw new RangeError('x'); }), 'Allgemein: x');
assert.throws(() => describe(() => { throw 'nur ein String'; }), /nur ein String/);

try {
  parseConfig('{kaputt');
  assert.fail('hätte werfen müssen');
} catch (err) {
  assert.ok(err instanceof InvalidNameError);
  assert.equal(err.name, 'InvalidNameError');
  assert.ok(err.cause instanceof SyntaxError); // die Ursache bleibt erhalten
}
console.log('ok');

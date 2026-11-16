/*
 * Ausnahmen und Kommazahlen testen (TypeScript, node:test)
 *
 * Wozu:      Prüfen, dass ein Aufruf den richtigen Fehler wirft (auch asynchron), und Kommazahlen mit
 *            Toleranz vergleichen. Entspricht `assertThrows` und `assertEquals(a, b, delta)` aus JUnit.
 * Ablauf:    1. `assert.throws(() => aufruf(), erwartung)`: Aufruf als Funktion übergeben.
 *            2. Erwartung als Klasse, RegExp oder Objekt `{ name, message }`.
 *            3. Async: `await assert.rejects(() => aufruf(), erwartung)`.
 *            4. Kommazahlen: eigener kleiner Helfer `assertClose`, weil `node:assert` keine Toleranz kennt.
 * Herkunft:  java-learning: ausbildung-uebungen/src/test/java/PM/PersonTest.java, PM/PMExTest.java,
 *            Shapes/TestWorking.java, Shapes/TestFailure.java (dort Java/JUnit 5; hier übertragen)
 * Braucht:   nichts außer Node (geprüft mit Node 22)
 * Starten:   node --test junit-ausnahmen-und-gleitkomma.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test junit-ausnahmen-und-gleitkomma.ts` und tsc --noEmit --strict
 *
 * Fallstricke:
 * - `assert.throws(new Circle(-3))` wirft schon beim Auswerten des Arguments. Immer `() => new Circle(-3)`.
 * - `assert.rejects` ohne `await` prüft nichts: der Test endet, bevor das Promise fertig ist.
 * - In JavaScript kann man alles werfen, auch Strings. Eigene Fehlerklassen werfen und auf die Klasse
 *   prüfen, sonst ist `instanceof` wertlos.
 * - Erwartungswerte unabhängig ausrechnen. Im Original stand als erwartete Kreisfläche für Radius 3 der
 *   Wert 18,85. Das ist der Umfang; die Formeln im Code waren vertauscht und der Test hat das festgeschrieben.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// ── Code unter Test ─────────────────────────────────────────────────────────

class InvalidRadiusError extends RangeError {
  constructor(radius: number) {
    super(`Radius darf nicht negativ sein: ${radius}`);
    this.name = 'InvalidRadiusError'; // sonst steht in Meldungen nur "RangeError"
  }
}

class Circle {
  readonly radius: number;
  constructor(radius: number) {
    if (!(radius >= 0)) throw new InvalidRadiusError(radius); // so geschrieben fängt es auch NaN
    this.radius = radius;
  }
  area(): number { return Math.PI * this.radius ** 2; }
  perimeter(): number { return 2 * Math.PI * this.radius; }
}

async function loadCircle(source: () => Promise<string>): Promise<Circle> {
  return new Circle(Number(await source()));
}

// ── Helfer für Kommazahlen ──────────────────────────────────────────────────

/** Wie `assertEquals(expected, actual, delta)` in JUnit: absolute Abweichung höchstens `delta`. */
function assertClose(actual: number, expected: number, delta: number, message?: string): void {
  // `!(... <= delta)` statt `> delta`: NaN fällt so ebenfalls durch.
  if (!(Math.abs(actual - expected) <= delta)) {
    assert.fail(message ?? `erwartet ${expected} ± ${delta}, bekommen ${actual}`);
  }
}

// ── Tests ───────────────────────────────────────────────────────────────────

test('negativer Radius wird im Konstruktor abgelehnt', () => {
  assert.throws(() => new Circle(-3), InvalidRadiusError);
  assert.throws(() => new Circle(Number.NaN), InvalidRadiusError);
});

test('Nachricht und Name lassen sich mitprüfen', () => {
  assert.throws(() => new Circle(-3), { name: 'InvalidRadiusError', message: /-3/ });
  // Oberklasse zählt wie in JUnit: InvalidRadiusError ist ein RangeError.
  assert.throws(() => new Circle(-3), RangeError);
});

test('wer den Fehler selbst untersuchen will, fängt ihn', () => {
  let caught: unknown;
  try { new Circle(-3); } catch (error) { caught = error; }
  assert.ok(caught instanceof InvalidRadiusError, 'es muss überhaupt geworfen worden sein');
  assert.equal(caught.message, 'Radius darf nicht negativ sein: -3');
});

test('asynchron: rejects mit await', async () => {
  await assert.rejects(() => loadCircle(async () => '-1'), InvalidRadiusError);
  await assert.rejects(() => loadCircle(async () => { throw new Error('Quelle nicht erreichbar'); }), /nicht erreichbar/);
});

test('gültige Eingaben werfen nicht', async () => {
  assert.doesNotThrow(() => new Circle(0));
  await assert.doesNotReject(() => loadCircle(async () => '2.5'));
});

test('Kommazahlen nie exakt vergleichen', () => {
  assert.notEqual(0.1 + 0.2, 0.3); // 0.30000000000000004
  assertClose(0.1 + 0.2, 0.3, 1e-9);
});

test('Fläche und Umfang, Erwartungswerte von Hand gerechnet', () => {
  const circle = new Circle(3);
  assertClose(circle.area(), 28.27, 0.01);      // π · 3² = 28,274...
  assertClose(circle.perimeter(), 18.85, 0.01); // 2 · π · 3 = 18,849...
});

test('der Helfer schlägt an: zu große Abweichung und NaN', () => {
  assert.throws(() => assertClose(28.27, 18.85, 0.01), assert.AssertionError);
  assert.throws(() => assertClose(Number.NaN, 1, 0.01), assert.AssertionError);
});

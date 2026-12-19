/*
 * Test-Grundgerüst in TypeScript (node:test): frisches Objekt je Test, Grundzusicherungen
 *
 * Wozu:      Grundgerüst einer Testdatei. Jeder Test prüft genau ein Verhalten und bekommt ein eigenes,
 *            frisches Objekt, damit kein Test vom Ergebnis eines anderen abhängt.
 *            Entspricht JUnit 5: @BeforeEach = beforeEach(), @Test = test(), @DisplayName = der Testname.
 * Ablauf:    1. `describe` bündelt die Tests, `beforeEach` legt das Objekt vor JEDEM Test neu an.
 *            2. Pro Verhalten ein `test(...)`: vorbereiten, ausführen, zusichern.
 *            3. Normalfälle: Größe nach Einfügen, Reihenfolge beim Entnehmen, mehrere entnehmen.
 *            4. Randfälle ausdrücklich: leere Queue, null, nicht vorhandener Eintrag, Groß-/Kleinschreibung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueueTest.java
 *            java-learning: ausbildung-uebungen/src/test/java/PM/PMTest.java (dort Java/JUnit 5)
 * Braucht:   nichts (Node 22, eingebautes node:test und node:assert/strict)
 * Starten:   node --test junit5-grundgeruest.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test junit5-grundgeruest.ts` (Node 22) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Reihenfolge ist hier umgekehrt zu JUnit: `assert.equal(tatsächlich, erwartet, meldung)`.
 * - `assert.equal` vergleicht Arrays und Objekte nach Referenz. Für Inhalte `assert.deepEqual` nehmen
 *   (das Gegenstück zu assertArrayEquals). Immer `node:assert/strict` importieren, sonst gilt `==`.
 * - `assert.throws(() => aufruf())`: der Aufruf steht in einer Funktion, sonst fliegt der Fehler vorher.
 *   Bei async-Code `await assert.rejects(...)`; ein vergessenes await lässt den Test grün durchlaufen.
 * - Vitest und Jest sehen fast gleich aus (`describe/beforeEach/test`, aber `expect(x).toBe(y)`).
 */

import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';

// ---- Code unter Test ------------------------------------------------------------------------------------

/** Warteschlange für Namen: vorne entnehmen, hinten anstellen. */
class NameQueue {
  private list: string[] = [];

  enqueue(name: string): void {
    this.list.push(name);
  }

  dequeue(): string {
    const first = this.list.shift();
    if (first === undefined) throw new RangeError('queue is empty');
    return first;
  }

  dequeueMany(count: number): string[] {
    return Array.from({ length: count }, () => this.dequeue());
  }

  /** Entfernt alle Einträge mit diesem Namen, Groß-/Kleinschreibung egal. null und Unbekanntes: nichts tun. */
  remove(name: string | null): void {
    if (name === null) return;
    this.list = this.list.filter((item) => item.toLowerCase() !== name.toLowerCase());
  }

  get size(): number {
    return this.list.length;
  }

  /** Kopie, damit Aufrufer (auch Tests) den inneren Zustand nicht verändern können. */
  items(): string[] {
    return [...this.list];
  }
}

// ---- Tests ----------------------------------------------------------------------------------------------

describe('NameQueue', () => {
  let queue: NameQueue;

  // Läuft vor jedem einzelnen Test. Ein `const queue = new NameQueue()` hier oben wäre dagegen für alle
  // Tests dasselbe Objekt.
  beforeEach(() => {
    queue = new NameQueue();
  });

  test('Einfügen erhöht die Größe', () => {
    queue.enqueue('Ada');
    queue.enqueue('Bob');

    assert.equal(queue.size, 2);
  });

  test('entnommen wird, wer zuerst kam', () => {
    queue.enqueue('Ada');
    queue.enqueue('Bob');

    const first = queue.dequeue();

    assert.equal(first, 'Ada', 'Das erste Element muss Ada sein.');
    assert.equal(queue.size, 1, 'Nach dem Entnehmen bleibt ein Element.');
  });

  test('mehrere entnehmen liefert ein Array in Einfüge-Reihenfolge', () => {
    for (const name of ['Ada', 'Bob', 'Cy']) queue.enqueue(name);

    assert.deepEqual(queue.dequeueMany(2), ['Ada', 'Bob']);
    assert.equal(queue.size, 1);
  });

  test('Entnehmen aus leerer Queue wirft', () => {
    assert.throws(() => queue.dequeue(), RangeError);
  });

  test('Entfernen ignoriert Groß-/Kleinschreibung', () => {
    queue.enqueue('Ada');

    queue.remove('ADA');

    assert.deepEqual(queue.items(), [], 'Nach dem Entfernen muss die Queue leer sein.');
  });

  test('Entfernen eines unbekannten Namens ändert nichts', () => {
    queue.enqueue('Ada');

    queue.remove('Zoe');

    assert.deepEqual(queue.items(), ['Ada']);
  });

  test('Entfernen von null stürzt nicht ab und ändert nichts', () => {
    queue.enqueue('Ada');

    assert.doesNotThrow(() => queue.remove(null));
    assert.equal(queue.size, 1);
  });

  test('jeder Test beginnt mit leerer Queue', () => {
    // Wäre die Queue zwischen den Tests geteilt, stünde hier je nach Reihenfolge etwas anderes.
    assert.equal(queue.size, 0);
  });
});

/*
 * Dynamisches Array mit Verdopplung (eigene ArrayList)
 * Wozu:      Zeigt, wie eine wachsende Liste auf einem Speicher fester Länge funktioniert. In TypeScript wächst
 *            ein normales Array von selbst; ein Float64Array aber nicht, daran lässt sich das Muster nachbauen.
 * Ablauf:    1. Kapazität (data.length) und Größe (size) getrennt führen.
 *            2. push: ist der Speicher voll, neuen mit doppelter Länge anlegen und umkopieren.
 *            3. insert: Elemente dahinter nach rechts schieben, removeAt: nach links schieben.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyList.java (Java, hier nach TypeScript übertragen)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node dynamisches-array-verdopplung.ts
 * Geprüft:   ja, am 2026-11-15 mit node dynamisches-array-verdopplung.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

export class DynamicArray {
  // Typed Array = Speicher fester Länge wie ein Java-Array. Startkapazität 1, damit man die Verdopplung früh sieht.
  private data = new Float64Array(1);
  private count = 0;

  get size(): number {
    return this.count;
  }

  /** Nur für die Demo; normalerweise bleibt die Kapazität verborgen. */
  get capacity(): number {
    return this.data.length;
  }

  /** Amortisiert O(1): Umkopiert wird nur bei 1, 2, 4, 8 ... Elementen, zusammen höchstens 2n Kopien. */
  push(value: number): void {
    if (this.count === this.data.length) this.grow();
    this.data[this.count++] = value;
  }

  /** pos === size ist erlaubt (anhängen), darum "pos > size". */
  insert(pos: number, value: number): void {
    if (!Number.isInteger(pos) || pos < 0 || pos > this.count) throw new RangeError(`Invalid index: ${pos}`);
    if (this.count === this.data.length) this.grow();
    // copyWithin verschiebt den Block [pos, count) um eins nach rechts und geht mit der Überlappung richtig um.
    // Von Hand wäre das eine Schleife von hinten nach vorn (vorwärts würde sie sich selbst überschreiben).
    this.data.copyWithin(pos + 1, pos, this.count);
    this.data[pos] = value;
    this.count++;
  }

  /** Lesen: idx === size ist NICHT erlaubt. Ohne Prüfung käme hier stillschweigend ein alter Wert oder undefined. */
  get(idx: number): number {
    this.checkIndex(idx);
    return this.data[idx]!;
  }

  removeAt(idx: number): number {
    this.checkIndex(idx);
    const removed = this.data[idx]!;
    this.data.copyWithin(idx, idx + 1, this.count); // Block dahinter um eins nach links
    this.count--;
    return removed;
  }

  /** Bei Zahlen reicht count = 0. Bei einem Objekt-Array müsste man die Plätze leeren, sonst bleiben die Objekte erreichbar. */
  clear(): void {
    this.count = 0;
  }

  toArray(): number[] {
    return Array.from(this.data.subarray(0, this.count)); // nur den belegten Teil, nicht die ganze Kapazität
  }

  private checkIndex(idx: number): void {
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.count) throw new RangeError(`Invalid index: ${idx}`);
  }

  private grow(): void {
    const bigger = new Float64Array(this.data.length * 2);
    bigger.set(this.data);
    this.data = bigger;
  }
}

// ---- Demo ----
const list = new DynamicArray();
for (let i = 1; i <= 5; i++) list.push(i * 10);
assert.equal(list.size, 5);
assert.equal(list.capacity, 8); // 1 -> 2 -> 4 -> 8

list.insert(0, 5);
list.insert(list.size, 60);
assert.deepEqual(list.toArray(), [5, 10, 20, 30, 40, 50, 60]);

assert.equal(list.removeAt(1), 10);
assert.equal(list.get(1), 20);
assert.throws(() => list.get(list.size), RangeError);

list.clear();
assert.equal(list.size, 0);
assert.equal(list.capacity, 8); // clear gibt den Speicher nicht zurück
console.log("ok");

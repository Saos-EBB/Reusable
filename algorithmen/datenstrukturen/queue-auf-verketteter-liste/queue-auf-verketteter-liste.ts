/*
 * Queue als Hülle um die verkettete Liste (Komposition)
 * Wozu:      Eine Warteschlange (FIFO) soll nur "hinten anstellen" und "vorn wegnehmen" können. Die Queue hält
 *            die Liste als privates Feld und reicht nur diese Operationen durch. In JS zusätzlich nützlich, weil
 *            Array.shift() O(n) kostet; auf einer verketteten Liste ist vorn Wegnehmen O(1).
 * Ablauf:    1. Eine kleine verkettete Liste (head, tail, size) ist privates Feld der Queue.
 *            2. enqueue -> hinten anhängen; dequeue -> vorn entfernen.
 *            3. dequeueMany(n) prüft ZUERST, ob n Elemente da sind, und entnimmt erst dann (alles oder nichts).
 *            4. Leere Queue ist ein Fehler mit klarer Meldung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueue.java (Java, hier nach TypeScript übertragen)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node queue-auf-verketteter-liste.ts
 * Geprüft:   ja, am 2026-11-15 mit node queue-auf-verketteter-liste.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

interface Node<T> {
  readonly value: T;
  next: Node<T> | null;
}

/** Die "große" Liste: sie kann mehr, als eine Queue darf (hier angedeutet durch insertFirst).
 *  Die vollständige Fassung steht unter datenstrukturen/verkettete-liste. */
class LinkedList<T> {
  private head: Node<T> | null = null;
  private tail: Node<T> | null = null;
  size = 0;

  append(value: T): void {
    const node: Node<T> = { value, next: null };
    if (this.tail) this.tail.next = node;
    else this.head = node;
    this.tail = node;
    this.size++;
  }

  insertFirst(value: T): void {
    this.head = { value, next: this.head };
    this.tail ??= this.head;
    this.size++;
  }

  removeFirst(): T | undefined {
    const node = this.head;
    if (!node) return undefined;
    this.head = node.next;
    if (!this.head) this.tail = null;
    this.size--;
    return node.value;
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let n = this.head; n; n = n.next) yield n.value;
  }
}

export class Queue<T> {
  // Komposition statt "extends LinkedList<T>": mit Vererbung hätte die Queue auch insertFirst(), jeder könnte
  // sich vordrängeln und die FIFO-Zusage wäre nichts wert. "#" ist echt privat (auch zur Laufzeit),
  // "private" von TypeScript nur zur Compile-Zeit.
  readonly #items = new LinkedList<T>();

  get size(): number {
    return this.#items.size;
  }

  enqueue(value: T): void {
    this.#items.append(value);
  }

  /** Größe prüfen statt den Rückgabewert auf undefined: undefined kann ein gültiges Element sein (Queue<T | undefined>). */
  dequeue(): T {
    if (this.#items.size === 0) throw new Error("Queue is empty!");
    return this.#items.removeFirst() as T;
  }

  /** Erst prüfen, dann entnehmen. Würde man n-mal dequeue() rufen und mittendrin scheitern, wären die ersten
   *  Elemente schon weg und der Aufrufer hätte sie nie bekommen. */
  dequeueMany(n: number): T[] {
    if (!Number.isInteger(n) || n < 0 || n > this.#items.size) {
      throw new RangeError(`Not enough elements in queue: wanted ${n}, have ${this.#items.size}`);
    }
    return Array.from({ length: n }, () => this.#items.removeFirst() as T);
  }

  toArray(): T[] {
    return [...this.#items]; // Kopie: wer sie ändert, ändert die Queue nicht
  }
}

// ---- Demo ----
const queue = new Queue<number>();
for (let i = 1; i <= 5; i++) queue.enqueue(i);

assert.equal(queue.dequeue(), 1); // FIFO
assert.deepEqual(queue.dequeueMany(2), [2, 3]);

assert.throws(() => queue.dequeueMany(3), RangeError); // nur 2 da
assert.deepEqual(queue.toArray(), [4, 5]); // fehlgeschlagener Aufruf hat nichts weggenommen

queue.dequeueMany(2);
assert.throws(() => queue.dequeue(), /empty/);
assert.equal("insertFirst" in queue, false); // die Listen-Methode ist von außen nicht erreichbar
queue.enqueue(9); // nach dem Leeren wieder benutzbar
assert.equal(queue.dequeue(), 9);
console.log("ok");

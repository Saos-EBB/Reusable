/*
 * Verkettete Liste, Variante: doppelt verkettet mit head/tail (generisch)
 * Wozu:      Liste, bei der Einfügen und Entfernen an beiden Enden O(1) kostet, weil jeder Knoten Vorgänger und
 *            Nachfolger kennt. In JS vor allem als Queue nützlich: Array.shift() ist O(n), removeFirst() hier O(1).
 *            Die einfache Vorstufe steht in verkettete-liste.einfach.ts.
 * Ablauf:    1. Knoten mit value, prev, next; die Liste merkt sich head, tail und size.
 *            2. Anhängen: neuen Knoten hinter tail hängen, tail weiterrücken.
 *            3. Einfügen/Entfernen in der Mitte: Knoten vom näheren Ende aus suchen, Zeiger umhängen.
 *            4. Ränder gesondert behandeln: leere Liste, Index 0, Index size, letztes Element.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyDoubleLinkedList.java, datastructures/Node.java (Java)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node verkettete-liste.doppelt.ts
 * Geprüft:   ja, am 2026-11-15 mit node verkettete-liste.doppelt.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

// Nicht exportiert: Knoten bleiben ein Detail. Wer sie nach außen gibt, erlaubt dem Aufrufer, an next/prev zu
// drehen, ohne dass size es merkt.
interface Node<T> {
  value: T;
  prev: Node<T> | null;
  next: Node<T> | null;
}

export class DoublyLinkedList<T> implements Iterable<T> {
  private head: Node<T> | null = null;
  private tail: Node<T> | null = null;
  private count = 0;

  get size(): number {
    return this.count;
  }

  /** Hinten anhängen, O(1) dank tail. */
  push(value: T): void {
    const node: Node<T> = { value, prev: this.tail, next: null };
    if (this.tail) this.tail.next = node;
    else this.head = node; // leere Liste: der Knoten ist Anfang UND Ende
    this.tail = node;
    this.count++;
  }

  /** Einfügen vor dem Element an idx; idx === size heißt anhängen. */
  insert(idx: number, value: T): void {
    if (!Number.isInteger(idx) || idx < 0 || idx > this.count) throw new RangeError(`Index out of bounds: ${idx}`);
    if (idx === this.count) return this.push(value); // deckt auch die leere Liste ab
    const after = this.nodeAt(idx);
    const node: Node<T> = { value, prev: after.prev, next: after };
    if (after.prev) after.prev.next = node;
    else this.head = node; // ganz vorn: kein Vorgänger, head rückt um
    after.prev = node;
    this.count++;
  }

  get(idx: number): T {
    this.checkIndex(idx);
    return this.nodeAt(idx).value;
  }

  /** undefined bei leerer Liste, wie Array.shift(). (Die Java-Fassung wirft; in JS ist undefined üblicher.) */
  removeFirst(): T | undefined {
    const node = this.head;
    if (!node) return undefined;
    this.head = node.next;
    if (this.head) this.head.prev = null;
    else this.tail = null; // letztes Element entfernt: head UND tail müssen null werden
    this.count--;
    return node.value;
  }

  removeLast(): T | undefined {
    const node = this.tail;
    if (!node) return undefined;
    this.tail = node.prev;
    if (this.tail) this.tail.next = null;
    else this.head = null;
    this.count--;
    return node.value;
  }

  removeAt(idx: number): T {
    this.checkIndex(idx);
    const node = this.nodeAt(idx);
    // Ränder an die Spezialfälle abgeben; danach hat der Knoten sicher zwei Nachbarn.
    if (!node.prev) this.removeFirst();
    else if (!node.next) this.removeLast();
    else {
      node.prev.next = node.next;
      node.next.prev = node.prev;
      this.count--;
    }
    return node.value;
  }

  /** Iterator: damit funktionieren for...of, [...list] und Array.from(list). */
  *[Symbol.iterator](): Iterator<T> {
    for (let n = this.head; n; n = n.next) yield n.value;
  }

  /** Läuft über die prev-Zeiger. Als Probe: vergisst eine Methode einen prev-Zeiger, stimmt die Vorwärtsrichtung
   *  noch, diese aber nicht. */
  *reversed(): IterableIterator<T> {
    for (let n = this.tail; n; n = n.prev) yield n.value;
  }

  /** Vom näheren Ende loslaufen: höchstens size/2 Schritte. */
  private nodeAt(idx: number): Node<T> {
    let node: Node<T>;
    if (idx < this.count / 2) {
      node = this.head!;
      for (let i = 0; i < idx; i++) node = node.next!;
    } else {
      node = this.tail!;
      for (let i = this.count - 1; i > idx; i--) node = node.prev!;
    }
    return node;
  }

  private checkIndex(idx: number): void {
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.count) throw new RangeError(`Index out of bounds: ${idx}`);
  }
}

// ---- Demo ----
const list = new DoublyLinkedList<string>();
list.push("b");
list.push("d");
list.insert(0, "a");
list.insert(2, "c");
list.insert(list.size, "e");
assert.deepEqual([...list], ["a", "b", "c", "d", "e"]);
assert.deepEqual([...list.reversed()], ["e", "d", "c", "b", "a"]);
assert.equal(list.get(1), "b");
assert.equal(list.get(3), "d");

assert.equal(list.removeAt(2), "c");
assert.equal(list.removeFirst(), "a");
assert.equal(list.removeLast(), "e");
assert.deepEqual([...list.reversed()], ["d", "b"]);

list.removeAt(1);
list.removeAt(0); // letztes Element
assert.equal(list.size, 0);
assert.equal(list.removeFirst(), undefined);
list.push("x"); // nach dem Leeren wieder benutzbar
assert.deepEqual([...list.reversed()], ["x"]);
assert.throws(() => list.get(1), RangeError);
console.log("ok");

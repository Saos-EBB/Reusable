/*
 * Verkettete Liste, Variante: einfach verkettet (Vorstufe, mit den typischen Fehlern)
 * Wozu:      Kleinste Form der verketteten Liste: jeder Knoten kennt nur seinen Nachfolger. Zeigt, warum Anhängen
 *            und hinten Entfernen hier teuer sind und welche Fehler beim ersten Versuch fast immer passieren.
 *            Das Gegenstück mit prev-Zeiger steht in verkettete-liste.doppelt.ts.
 * Ablauf:    1. Knoten mit value und next; die Liste merkt sich nur head und size.
 *            2. Anhängen: die ganze Kette bis zum letzten Knoten ablaufen (O(n)).
 *            3. Einfügen/Entfernen an idx: bis zum VORGÄNGER (idx - 1) laufen, nur er hat den Zeiger zum Umhängen.
 *            4. Hinten entfernen: den vorletzten Knoten suchen.
 * Herkunft:  eigenes Projekt (privat): LinkedList/src/MyLinkedList.java, LinkedList/src/Node.java (Java)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node verkettete-liste.einfach.ts
 * Geprüft:   ja, am 2026-11-15 mit node verkettete-liste.einfach.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

interface Node<T> {
  readonly value: T;
  next: Node<T> | null;
}

export class SinglyLinkedList<T> implements Iterable<T> {
  // SO NICHT: ein Feld "tail" anlegen und nur in manchen Methoden pflegen (das Original setzte es beim Anhängen
  // nie). Entweder in JEDER ändernden Methode nachführen oder, wie hier, weglassen.
  private head: Node<T> | null = null;
  private count = 0;

  get size(): number {
    return this.count;
  }

  /** O(n): ohne tail jedes Mal bis ans Ende laufen. n-mal anhängen kostet O(n²). */
  push(value: T): void {
    const node: Node<T> = { value, next: null };
    if (!this.head) {
      this.head = node;
    } else {
      let last = this.head;
      while (last.next) last = last.next;
      last.next = node;
    }
    this.count++;
  }

  /** Einfügen vor dem Element an idx; idx === size heißt anhängen. */
  insert(idx: number, value: T): void {
    if (!Number.isInteger(idx) || idx < 0 || idx > this.count) throw new RangeError(`Index out of bounds: ${idx}`);
    if (idx === 0) {
      this.head = { value, next: this.head };
    } else {
      // SO NICHT: bis idx laufen. Dann steht man AUF dem Knoten idx und fügt eine Stelle zu weit hinten ein.
      // SO RICHTIG: bis idx - 1, zum Vorgänger.
      const before = this.nodeAt(idx - 1);
      // Der neue Knoten bekommt before.next, BEVOR before umgebogen wird. Andersherum wäre der Rest verloren.
      before.next = { value, next: before.next };
    }
    this.count++;
  }

  /** SO NICHT: "idx > size" prüfen; dann ist idx === size erlaubt und liefert einen Absturz statt eines Werts.
   *  Lesen und Entfernen brauchen ">=", nur Einfügen darf "=== size". */
  get(idx: number): T {
    this.checkIndex(idx);
    return this.nodeAt(idx).value;
  }

  removeFirst(): T | undefined {
    const node = this.head;
    if (!node) return undefined; // nichts auf die Konsole schreiben (Original: "Liste leer"), der Aufrufer entscheidet
    this.head = node.next;
    this.count--;
    return node.value;
  }

  /** O(n): man braucht den VORLETZTEN Knoten, und zurücklaufen geht nicht. */
  removeLast(): T | undefined {
    if (!this.head?.next) return this.removeFirst(); // leer oder nur ein Element
    let current = this.head;
    while (current.next?.next) current = current.next;
    const value = current.next!.value;
    current.next = null;
    this.count--;
    return value;
  }

  removeAt(idx: number): T {
    this.checkIndex(idx);
    if (idx === 0) return this.removeFirst() as T;
    const before = this.nodeAt(idx - 1);
    const removed = before.next!;
    before.next = removed.next; // gilt auch fürs letzte Element (removed.next ist dann null)
    this.count--;
    return removed.value;
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let n = this.head; n; n = n.next) yield n.value;
  }

  /** SO NICHT: vor jedes Element ", " setzen und den Überschuss am Anfang wieder wegschneiden.
   *  SO RICHTIG: join. Die leere Liste ist "[]", kein Sonderwort. */
  toString(): string {
    return `[${[...this].join(", ")}]`;
  }

  private nodeAt(idx: number): Node<T> {
    let node = this.head!;
    for (let i = 0; i < idx; i++) node = node.next!;
    return node;
  }

  private checkIndex(idx: number): void {
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.count) throw new RangeError(`Index out of bounds: ${idx}`);
  }
}

// ---- Demo ----
const list = new SinglyLinkedList<number>();
assert.equal(String(list), "[]");
list.push(10);
list.push(30);
list.insert(1, 20); // genau zwischen 10 und 30
list.insert(0, 5);
list.insert(list.size, 40);
assert.equal(String(list), "[5, 10, 20, 30, 40]");

assert.equal(list.removeAt(2), 20);
assert.equal(list.removeLast(), 40);
assert.equal(list.removeFirst(), 5);
assert.equal(String(list), "[10, 30]");
assert.equal(list.removeAt(1), 30);
assert.equal(list.removeLast(), 10);
assert.equal(list.size, 0);
assert.equal(list.removeLast(), undefined);
assert.throws(() => list.get(0), RangeError);
console.log("ok");

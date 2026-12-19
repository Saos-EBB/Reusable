/*
 * Stack auf wachsendem Array
 * Wozu:      Stapel (LIFO) für Zahlen, wie ihn ein UPN-Rechner braucht: push, pop, peek und ein Blick auf tiefere
 *            Ebenen, ohne sie zu entfernen.
 * Ablauf:    1. Werte liegen in einem Array; das oberste Element steht am Ende.
 *            2. push/pop arbeiten nur am Ende, beides O(1). Das JS-Array wächst von selbst (intern Verdopplung,
 *               von Hand gezeigt in ../dynamisches-array-verdopplung).
 *            3. peek(i): von oben zählen, also Index length - 1 - i.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyStack.java (Java, hier nach TypeScript übertragen)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node stack-auf-array.ts
 * Geprüft:   ja, am 2026-11-15 mit node stack-auf-array.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

/** Eigene Fehlerklasse: "leer" ist ein falscher Zustand, kein falsches Argument (dafür RangeError). */
export class EmptyStackError extends Error {}

export class Stack {
  // Das Array bleibt privat: nur so ist garantiert, dass niemand in der Mitte liest oder schreibt.
  private readonly items: number[] = [];

  get size(): number {
    return this.items.length;
  }

  push(value: number): void {
    this.items.push(value);
  }

  /** Array.prototype.pop liefert auf einem leeren Array stillschweigend undefined. Im Rechner würde daraus NaN,
   *  und der Fehler fiele erst viel später auf. Darum hier ausdrücklich werfen. */
  pop(): number {
    const top = this.items.pop();
    if (top === undefined) throw new EmptyStackError("Stack empty!");
    return top;
  }

  /** 0 = oberstes Element, 1 = das darunter. */
  peek(indexFromTop = 0): number {
    if (this.items.length === 0 && indexFromTop === 0) throw new EmptyStackError("Stack empty!");
    const value = Number.isInteger(indexFromTop) && indexFromTop >= 0
      ? this.items[this.items.length - 1 - indexFromTop]
      : undefined;
    if (value === undefined) throw new RangeError(`Invalid index for peek: ${indexFromTop}`);
    return value;
  }

  clear(): void {
    this.items.length = 0;
  }
}

// ---- Demo ----
const stack = new Stack();
stack.push(3);
stack.push(4);
stack.push(5);
assert.equal(stack.peek(), 5);
assert.equal(stack.peek(2), 3);

// UPN: "3 4 5 + *" -> 3 * (4 + 5)
stack.push(stack.pop() + stack.pop());
stack.push(stack.pop() * stack.pop());
assert.equal(stack.pop(), 27);
assert.equal(stack.size, 0);

assert.throws(() => stack.pop(), EmptyStackError);
assert.throws(() => stack.peek(), EmptyStackError);
stack.push(1);
assert.throws(() => stack.peek(1), RangeError);
console.log("ok");

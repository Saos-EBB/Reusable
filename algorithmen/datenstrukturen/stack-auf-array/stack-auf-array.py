"""
Stack auf wachsendem Array
Wozu:      Stapel (LIFO) für Zahlen, wie ihn ein UPN-Rechner braucht: push, pop, peek und ein Blick auf tiefere
           Ebenen, ohne sie zu entfernen.
Ablauf:    1. Werte liegen in einer list; das oberste Element steht am Ende.
           2. push/pop arbeiten nur am Ende, beides O(1). Die list wächst von selbst (intern Überallokation,
              von Hand gezeigt in ../dynamisches-array-verdopplung).
           3. peek(i): von oben zählen, also Index len - 1 - i.
Herkunft:  eigenes Projekt (privat): RPNRechner/MyStack.java (Java, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 stack-auf-array.py
Geprüft:   ja, am 2026-11-15 mit python3 stack-auf-array.py
"""


class EmptyStackError(Exception):
    """'Leer' ist ein falscher Zustand des Stacks, kein falscher Index. Darum eine eigene Fehlerart."""


class Stack:
    def __init__(self) -> None:
        self._items: list[float] = []  # privat: niemand soll in der Mitte lesen oder schreiben

    def __len__(self) -> int:
        return len(self._items)

    def push(self, value: float) -> None:
        self._items.append(value)

    def pop(self) -> float:
        if not self._items:
            # list.pop würde IndexError("pop from empty list") werfen. Das verrät die Innereien und lässt sich
            # nicht von einem falschen peek-Index unterscheiden.
            raise EmptyStackError("stack empty")
        return self._items.pop()

    def peek(self, index_from_top: int = 0) -> float:
        """0 = oberstes Element, 1 = das darunter."""
        if not self._items and index_from_top == 0:
            raise EmptyStackError("stack empty")
        # Ausdrücklich prüfen: ein negativer Index wäre in Python gültig und würde vom Boden her lesen.
        if index_from_top < 0 or index_from_top >= len(self._items):
            raise IndexError(f"invalid index for peek: {index_from_top}")
        return self._items[len(self._items) - 1 - index_from_top]

    def clear(self) -> None:
        self._items.clear()


if __name__ == "__main__":
    stack = Stack()
    for v in (3, 4, 5):
        stack.push(v)
    assert stack.peek() == 5 and stack.peek(2) == 3

    # UPN: "3 4 5 + *" -> 3 * (4 + 5)
    stack.push(stack.pop() + stack.pop())
    stack.push(stack.pop() * stack.pop())
    assert stack.pop() == 27 and len(stack) == 0

    for call, error in ((stack.pop, EmptyStackError), (stack.peek, EmptyStackError), (lambda: stack.peek(1), IndexError)):
        try:
            call()
            raise AssertionError("Fehler erwartet")
        except error:
            pass
    print("ok")

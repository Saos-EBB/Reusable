"""
Verkettete Liste, Variante: einfach verkettet (Vorstufe, mit den typischen Fehlern)
Wozu:      Kleinste Form der verketteten Liste: jeder Knoten kennt nur seinen Nachfolger. Zeigt, warum Anhängen
           und hinten Entfernen hier teuer sind und welche Fehler beim ersten Versuch fast immer passieren.
           Das Gegenstück mit prev-Zeiger steht in verkettete-liste.doppelt.py.
Ablauf:    1. Knoten mit value und next; die Liste merkt sich nur head und size.
           2. Anhängen: die ganze Kette bis zum letzten Knoten ablaufen (O(n)).
           3. Einfügen/Entfernen an idx: bis zum VORGÄNGER (idx - 1) laufen, nur er hat den Zeiger zum Umhängen.
           4. Hinten entfernen: den vorletzten Knoten suchen.
Herkunft:  eigenes Projekt (privat): LinkedList/src/MyLinkedList.java, LinkedList/src/Node.java (Java)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 verkettete-liste.einfach.py
Geprüft:   ja, am 2026-11-15 mit python3 verkettete-liste.einfach.py
"""
from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Generic, TypeVar

T = TypeVar("T")


@dataclass(slots=True)
class _Node(Generic[T]):
    value: T
    next: _Node[T] | None = None


class SinglyLinkedList(Generic[T]):
    def __init__(self) -> None:
        # SO NICHT: ein Feld "tail" anlegen und nur in manchen Methoden pflegen (das Original setzte es beim
        # Anhängen nie). Entweder in JEDER ändernden Methode nachführen oder, wie hier, weglassen.
        self._head: _Node[T] | None = None
        self._size = 0

    def __len__(self) -> int:
        return self._size

    def append(self, value: T) -> None:
        """O(n): ohne tail jedes Mal bis ans Ende laufen. n-mal anhängen kostet O(n²)."""
        node = _Node(value)
        if self._head is None:
            self._head = node
        else:
            last = self._head
            while last.next is not None:
                last = last.next
            last.next = node
        self._size += 1

    def insert(self, idx: int, value: T) -> None:
        """Einfügen vor dem Element an idx; idx == size heißt anhängen."""
        if idx < 0 or idx > self._size:
            raise IndexError(f"index out of bounds: {idx}")
        if idx == 0:
            self._head = _Node(value, self._head)
        else:
            # SO NICHT: bis idx laufen. Dann steht man AUF dem Knoten idx und fügt eine Stelle zu weit hinten ein.
            # SO RICHTIG: bis idx - 1, zum Vorgänger.
            before = self._node_at(idx - 1)
            # Der neue Knoten bekommt before.next, BEVOR before umgebogen wird. Andersherum wäre der Rest verloren.
            before.next = _Node(value, before.next)
        self._size += 1

    def __getitem__(self, idx: int) -> T:
        # SO NICHT: "idx > size" prüfen; dann ist idx == size erlaubt und endet in einem AttributeError auf None.
        # Lesen und Entfernen brauchen ">=", nur Einfügen darf "== size".
        self._check(idx)
        return self._node_at(idx).value

    def pop_first(self) -> T:
        # Nichts ausgeben (Original: print "Liste leer" und None zurück). Der Aufrufer bekommt eine Ausnahme.
        if self._head is None:
            raise IndexError("pop from empty list")
        node = self._head
        self._head = node.next
        self._size -= 1
        return node.value

    def pop_last(self) -> T:
        """O(n): man braucht den VORLETZTEN Knoten, und zurücklaufen geht nicht."""
        if self._head is None or self._head.next is None:
            return self.pop_first()  # leer (wirft) oder nur ein Element
        current = self._head
        while current.next.next is not None:
            current = current.next
        value = current.next.value
        current.next = None
        self._size -= 1
        return value

    def pop(self, idx: int) -> T:
        self._check(idx)
        if idx == 0:
            return self.pop_first()
        before = self._node_at(idx - 1)
        removed = before.next
        before.next = removed.next  # gilt auch fürs letzte Element (removed.next ist dann None)
        self._size -= 1
        return removed.value

    def __iter__(self) -> Iterator[T]:
        node = self._head
        while node is not None:
            yield node.value
            node = node.next

    def __str__(self) -> str:
        # SO NICHT: vor jedes Element ", " setzen und den Überschuss vorn wieder wegschneiden. SO RICHTIG: join.
        # Die leere Liste ist "[]", kein Sonderwort.
        return "[" + ", ".join(str(v) for v in self) + "]"

    def _node_at(self, idx: int) -> _Node[T]:
        node = self._head
        for _ in range(idx):
            node = node.next
        return node

    def _check(self, idx: int) -> None:
        if idx < 0 or idx >= self._size:
            raise IndexError(f"index out of bounds: {idx}")


if __name__ == "__main__":
    lst: SinglyLinkedList[int] = SinglyLinkedList()
    assert str(lst) == "[]"
    lst.append(10)
    lst.append(30)
    lst.insert(1, 20)  # genau zwischen 10 und 30
    lst.insert(0, 5)
    lst.insert(len(lst), 40)
    assert str(lst) == "[5, 10, 20, 30, 40]"

    assert lst.pop(2) == 20 and lst.pop_last() == 40 and lst.pop_first() == 5
    assert str(lst) == "[10, 30]" and len(lst) == 2
    assert lst.pop(1) == 30 and lst.pop_last() == 10 and len(lst) == 0
    for call in (lambda: lst[0], lst.pop_last):
        try:
            call()
            raise AssertionError("IndexError erwartet")
        except IndexError:
            pass
    print("ok")

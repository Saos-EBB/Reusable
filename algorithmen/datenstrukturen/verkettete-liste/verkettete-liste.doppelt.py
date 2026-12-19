"""
Verkettete Liste, Variante: doppelt verkettet mit head/tail
Wozu:      Liste, bei der Einfügen und Entfernen an beiden Enden O(1) kostet, weil jeder Knoten Vorgänger und
           Nachfolger kennt. Im Alltag nimmt man collections.deque (dasselbe Prinzip, in C); das hier ist zum
           Verstehen. Die einfache Vorstufe steht in verkettete-liste.einfach.py.
Ablauf:    1. Knoten mit value, prev, next; die Liste merkt sich head, tail und size.
           2. Anhängen: neuen Knoten hinter tail hängen, tail weiterrücken.
           3. Einfügen/Entfernen in der Mitte: Knoten vom näheren Ende aus suchen, Zeiger umhängen.
           4. Ränder gesondert behandeln: leere Liste, Index 0, Index size, letztes Element.
Herkunft:  eigenes Projekt (privat): datastructures/MyDoubleLinkedList.java, datastructures/Node.java (Java)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 verkettete-liste.doppelt.py
Geprüft:   ja, am 2026-11-15 mit python3 verkettete-liste.doppelt.py
"""
from __future__ import annotations

from collections.abc import Iterator
from typing import Generic, TypeVar

T = TypeVar("T")


class _Node(Generic[T]):
    # Unterstrich = privat. Knoten gehen nie nach außen, sonst kann ein Aufrufer an next/prev drehen,
    # ohne dass size es merkt. __slots__ spart pro Knoten das dict (bei vielen Knoten spürbar).
    __slots__ = ("value", "prev", "next")

    def __init__(self, value: T) -> None:
        self.value = value
        self.prev: _Node[T] | None = None
        self.next: _Node[T] | None = None


class DoublyLinkedList(Generic[T]):
    def __init__(self) -> None:
        self._head: _Node[T] | None = None
        self._tail: _Node[T] | None = None
        self._size = 0

    def __len__(self) -> int:
        return self._size

    def append(self, value: T) -> None:
        """Hinten anhängen, O(1) dank tail."""
        node = _Node(value)
        if self._tail is None:
            self._head = self._tail = node  # leere Liste: der Knoten ist Anfang UND Ende
        else:
            node.prev = self._tail
            self._tail.next = node
            self._tail = node
        self._size += 1

    def insert(self, idx: int, value: T) -> None:
        """Einfügen vor dem Element an idx; idx == size heißt anhängen."""
        if idx < 0 or idx > self._size:
            raise IndexError(f"index out of bounds: {idx}")
        if idx == self._size:  # deckt auch die leere Liste ab
            self.append(value)
            return
        after = self._node_at(idx)
        node = _Node(value)
        node.next = after
        node.prev = after.prev
        if after.prev is None:
            self._head = node  # ganz vorn: kein Vorgänger, head rückt um
        else:
            after.prev.next = node
        after.prev = node
        self._size += 1

    def __getitem__(self, idx: int) -> T:
        self._check(idx)
        return self._node_at(idx).value

    def pop_first(self) -> T:
        if self._head is None:
            raise IndexError("pop from empty list")
        node = self._head
        self._head = node.next
        if self._head is None:
            self._tail = None  # letztes Element entfernt: head UND tail müssen None werden
        else:
            self._head.prev = None
        self._size -= 1
        return node.value

    def pop_last(self) -> T:
        if self._tail is None:
            raise IndexError("pop from empty list")
        node = self._tail
        self._tail = node.prev
        if self._tail is None:
            self._head = None
        else:
            self._tail.next = None
        self._size -= 1
        return node.value

    def pop(self, idx: int) -> T:
        self._check(idx)
        if idx == 0:  # Ränder an die Spezialfälle abgeben,
            return self.pop_first()
        if idx == self._size - 1:  # danach hat der Knoten sicher zwei Nachbarn
            return self.pop_last()
        node = self._node_at(idx)
        node.prev.next = node.next
        node.next.prev = node.prev
        self._size -= 1
        return node.value

    def __iter__(self) -> Iterator[T]:
        node = self._head
        while node is not None:
            yield node.value
            node = node.next

    def __reversed__(self) -> Iterator[T]:
        """Läuft über die prev-Zeiger. Als Probe: fehlt irgendwo ein prev-Zeiger, stimmt nur noch vorwärts."""
        node = self._tail
        while node is not None:
            yield node.value
            node = node.prev

    def _node_at(self, idx: int) -> _Node[T]:
        """Vom näheren Ende loslaufen: höchstens size/2 Schritte."""
        if idx < self._size // 2:
            node = self._head
            for _ in range(idx):
                node = node.next
        else:
            node = self._tail
            for _ in range(self._size - 1 - idx):
                node = node.prev
        return node

    def _check(self, idx: int) -> None:
        if idx < 0 or idx >= self._size:
            raise IndexError(f"index out of bounds: {idx}")


if __name__ == "__main__":
    lst: DoublyLinkedList[str] = DoublyLinkedList()
    lst.append("b")
    lst.append("d")
    lst.insert(0, "a")
    lst.insert(2, "c")
    lst.insert(len(lst), "e")
    assert list(lst) == ["a", "b", "c", "d", "e"]
    assert list(reversed(lst)) == ["e", "d", "c", "b", "a"]
    assert lst[1] == "b" and lst[3] == "d"

    assert lst.pop(2) == "c"
    assert lst.pop_first() == "a" and lst.pop_last() == "e"
    assert list(reversed(lst)) == ["d", "b"]

    lst.pop(1)
    lst.pop(0)  # letztes Element
    assert len(lst) == 0 and list(lst) == []
    lst.append("x")  # nach dem Leeren wieder benutzbar
    assert list(reversed(lst)) == ["x"]
    try:
        lst[1]
        raise AssertionError("lst[size] muss IndexError werfen")
    except IndexError:
        pass
    print("ok")

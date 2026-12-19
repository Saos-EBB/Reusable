"""
Queue als Hülle um die verkettete Liste (Komposition)
Wozu:      Eine Warteschlange (FIFO) soll nur "hinten anstellen" und "vorn wegnehmen" können. Die Queue hält
           die Liste als privates Attribut und reicht nur diese Operationen durch, statt von ihr zu erben.
Ablauf:    1. collections.deque (intern eine doppelt verkettete Liste aus Blöcken) ist privates Attribut.
           2. enqueue -> hinten anhängen; dequeue -> vorn entfernen (beides O(1); list.pop(0) wäre O(n)).
           3. dequeue_many(n) prüft ZUERST, ob n Elemente da sind, und entnimmt erst dann (alles oder nichts).
           4. Leere Queue ist ein Fehler mit eigener Ausnahme.
Herkunft:  eigenes Projekt (privat): datastructures/MyQueue.java (Java, dort um die eigene Liste gebaut; die eigene
           Liste steht im Nachschlagewerk unter datenstrukturen/verkettete-liste)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 queue-auf-verketteter-liste.py
Geprüft:   ja, am 2026-11-15 mit python3 queue-auf-verketteter-liste.py
"""
from collections import deque
from typing import Generic, TypeVar

T = TypeVar("T")


class QueueEmptyError(Exception):
    """Eigene Ausnahme, damit der Aufrufer nicht den IndexError der inneren deque abfangen muss."""


class Queue(Generic[T]):
    def __init__(self) -> None:
        # Komposition statt "class Queue(deque)": mit Vererbung hätte die Queue auch appendleft(), insert(), pop()
        # und Indexzugriff. Jeder könnte sich vordrängeln und die FIFO-Zusage wäre nichts wert.
        self._items: deque[T] = deque()

    def __len__(self) -> int:
        return len(self._items)

    def enqueue(self, value: T) -> None:
        self._items.append(value)

    def dequeue(self) -> T:
        if not self._items:
            raise QueueEmptyError("queue is empty")
        return self._items.popleft()

    def dequeue_many(self, n: int) -> list[T]:
        # Erst prüfen, dann entnehmen. Würde man n-mal dequeue() rufen und mittendrin scheitern, wären die ersten
        # Elemente schon weg und der Aufrufer hätte sie nie bekommen.
        if n < 0 or n > len(self._items):
            raise ValueError(f"not enough elements in queue: wanted {n}, have {len(self._items)}")
        return [self._items.popleft() for _ in range(n)]

    def __repr__(self) -> str:
        return f"Queue({list(self._items)})"


if __name__ == "__main__":
    queue: Queue[int] = Queue()
    for i in range(1, 6):
        queue.enqueue(i)

    assert queue.dequeue() == 1  # FIFO
    assert queue.dequeue_many(2) == [2, 3]

    try:
        queue.dequeue_many(3)  # nur 2 da
        raise AssertionError("ValueError erwartet")
    except ValueError:
        pass
    assert repr(queue) == "Queue([4, 5])"  # fehlgeschlagener Aufruf hat nichts weggenommen

    queue.dequeue_many(2)
    try:
        queue.dequeue()
        raise AssertionError("QueueEmptyError erwartet")
    except QueueEmptyError:
        pass
    assert not hasattr(queue, "appendleft")  # Listen-Methoden sind nicht Teil der Queue
    print("ok")

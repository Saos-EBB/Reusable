"""
Test-Grundgerüst in Python (unittest): frisches Objekt je Test, Grundzusicherungen

Wozu:      Grundgerüst einer Testklasse. Jeder Test prüft genau ein Verhalten und bekommt ein eigenes,
           frisches Objekt, damit kein Test vom Ergebnis eines anderen abhängt.
           Entspricht JUnit 5: @BeforeEach = setUp(), @Test = Methode mit Namen test_*.
Ablauf:    1. Klasse erbt von unittest.TestCase, setUp() legt das Objekt vor JEDEM Test neu an.
           2. Pro Verhalten eine Methode test_*: vorbereiten, ausführen, zusichern.
           3. Normalfälle: Größe nach Einfügen, Reihenfolge beim Entnehmen, mehrere entnehmen.
           4. Randfälle ausdrücklich: leere Queue, None, nicht vorhandener Eintrag, Groß-/Kleinschreibung.
Herkunft:  eigenes Projekt (privat): datastructures/MyQueueTest.java
           java-learning: ausbildung-uebungen/src/test/java/PM/PMTest.java (dort Java/JUnit 5)
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python junit5-grundgeruest.py -v
Geprüft:   ja, am 2026-11-16 mit `python3 junit5-grundgeruest.py -v` (Python 3.13)

Fallstricke:
- Methoden, deren Name nicht mit `test` beginnt, werden stillschweigend NICHT ausgeführt.
- `assertEqual(erwartet, tatsächlich, meldung)`: Reihenfolge einhalten, sonst ist die Fehlermeldung verdreht.
- Listen vergleicht Python mit `==` nach Inhalt, ein eigenes assertArrayEquals wie in Java braucht es nicht.
- Kein Gegenstück zu assertDoesNotThrow: der Aufruf steht einfach im Test, eine Ausnahme macht ihn rot.
- Mit pytest ginge dasselbe ohne Klasse: `@pytest.fixture def queue(): return NameQueue()` und der Test
  nimmt `queue` als Parameter; Zusicherungen sind dann schlichte `assert`, Ausnahmen `pytest.raises(...)`.
"""

import unittest


# ---- Code unter Test -------------------------------------------------------------------------------------

class NameQueue:
    """Warteschlange für Namen: vorne entnehmen, hinten anstellen."""

    def __init__(self) -> None:
        self._items: list[str] = []

    def enqueue(self, name: str) -> None:
        self._items.append(name)

    def dequeue(self) -> str:
        if not self._items:
            raise IndexError("queue is empty")
        return self._items.pop(0)

    def dequeue_many(self, count: int) -> list[str]:
        return [self.dequeue() for _ in range(count)]

    def remove(self, name: str | None) -> None:
        """Entfernt alle Einträge mit diesem Namen, Groß-/Kleinschreibung egal. None/Unbekanntes: nichts tun."""
        if name is None:
            return
        self._items = [item for item in self._items if item.casefold() != name.casefold()]

    def __len__(self) -> int:
        return len(self._items)

    def items(self) -> list[str]:
        # Kopie, damit Aufrufer (auch Tests) den inneren Zustand nicht verändern können.
        return list(self._items)


# ---- Tests -----------------------------------------------------------------------------------------------

class NameQueueTest(unittest.TestCase):
    def setUp(self) -> None:
        # Läuft vor jedem einzelnen Test. Für "einmal für alle" gäbe es setUpClass; für geteilte,
        # veränderliche Objekte ist das fast immer falsch.
        self.queue = NameQueue()

    def test_enqueue_increases_size(self) -> None:
        self.queue.enqueue("Ada")
        self.queue.enqueue("Bob")

        self.assertEqual(2, len(self.queue))

    def test_dequeue_returns_oldest_first(self) -> None:
        self.queue.enqueue("Ada")
        self.queue.enqueue("Bob")

        first = self.queue.dequeue()

        self.assertEqual("Ada", first, "Das erste Element muss Ada sein.")
        self.assertEqual(1, len(self.queue), "Nach dem Entnehmen bleibt ein Element.")

    def test_dequeue_many_returns_list_in_order(self) -> None:
        for name in ("Ada", "Bob", "Cy"):
            self.queue.enqueue(name)

        self.assertEqual(["Ada", "Bob"], self.queue.dequeue_many(2))
        self.assertEqual(1, len(self.queue))

    def test_dequeue_on_empty_raises(self) -> None:
        # Im with-Block nur der eine Aufruf, der werfen soll.
        with self.assertRaises(IndexError):
            self.queue.dequeue()

    def test_remove_is_case_insensitive(self) -> None:
        self.queue.enqueue("Ada")

        self.queue.remove("ADA")

        self.assertEqual([], self.queue.items(), "Nach dem Entfernen muss die Queue leer sein.")

    def test_remove_unknown_changes_nothing(self) -> None:
        self.queue.enqueue("Ada")

        self.queue.remove("Zoe")

        self.assertEqual(["Ada"], self.queue.items())

    def test_remove_none_does_not_raise(self) -> None:
        self.queue.enqueue("Ada")

        self.queue.remove(None)  # eine Ausnahme hier ließe den Test scheitern

        self.assertEqual(1, len(self.queue))

    def test_starts_empty(self) -> None:
        # Wäre die Queue zwischen den Tests geteilt, stünde hier je nach Reihenfolge etwas anderes.
        self.assertEqual(0, len(self.queue))


if __name__ == "__main__":
    unittest.main()

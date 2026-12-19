"""
Dynamisches Array mit Verdopplung (eigene ArrayList)
Wozu:      Zeigt, was hinter Pythons list steckt: ein Speicherblock fester Länge, der bei Bedarf durch einen
           doppelt so großen ersetzt wird. Im Alltag nimmt man list; das hier ist zum Verstehen.
Ablauf:    1. Kapazität (len(self._data)) und Größe (self._size) getrennt führen.
           2. append: ist der Block voll, neuen mit doppelter Länge anlegen und umkopieren.
           3. insert: Elemente dahinter von hinten nach vorn nach rechts schieben.
           4. pop(idx): Elemente dahinter von vorn nach hinten nach links schieben.
Herkunft:  eigenes Projekt (privat): RPNRechner/MyList.java (Java, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 dynamisches-array-verdopplung.py
Geprüft:   ja, am 2026-11-15 mit python3 dynamisches-array-verdopplung.py
"""
from array import array


class DynamicArray:
    def __init__(self) -> None:
        # array('d') mit fester Länge spielt das Java-double[]. Der Block wird nie per append vergrößert,
        # sonst würde Python die Arbeit heimlich übernehmen. Startkapazität 1 zeigt die Verdopplung früh.
        self._data = array("d", [0.0])
        self._size = 0

    def __len__(self) -> int:
        return self._size

    @property
    def capacity(self) -> int:
        """Nur für die Demo sichtbar."""
        return len(self._data)

    def append(self, value: float) -> None:
        """Amortisiert O(1): Umkopiert wird nur bei 1, 2, 4, 8 ... Elementen, zusammen höchstens 2n Kopien."""
        if self._size == len(self._data):
            self._grow()
        self._data[self._size] = value
        self._size += 1

    def insert(self, pos: int, value: float) -> None:
        # pos == size ist erlaubt (anhängen), darum "pos > size". Negative Indizes bewusst nicht unterstützt.
        if pos < 0 or pos > self._size:
            raise IndexError(f"invalid index: {pos}")
        if self._size == len(self._data):
            self._grow()
        # Von hinten nach vorn schieben; vorwärts würde der Wert an pos alle folgenden überschreiben.
        for i in range(self._size, pos, -1):
            self._data[i] = self._data[i - 1]
        self._data[pos] = value
        self._size += 1

    def __getitem__(self, idx: int) -> float:
        # Lesen: idx == size ist NICHT erlaubt, dort liegt nur alter Speicher.
        self._check(idx)
        return self._data[idx]

    def pop(self, idx: int) -> float:
        self._check(idx)
        removed = self._data[idx]
        for i in range(idx, self._size - 1):  # von vorn nach hinten nach links schieben
            self._data[i] = self._data[i + 1]
        self._size -= 1
        return removed

    def clear(self) -> None:
        # Bei Zahlen reicht das. Bei Objekten müsste man die Plätze auf None setzen, sonst bleiben sie am Leben.
        self._size = 0

    def to_list(self) -> list[float]:
        return list(self._data[: self._size])  # nur der belegte Teil

    def _check(self, idx: int) -> None:
        if idx < 0 or idx >= self._size:
            raise IndexError(f"invalid index: {idx}")

    def _grow(self) -> None:
        bigger = array("d", bytes(8 * len(self._data) * 2))  # mit Nullen gefüllter Block doppelter Länge
        for i in range(self._size):
            bigger[i] = self._data[i]
        self._data = bigger


if __name__ == "__main__":
    lst = DynamicArray()
    for n in range(1, 6):
        lst.append(n * 10)
    assert len(lst) == 5 and lst.capacity == 8  # 1 -> 2 -> 4 -> 8

    lst.insert(0, 5)
    lst.insert(len(lst), 60)
    assert lst.to_list() == [5, 10, 20, 30, 40, 50, 60]

    assert lst.pop(1) == 10
    assert lst[1] == 20
    try:
        lst[len(lst)]
        raise AssertionError("lst[size] muss IndexError werfen")
    except IndexError:
        pass

    lst.clear()
    assert len(lst) == 0 and lst.capacity == 8  # clear behält den Speicher
    print("ok")

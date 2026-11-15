"""
Mergesort (rekursiv, Teile-und-herrsche)

Wozu:      Sortieren mit garantiert n·log n Vergleichen, auch im schlechtesten Fall, und stabil:
           Elemente mit gleichem Schlüssel behalten ihre Reihenfolge. Das braucht man, wenn
           nacheinander nach mehreren Spalten sortiert wird. Zugleich das Standardbeispiel für
           Rekursion nach dem Muster "teilen, Teile lösen, zusammenführen".
Ablauf:    1. Abbruch: ein Bereich mit höchstens einem Element ist sortiert.
           2. Bereich in der Mitte teilen, beide Hälften rekursiv sortieren.
           3. Zusammenführen: beide Hälften kopieren; zwei Lesezeiger wandern durch die Kopien, das
              jeweils kleinere Element wird zurückgeschrieben. Bei Gleichstand zuerst das linke.
           4. Den Rest der Hälfte anhängen, die noch nicht leer ist.
Herkunft:  java-learning: first-steps-in-java/src/SortMerge.java, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 merge-sort-rekursiv.py
Geprüft:   ja, am 2026-11-15 mit python3 merge-sort-rekursiv.py
"""
import random
from typing import Any, Callable


def merge_sort(items: list[Any], key: Callable[[Any], Any] = lambda item: item) -> list[Any]:
    """Liefert eine neue, sortierte Liste; die Eingabe bleibt unverändert.

    In Python ist die Fassung mit neuen Listen die natürliche: Slices kopieren ohnehin. Die
    Java-Vorlage sortiert an Ort und Stelle über Indizes left/mid/right; dort lauern die
    Fehler um eins (ausschließende Obergrenzen), die es hier nicht gibt.
    Im Alltag: sorted(items, key=...), ebenfalls stabil."""
    if len(items) <= 1:  # Abbruchbedingung: ohne sie endet die Rekursion nie (RecursionError)
        return items[:]
    mid = len(items) // 2
    return _merge(merge_sort(items[:mid], key), merge_sort(items[mid:], key), key)


def _merge(left: list[Any], right: list[Any], key: Callable[[Any], Any]) -> list[Any]:
    merged = []
    i = j = 0
    while i < len(left) and j < len(right):
        # "<=", nicht "<": bei Gleichstand gewinnt das linke Element. Nur so bleiben gleiche
        # Elemente in ihrer ursprünglichen Reihenfolge (stabile Sortierung).
        if key(left[i]) <= key(right[j]):
            merged.append(left[i])
            i += 1
        else:
            merged.append(right[j])
            j += 1
    # Eine der Hälften ist leer, die andere hat noch (bereits sortierte) Elemente übrig.
    # Nicht left.pop(0) in der Schleife benutzen: das verschiebt jedes Mal die ganze Liste.
    merged.extend(left[i:])
    merged.extend(right[j:])
    return merged


if __name__ == "__main__":
    assert merge_sort([38, 27, 43, 10, 3, 9, 82, 10]) == [3, 9, 10, 10, 27, 38, 43, 82]

    rng = random.Random(42)
    numbers = [rng.randrange(500) for _ in range(1000)]
    original = numbers.copy()
    assert merge_sort(numbers) == sorted(numbers)
    assert numbers == original  # Eingabe unverändert

    # Stabilität: nach Alter sortiert bleiben Gleichaltrige in der Eingabereihenfolge.
    people = [("Dora", 30), ("Anton", 25), ("Cäsar", 30), ("Berta", 25)]
    by_age = merge_sort(people, key=lambda person: person[1])
    assert [name for name, _ in by_age] == ["Anton", "Berta", "Dora", "Cäsar"]

    assert merge_sort([]) == [] and merge_sort([7]) == [7]
    print("ok")

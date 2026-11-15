"""
Radixsort über Countingsort je Dezimalstelle

Wozu:      Ganze Zahlen ohne einen einzigen Vergleich sortieren. Der Aufwand wächst mit
           Anzahl × Stellenzahl statt mit n·log n; das lohnt sich bei vielen Zahlen mit wenigen
           Stellen (Postleitzahlen, IDs, Zeitstempel).
Ablauf:    1. Größten Wert suchen: er bestimmt, wie viele Stellen es gibt.
           2. Für jede Stelle von rechts nach links (Einer, Zehner, Hunderter ...):
              a. zählen, wie oft jede Ziffer 0-9 an dieser Stelle vorkommt,
              b. die Zähler aufsummieren: Fach d enthält danach die Endposition der Ziffer d,
              c. die Zahlen von HINTEN nach vorn in ein Ausgabefeld an ihre Position schreiben.
           3. Nach der höchsten Stelle ist das Feld sortiert.
Herkunft:  java-learning: first-steps-in-java/src/SortRadix.java (Lehrbuchfassung), dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 radix-sort-counting-sort.py
Geprüft:   ja, am 2026-11-15 mit python3 radix-sort-counting-sort.py
"""
import random


def radix_sort(numbers: list[int]) -> list[int]:
    """Liefert eine neue, sortierte Liste nicht-negativer ganzer Zahlen."""
    if not numbers:
        return []  # max() einer leeren Liste wirft ValueError
    # Die Zifferformel liefert für negative Zahlen in Python zwar keine negativen Ziffern
    # (-7 // 1 % 10 ist 3), aber eben falsche. Wer negative Zahlen braucht: vorher den
    # kleinsten Wert abziehen und nachher wieder addieren.
    if min(numbers) < 0:
        raise ValueError("nur nicht-negative Zahlen")
    largest = max(numbers)
    result = numbers
    exp = 1  # 1: Einer, 10: Zehner, 100: Hunderter. Python-Zahlen laufen nicht über.
    while largest // exp > 0:
        result = _counting_sort_by_digit(result, exp)
        exp *= 10
    return list(result)


def _counting_sort_by_digit(numbers: list[int], exp: int) -> list[int]:
    count = [0] * 10
    for value in numbers:
        count[value // exp % 10] += 1  # "//" ist die ganzzahlige Division, "/" ergäbe eine Kommazahl

    # Aus Häufigkeiten werden Endpositionen: count[d] = Anzahl der Zahlen mit Ziffer <= d,
    # also der Index HINTER dem letzten Platz für Ziffer d.
    for d in range(1, 10):
        count[d] += count[d - 1]

    # Von hinten nach vorn! Die Positionen werden absteigend vergeben. Läuft man dabei auch
    # rückwärts durch die Eingabe, bleiben Zahlen mit gleicher Ziffer in ihrer bisherigen
    # Reihenfolge (stabil). Vorwärts würde sie umgedreht, und die Ordnung der bereits sortierten
    # niedrigeren Stellen wäre zerstört: das ganze Verfahren ginge kaputt.
    output = [0] * len(numbers)
    for value in reversed(numbers):
        d = value // exp % 10
        count[d] -= 1
        output[count[d]] = value
    return output


if __name__ == "__main__":
    assert radix_sort([170, 45, 75, 90, 802, 24, 2, 66]) == [2, 24, 45, 66, 75, 90, 170, 802]

    rng = random.Random(42)
    numbers = [rng.randrange(100_000) for _ in range(1000)]
    assert radix_sort(numbers) == sorted(numbers)

    assert radix_sort([2**31 - 1, 0, 10**20, 7]) == [0, 7, 2**31 - 1, 10**20]  # beliebig große Zahlen
    assert radix_sort([]) == [] and radix_sort([0, 0]) == [0, 0]
    try:
        radix_sort([3, -1])
        raise AssertionError("negative Zahl wurde nicht abgelehnt")
    except ValueError:
        pass
    print("ok")

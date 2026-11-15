"""
Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern (Python-Fassung)

Wozu:      Zählen, wie viele Werte in zwei Listen übereinstimmen (z. B. Tipp gegen Ziehung),
           in O(n+m) statt O(n·m).
Ablauf:    1. Beide Listen müssen aufsteigend sortiert sein.
           2. Zwei Indizes am Anfang; bei Gleichheit zählen und beide weiter.
           3. Sonst nur den Index mit dem kleineren Wert weiter.
           4. Ende, sobald eine Liste durchlaufen ist.
Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (Java-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 zwei-zeiger-treffer-zaehlen.py
Geprüft:   ja, am 2026-11-15 mit python3 zwei-zeiger-treffer-zaehlen.py
"""
import time


def count_matches_naive(a: list[int], b: list[int]) -> int:
    # "x in b" ist bei einer Liste selbst eine Schleife: zusammen O(n·m).
    return sum(1 for x in a if x in b)


def count_matches_sorted(a: list[int], b: list[int]) -> int:
    """Ein Durchlauf. Unsortierte Eingabe liefert still eine zu kleine Zahl, keinen Fehler."""
    count = i = j = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            count += 1
            i += 1
            j += 1
        elif a[i] < b[j]:
            i += 1  # a[i] kann in b nicht mehr kommen: dort steht ab j nur Größeres
        else:
            j += 1
    return count


def count_matches_set(a: list[int], b: list[int]) -> int:
    # Der Python-übliche Weg, wenn nichts sortiert ist und es keine Duplikate gibt.
    # Zwei Zeiger lohnen sich bei bereits sortierten Daten oder Datenströmen (kein Zusatzspeicher).
    return len(set(a) & set(b))


if __name__ == "__main__":
    tip = [3, 11, 17, 24, 38, 45]
    draw = [5, 11, 24, 30, 38, 41]
    assert count_matches_naive(tip, draw) == 3
    assert count_matches_sorted(tip, draw) == 3
    assert count_matches_set(tip, draw) == 3
    assert count_matches_sorted([], draw) == 0

    unsorted_tip = [45, 38, 24, 17, 11, 3]
    assert count_matches_sorted(unsorted_tip, draw) < 3          # der Fallstrick
    assert count_matches_sorted(sorted(unsorted_tip), draw) == 3  # sorted() lässt die Eingabe unverändert

    big1 = list(range(0, 9_000, 3))
    big2 = list(range(0, 15_000, 5))
    t0 = time.perf_counter()
    naive = count_matches_naive(big1, big2)
    t1 = time.perf_counter()
    fast = count_matches_sorted(big1, big2)
    t2 = time.perf_counter()
    assert naive == fast
    print(f"Treffer {fast} | jedes mit jedem: {(t1 - t0) * 1000:.1f} ms | zwei Zeiger: {(t2 - t1) * 1000:.2f} ms")
    print("ok")

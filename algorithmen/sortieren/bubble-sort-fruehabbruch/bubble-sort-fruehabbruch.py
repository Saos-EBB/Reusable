"""
Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde

Wozu:      Das einfachste Sortierverfahren, zum Verstehen und für sehr kleine oder fast sortierte
           Listen. In echten Programmen nimmt man die Sortierfunktion der Sprache; Bubblesort
           braucht im schlechtesten Fall n²/2 Vergleiche.
Ablauf:    1. Von vorn nach hinten je zwei Nachbarn vergleichen; stehen sie falsch herum, tauschen.
           2. Nach jedem Durchlauf steht das größte übrige Element am Ende; der nächste Durchlauf
              kann eine Stelle früher aufhören.
           3. Kam in einem Durchlauf kein Tausch vor, ist alles sortiert: sofort aufhören.
Herkunft:  java-learning: first-steps-in-java/src/ListeSortieren.java, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 bubble-sort-fruehabbruch.py
Geprüft:   ja, am 2026-11-15 mit python3 bubble-sort-fruehabbruch.py
"""
import random
from typing import Any, MutableSequence


def bubble_sort(items: MutableSequence[Any]) -> int:
    """Sortiert an Ort und Stelle und liefert die Zahl der Durchläufe.
    (Im Alltag: items.sort() oder sorted(items), beide sind um Größenordnungen schneller.)"""
    passes = 0
    # range läuft rückwärts: end ist der letzte Index, der noch unsortiert sein kann. Dahinter
    # stehen die schon fertigen größten Elemente. Wer immer bis zum Listenende läuft, sortiert
    # auch richtig, vergleicht aber doppelt so oft.
    for end in range(len(items) - 1, 0, -1):
        # Das Flag heißt so, wie es gemeint ist: True = in diesem Durchlauf wurde getauscht.
        # (Im Original hieß es "swapped", bedeutete aber "nichts getauscht".)
        swapped = False
        passes += 1
        for j in range(end):
            # Nur bei echtem "größer" tauschen. Mit ">=" würden gleiche Elemente die Plätze
            # wechseln (nicht mehr stabil) und der Frühabbruch griffe nie, sobald Doppelte vorkommen.
            if items[j] > items[j + 1]:
                items[j], items[j + 1] = items[j + 1], items[j]  # Tausch ohne Hilfsvariable
                swapped = True
        if not swapped:
            break
    return passes


if __name__ == "__main__":
    rng = random.Random(42)  # fester Startwert: die Demo läuft jedes Mal gleich
    numbers = [rng.randrange(1000) for _ in range(100)]
    expected = sorted(numbers)

    bubble_sort(numbers)
    assert numbers == expected

    # Frühabbruch: eine sortierte Liste braucht genau einen Durchlauf, keine 99.
    assert bubble_sort(numbers) == 1
    # Schlechtester Fall: absteigend sortiert, jeder Durchlauf tauscht.
    descending = [5, 4, 3, 2, 1]
    assert bubble_sort(descending) == 4 and descending == [1, 2, 3, 4, 5]

    words = ["Birne", "Apfel", "Zitrone", "Apfel"]
    bubble_sort(words)
    assert words == ["Apfel", "Apfel", "Birne", "Zitrone"]

    assert bubble_sort([]) == 0 and bubble_sort([7]) == 0
    print("ok")

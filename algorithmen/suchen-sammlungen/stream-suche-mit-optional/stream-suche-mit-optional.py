"""
Suche per Stream: filter, findFirst, orElseThrow (Python-Fassung)

Wozu:      Ein Element in einer Liste nach einem Textfeld suchen und sauber scheitern, wenn es
           keins gibt: der Aufrufer bekommt das Objekt oder eine sprechende Ausnahme, nie None.
Ablauf:    1. Suchbegriff prüfen und einmal normalisieren (strip, casefold).
           2. Generator-Ausdruck als Filter (faul, wie ein Java-Stream).
           3. next(...) zieht den ersten Treffer und hört dann auf (wie findFirst).
           4. Kein Treffer -> eigene Ausnahme (wie orElseThrow).
           5. Gegenstück zum Löschen: Liste an Ort und Stelle neu befüllen, Anzahl zurückgeben.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Management/PM.java (Java-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 stream-suche-mit-optional.py
Geprüft:   ja, am 2026-11-15 mit python3 stream-suche-mit-optional.py
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Person:
    first_name: str
    last_name: str
    age: int


class ItemNotFoundError(LookupError):
    """Eigene Ausnahme, damit der Aufrufer "nicht gefunden" gezielt fangen kann."""


_MISSING = object()


def find_by_last_name(persons: list[Person], last_name: str) -> Person:
    if last_name is None:
        raise ValueError("Suchbegriff darf nicht None sein.")
    # casefold statt lower: vergleicht auch "ß" und "ss" als gleich.
    wanted = last_name.strip().casefold()
    # Runde Klammern = Generator: es wird nichts vorab gefiltert. next() holt genau so viele
    # Elemente, bis der erste Treffer da ist. Mit eckigen Klammern ([...][0]) liefe die ganze Liste durch.
    # Der Wächterwert statt None als Vorgabe, weil None grundsätzlich auch ein gültiges Element sein könnte.
    hit = next((p for p in persons if p.last_name.casefold() == wanted), _MISSING)
    if hit is _MISSING:
        raise ItemNotFoundError(f"Person mit Nachnamen '{last_name.strip()}' nicht gefunden.")
    return hit


def first_adult_last_names(persons: list[Person], limit: int) -> list[str]:
    return sorted(p.last_name for p in persons if p.age >= 18)[:limit]


def remove_by_last_name(persons: list[Person], last_name: str) -> int:
    """Entfernt alle Treffer und sagt, wie viele es waren (Gegenstück zu removeIf)."""
    wanted = last_name.strip().casefold()
    before = len(persons)
    # persons[:] = ... ersetzt den INHALT derselben Liste. Nie in einer for-Schleife über die Liste
    # aus ihr löschen: dabei werden Elemente übersprungen.
    persons[:] = [p for p in persons if p.last_name.casefold() != wanted]
    return before - len(persons)


if __name__ == "__main__":
    people = [
        Person("Ada", "Lovelace", 36),
        Person("Alan", "Turing", 41),
        Person("Tim", "Turing", 12),
        Person("Grace", "Hopper", 85),
    ]
    assert find_by_last_name(people, "  tURING ").first_name == "Alan"
    try:
        find_by_last_name(people, "Nobody")
        raise AssertionError("hätte werfen müssen")
    except ItemNotFoundError as e:
        print("erwartet:", e)
    assert first_adult_last_names(people, 2) == ["Hopper", "Lovelace"]
    assert remove_by_last_name(people, "hopper") == 1
    assert remove_by_last_name(people, "hopper") == 0
    print("ok")

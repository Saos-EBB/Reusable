"""
Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen
Wozu:      Grundgerüst für "mehrere benannte Sammlungen von Dingen" (Standorte mit Personen,
           Projekte mit Aufgaben): oben ein Register nach Namen, darunter je eine Liste mit
           Anlegen, Suchen und Löschen. Die Bedienschicht (Konsole, HTTP) liegt darüber und
           enthält keine Regeln.
Ablauf:    1. Registry hält Directory-Objekte in einem dict nach Name; add() legt nur an, wenn der
              Name frei ist, und meldet das als bool.
           2. Directory hält seine Personenliste intern; create() nimmt optionale Angaben.
           3. Suche liefert Person | None, Löschen liefert, ob etwas entfernt wurde.
           4. Nach außen geht die Liste nur als Tupel (unveränderliche Kopie).
Herkunft:  eigenes Projekt (privat): PersonalManagement/PM.java, PM_Appl.java;
           Bedienschicht: java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 verwaltung-crud-mit-register.py
Geprüft:   ja, am 2026-11-15 mit python3 verwaltung-crud-mit-register.py
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Person:
    first_name: str
    last_name: str
    city: str = ""


def _norm(text: str) -> str:
    # casefold statt lower: für Vergleiche gedacht ("ß" und "SS" gelten als gleich).
    return text.strip().casefold()


class Directory:
    """Untere Ebene: eine benannte Sammlung."""

    def __init__(self, name: str) -> None:
        self.name = name
        self._persons: list[Person] = []  # Unterstrich = intern; echten Schutz gibt es in Python nicht

    # Statt überladener Methoden (Java): ein Parameter mit Vorgabewert.
    def create(self, first_name: str, last_name: str, city: str = "") -> Person:
        person = Person(first_name.strip(), last_name.strip(), city.strip())
        self._persons.append(person)
        return person

    def find_by_last_name(self, last_name: str) -> Person | None:
        """None statt Ausnahme: 'nicht gefunden' ist bei einer Suche ein normales Ergebnis."""
        wanted = _norm(last_name)
        return next((p for p in self._persons if _norm(p.last_name) == wanted), None)

    def remove(self, last_name: str) -> bool:
        """Liefert, ob jemand entfernt wurde.

        Die ältere Fassung im Original verglich per contains() auf dem ganzen Namen ("Li" löschte
        auch "Lindner") und druckte danach immer "Nicht im System". Deshalb: exakter Vergleich auf
        dem Nachnamen; die Meldung macht die Bedienschicht anhand des Rückgabewerts.
        """
        wanted = _norm(last_name)
        before = len(self._persons)
        # Neue Liste bauen statt beim Durchlaufen zu löschen: remove() in einer for-Schleife über
        # dieselbe Liste überspringt Elemente.
        self._persons = [p for p in self._persons if _norm(p.last_name) != wanted]
        return len(self._persons) < before

    @property
    def persons(self) -> tuple[Person, ...]:
        """Tupel = unveränderliche Kopie; die interne Liste bleibt geschützt."""
        return tuple(self._persons)


class Registry:
    """Obere Ebene: Register nach Namen."""

    def __init__(self) -> None:
        self._directories: dict[str, Directory] = {}  # dict behält die Einfügereihenfolge

    def add(self, name: str) -> bool:
        """False statt Ausnahme: ein belegter Name ist eine erwartbare Antwort, kein Programmfehler."""
        # Schlüssel an EINER Stelle normalisieren. Im Original trimmte das Register und die
        # Konsolenschicht schrieb zusätzlich klein; ohne sie wären "Wien" und "wien" zwei Einträge.
        key = _norm(name)
        if not key or key in self._directories:
            return False
        self._directories[key] = Directory(name.strip())
        return True

    def get(self, name: str) -> Directory | None:
        return self._directories.get(_norm(name))


if __name__ == "__main__":
    registry = Registry()
    assert registry.add("Wien")
    assert not registry.add("  wien ")  # gleicher Name, andere Schreibweise
    assert not registry.add("  ")
    assert registry.get("Graz") is None

    vienna = registry.get("WIEN")
    assert vienna is not None
    vienna.create("Ada", "Lovelace")
    vienna.create(" Alan ", "Turing", "Linz")
    vienna.create("Emil", "Lindner", city="Wien")

    found = vienna.find_by_last_name("turing")
    assert found is not None and found.first_name == "Alan"
    assert vienna.find_by_last_name("Hopper") is None  # kein Fehler

    assert isinstance(vienna.persons, tuple) and len(vienna.persons) == 3  # nichts zum Verändern

    assert not vienna.remove("Li")  # Teilwort löscht nichts
    assert vienna.remove("Lovelace") and not vienna.remove("Lovelace")
    # So sähe die Bedienschicht aus: sie übersetzt nur Rückgabewerte in Meldungen.
    print("Gelöscht." if vienna.remove("Hopper") else "Nicht im System.")
    print(vienna.name, vienna.persons, "ok", sep="\n")

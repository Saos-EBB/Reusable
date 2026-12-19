"""
Konstruktoren verketten und Eingaben im Setter prüfen
Wozu:      Eine Klasse soll sich auf mehrere Arten erzeugen lassen (nur Name, Name + Geschlecht, alles),
           ohne dass die Prüfung der Eingaben mehrfach dasteht oder umgangen werden kann.
Ablauf:    1. Python hat nur ein __init__. Die "kurzen Konstruktoren" aus Java werden zu
              Schlüsselwort-Argumenten mit Vorgabewerten.
           2. __init__ weist die Namen über die Properties zu.
           3. Die Property-Setter trimmen, prüfen per Regex und werfen eine eigene Ausnahme.
           4. Braucht man wirklich einen zweiten Weg mit anderer Eingabe, ist das eine @classmethod
              (hier from_full_name), die am Ende wieder __init__ aufruft.
Herkunft:  eigenes Projekt (privat): PersonalManagement/Person.java, Address.java, Gender.java
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 konstruktor-verkettung-und-pruefende-setter.py
Geprüft:   ja, am 2026-11-15 mit python3 konstruktor-verkettung-und-pruefende-setter.py
"""
import re
from datetime import date
from enum import Enum


class Gender(Enum):
    MAN = "man"
    WOMAN = "woman"
    OTHER = "other"


class InvalidPersonName(ValueError):
    """Von ValueError abgeleitet: wer allgemein 'except ValueError' fängt, bekommt sie mit."""


# Das Original prüfte mit ^[a-zA-Z ÄäÖöÜüß]+$: das weist "Anna-Lena", "O'Neil" und "René" ab.
# [^\W\d_] = Buchstabe in jeder Schrift (Wortzeichen ohne Ziffern und Unterstrich; \p{L} kennt re nicht).
_NAME = re.compile(r"[^\W\d_]+(?:[ '-][^\W\d_]+)*")


def _valid_name(raw: object, label: str) -> str:
    if not isinstance(raw, str):
        raise InvalidPersonName(f"{label} fehlt")
    name = raw.strip()  # erst trimmen, dann prüfen; das Original prüfte vorher, "   " ging durch
    # fullmatch statt match: match prüft nur den Anfang, "Anna2" würde passen.
    if not _NAME.fullmatch(name):
        raise InvalidPersonName(f"Ungültiger {label}: {raw!r}")
    return name


class Person:
    # Der Stern erzwingt Schlüsselwörter: Person("A", "B", gender=...) bleibt lesbar und die
    # Reihenfolge der optionalen Angaben kann sich später ändern.
    def __init__(self, first_name: str, last_name: str, *,
                 gender: Gender = Gender.OTHER, birth_date: date | None = None) -> None:
        # Zuweisung an die Property ruft den Setter: die Prüfung steht nur einmal.
        self.first_name = first_name
        self.last_name = last_name
        self.gender = gender
        self.birth_date = birth_date

    @classmethod
    def from_full_name(cls, full_name: str, **options) -> "Person":
        """Zweiter 'Konstruktor'. cls(...) statt Person(...), damit Unterklassen sich selbst erzeugen."""
        first, _, last = full_name.strip().rpartition(" ")
        return cls(first, last, **options)

    @property
    def first_name(self) -> str:
        return self._first_name

    @first_name.setter
    def first_name(self, value: str) -> None:
        self._first_name = _valid_name(value, "Vorname")

    @property
    def last_name(self) -> str:
        return self._last_name

    @last_name.setter
    def last_name(self, value: str) -> None:
        self._last_name = _valid_name(value, "Nachname")

    @property
    def name(self) -> str:
        return f"{self._first_name} {self._last_name}"

    def __str__(self) -> str:
        # :<6 = linksbündig auf 6 Zeichen, ergibt Spalten.
        return f"{self.gender.value:<6} | {self.name:<16} | Geb: {self.birth_date or 'k.A.'}"


def _rejects(fn) -> bool:
    try:
        fn()
    except InvalidPersonName:
        return True
    return False


if __name__ == "__main__":
    minimal = Person("  Anna-Lena ", "Müller")
    assert minimal.name == "Anna-Lena Müller"
    assert minimal.gender is Gender.OTHER and minimal.birth_date is None

    full = Person.from_full_name("René Maria O'Neil", gender=Gender.MAN, birth_date=date(1990, 5, 17))
    assert (full.first_name, full.last_name) == ("René Maria", "O'Neil")

    assert _rejects(lambda: Person("R2D2", "Müller"))
    assert _rejects(lambda: Person("   ", "Müller"))
    assert _rejects(lambda: Person(None, "Müller"))
    assert _rejects(lambda: Person.from_full_name("Einwort"))  # leerer Vorname fällt durch dieselbe Prüfung
    assert _rejects(lambda: setattr(minimal, "last_name", "-Meier"))  # Setter prüft wie __init__
    assert minimal.name == "Anna-Lena Müller"
    print(minimal, full, "ok", sep="\n")

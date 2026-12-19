"""
Objekt aus einer Textzeile bauen (Fabrikmethode als @classmethod)
Wozu:      Datensätze liegen als Textzeilen vor ("7;Squirtle;Water;44;48"). Das Wissen über das
           Format (Trennzeichen, Spaltenreihenfolge, Umwandlung) soll in der Modellklasse stehen;
           wer die Datei liest, reicht nur Zeile für Zeile durch.
Ablauf:    1. Monster.parse(line) zerlegt die Zeile am Trennzeichen.
           2. Spaltenzahl prüfen, jedes Feld trimmen und umwandeln.
           3. cls(...) aufrufen; abgeleitete Werte (hp_max) setzt __post_init__.
           4. Fehler als eigene Ausnahme mit der fehlerhaften Zeile melden.
Herkunft:  eigenes Projekt (privat): src/Persistierung/Pokemon.java, src/Persistierung/Attack.java (dort read(csvLine))
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 statische-fabrikmethode-aus-csv-zeile.py
Geprüft:   ja, am 2026-11-15 mit python3 statische-fabrikmethode-aus-csv-zeile.py
"""
from dataclasses import dataclass, field
from typing import ClassVar, Self


class LineFormatError(ValueError):
    pass


@dataclass
class Monster:
    # Das Format ist "CSV" mit Semikolon (so exportiert es ein deutsches Excel).
    SEPARATOR: ClassVar[str] = ";"
    COLUMNS: ClassVar[int] = 5

    id: int
    name: str
    type: str
    hp: int
    attack: int
    # init=False: nicht Teil des Konstruktors, weil es nicht in der Datei steht.
    hp_max: int = field(init=False)

    def __post_init__(self) -> None:
        self.hp_max = self.hp  # abgeleitet

    @classmethod
    def parse(cls, line: str) -> Self:
        """Zeile "id;name;type;hp;attack" -> Monster.

        @classmethod statt @staticmethod: cls(...) erzeugt bei einer Unterklasse die Unterklasse.
        Vorteil gegenüber einem __init__, das wahlweise eine Zeile annimmt: sprechender Name,
        Platz für Fehlerbehandlung, und der normale Konstruktor bleibt für Tests einfach.
        """
        parts = [p.strip() for p in line.split(cls.SEPARATOR)]
        # Das Original prüfte die Spaltenzahl nicht; eine kurze Zeile endete in einem Indexfehler
        # ohne Hinweis, welche Zeile schuld war.
        if len(parts) != cls.COLUMNS:
            raise LineFormatError(f"Erwartet {cls.COLUMNS} Spalten, gefunden {len(parts)}: {line!r}")
        id_, name, type_, hp, attack = parts
        try:
            return cls(int(id_), name, type_, int(hp), int(attack))
        except ValueError as e:
            # "from e" hängt die Ursache an: im Traceback steht, welches Feld es war.
            raise LineFormatError(f"Keine Zahl in Zeile: {line!r}") from e


def _fails(line: str) -> bool:
    try:
        Monster.parse(line)
    except LineFormatError:
        return True
    return False


if __name__ == "__main__":
    # Der Aufrufer weiß nichts über Spalten: Kopfzeile überspringen, Rest durchreichen.
    # Echte Datei: with open(path, encoding="utf-8") as f: next(f); monsters = [Monster.parse(l) for l in f if l.strip()]
    # Enthalten Felder selbst Semikolons oder Anführungszeichen, das Modul csv nehmen
    # (csv.reader(f, delimiter=";")) und der Fabrikmethode die fertige Feldliste geben.
    text = "id;name;type;hp;attack\n7; Squirtle ;Water; 44 ;48\n4;Charmander;Fire;39;52\n"
    monsters = [Monster.parse(line) for line in text.splitlines()[1:] if line.strip()]

    first = monsters[0]
    assert len(monsters) == 2 and first.id == 7
    assert first.name == "Squirtle" and first.hp == 44  # getrimmt und umgewandelt
    first.hp -= 10
    assert first.hp_max == 44  # im __post_init__ abgeleitet
    assert _fails("7;Squirtle;Water")
    assert _fails("7;Squirtle;Water;44;48;extra")
    assert _fails("7;Squirtle;Water;viel;48")
    assert _fails("7;Squirtle;Water;44;")
    assert Monster(1, "A", "B", 5, 6).hp_max == 5
    print(first, "ok", sep="\n")

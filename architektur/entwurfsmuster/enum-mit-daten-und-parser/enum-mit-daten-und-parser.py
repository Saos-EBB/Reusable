"""
Enum mit Feldern und Parser aus Freitext
Wozu:      Eine feste Menge von Werten (hier Statuseffekte), bei der jeder Wert eigene Daten trägt
           (Chance, Dauer, Schaden). Die Daten stehen an einer Stelle neben dem Wert; ein Parser
           leitet den Wert aus einem Beschreibungstext ab.
Ablauf:    1. Enum-Mitglieder als Tupel deklarieren: BURN = (30, 100, 0.0625).
           2. __init__ des Enums bekommt das Tupel entpackt und legt die Felder an.
           3. Effect.parse(text): Stichwortliste in fester Reihenfolge, erster Treffer gewinnt.
           4. Kein Treffer -> Effect.NONE statt None.
Herkunft:  eigenes Projekt (privat): src/Persistierung/Effect.java
Braucht:   nichts (geprüft mit Python 3.13; match braucht 3.10+)
Starten:   python3 enum-mit-daten-und-parser.py
Geprüft:   ja, am 2026-11-15 mit python3 enum-mit-daten-und-parser.py
"""
from enum import Enum


class Effect(Enum):
    # Der Wert jedes Mitglieds ist das Tupel; Enum ruft damit __init__(*tupel) auf.
    # Fallstrick: zwei Mitglieder mit GLEICHEM Tupel wären Aliase (dasselbe Objekt). Sind die
    # Daten nicht eindeutig, eine laufende Nummer als erstes Tupelfeld dazunehmen.
    NONE = (0, 0, 0.0)
    BURN = (30, 100, 0.0625)
    FREEZE = (20, 100, 0.0)
    FLINCH = (100, 1, 0.0)
    POISON = (60, 3, 0.125)

    def __init__(self, chance: int, duration: int, damage: float) -> None:
        self.chance = chance      # Prozent
        self.duration = duration  # Runden
        self.damage = damage      # Anteil der maximalen Lebenspunkte pro Runde

    @classmethod
    def parse(cls, text: str | None) -> "Effect":
        """Erstes passendes Stichwort gewinnt.

        Fallstrick: Stichwortsuche im Freitext ist brüchig ("cannot be burned" ergäbe BURN).
        Bestimmt man das Datenformat selbst, lieber den Namen speichern und Effect["BURN"] nehmen.
        """
        lower = (text or "").casefold()
        for keyword, effect in _KEYWORDS:
            if keyword in lower:
                return effect
        return cls.NONE

    def describe(self) -> str:
        # match über ein Enum: kein "case _", damit ein Typprüfer (mypy/pyright) fehlende Fälle meldet.
        match self:
            case Effect.NONE:
                return "kein Effekt"
            case Effect.BURN | Effect.POISON:
                return f"Schaden über {self.duration} Runden"
            case Effect.FREEZE:
                return "setzt aus"
            case Effect.FLINCH:
                return "verliert eine Runde"


# Liste von Paaren, weil die Reihenfolge Bedeutung hat: "may poison or burn" enthält zwei
# Stichwörter, der frühere Eintrag gewinnt. Steht außerhalb der Klasse, weil im Klassenrumpf
# eines Enums jede Zuweisung zu einem Mitglied würde.
_KEYWORDS: list[tuple[str, Effect]] = [
    ("freeze", Effect.FREEZE),
    ("flinch", Effect.FLINCH),
    ("burn", Effect.BURN),
    ("poison", Effect.POISON),
]


if __name__ == "__main__":
    assert Effect.parse("May BURN the target.") is Effect.BURN
    assert Effect.parse("Deals damage.") is Effect.NONE
    assert Effect.parse(None) is Effect.NONE
    assert Effect.parse("May poison or burn.") is Effect.BURN  # Tabellenreihenfolge entscheidet
    assert Effect.BURN.chance == 30 and Effect.BURN.damage == 0.0625
    assert Effect["POISON"] is Effect.POISON  # exakter Name; unbekannt -> KeyError
    assert Effect.FLINCH.describe() == "verliert eine Runde"
    for e in Effect:
        print(f"{e.name:<7} chance={e.chance:3d}% duration={e.duration:3d} damage={e.damage:.4f}  {e.describe()}")
    print("ok")

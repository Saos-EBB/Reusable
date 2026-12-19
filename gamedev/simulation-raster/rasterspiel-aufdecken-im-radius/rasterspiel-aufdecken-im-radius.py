"""
Rasterspiel mit Feldcodes und Aufdecken im Umkreis

Wozu:      Gerüst für Rasterspiele im Terminal (Minesweeper, Schiffe versenken, Brettspiele): ein 2D-Feld aus
           Zustandscodes, Eingaben wie "B7" prüfen und in Indizes umrechnen, einen Umkreis um ein Feld bearbeiten,
           ohne über den Rand zu greifen, und das Spielende über Zähler bestimmen.
Ablauf:    1. Feld füllen: jeder Wert ist ein Code (Mine, sicher mit Radius 0/1/2, aufgedeckt, aufgedeckte Mine).
           2. Eingabe lesen, auf Form und Grenzen prüfen, in (Zeile, Spalte) umrechnen.
           3. Der Code des gewählten Feldes bestimmt den Radius: 1×1, 3×3 oder 5×5 wird aufgedeckt. Mine = verloren.
           4. Im Umkreis jedes Feld innerhalb der Grenzen umsetzen und dabei zwei Zähler führen.
           5. Gewonnen, wenn alle sicheren Felder aufgedeckt oder alle Minen im Umkreis sichtbar geworden sind.
           Bewusst anders als echtes Minesweeper: keine Nachbarzahlen, kein rekursives Aufdecken.
Herkunft:  eigenes Projekt (privat): MineSweaper/MinesweaperV2.java (Java; hier nach Python übertragen).
           Berichtigt gegenüber dem Original: Spaltengrenze gegen die Spaltenzahl statt gegen die Zeilenzahl;
           eine schon aufgedeckte Mine zählt als "schon aufgedeckt".
Braucht:   nichts (Standardbibliothek). Geprüft mit Python 3.13.
Starten:   python3 rasterspiel-aufdecken-im-radius.py          (Prüfungen an einem festen Feld)
           python3 rasterspiel-aufdecken-im-radius.py play     (spielen im Terminal)
Geprüft:   ja, am 2026-11-16 mit python3 rasterspiel-aufdecken-im-radius.py (Demo mit Assertions, "play" mit eingespielten Eingaben)
"""

import random
import sys
from enum import Enum, IntEnum


class Cell(IntEnum):
    """Feldzustände mit Namen statt nackter Zahlen. IntEnum, weil die Werte 0..3 direkt aus Zufall und Text kommen."""
    MINE = 0
    SAFE_SMALL = 1
    SAFE_MEDIUM = 2
    SAFE_LARGE = 3
    REVEALED = 4
    REVEALED_MINE = 5


class Outcome(Enum):
    CONTINUE = "continue"
    ALREADY_REVEALED = "already revealed"
    EXPLODED = "exploded"
    WON = "won"


# Radius je Code als Tabelle. Was nicht drinsteht (Mine, Aufgedecktes), hat keinen Radius.
RADIUS = {Cell.SAFE_SMALL: 0, Cell.SAFE_MEDIUM: 1, Cell.SAFE_LARGE: 2}


class Minefield:
    def __init__(self, cells: list[list[Cell]]) -> None:
        self.cells = cells
        self.rows, self.cols = len(cells), len(cells[0])
        flat = [cell for row in cells for cell in row]
        self.hidden_mines = flat.count(Cell.MINE)          # Minen, die noch nicht sichtbar sind
        self.safe_total = len(flat) - self.hidden_mines    # sichere Felder insgesamt
        self.revealed = 0                                  # davon aufgedeckt

    @classmethod
    def parse(cls, *lines: str) -> "Minefield":
        """Festes Feld aus Ziffern '0'..'3' je Zelle (0 = Mine), für Tests."""
        return cls([[Cell(int(ch)) for ch in line] for line in lines])

    @classmethod
    def random(cls, rows: int, cols: int) -> "Minefield":
        # Verschachtelte Comprehension: jede Zeile eine eigene Liste. [[x] * cols] * rows wäre rows-mal DIESELBE Zeile.
        return cls([[Cell(random.randrange(4)) for _ in range(cols)] for _ in range(rows)])

    def parse_position(self, text: str) -> tuple[int, int] | None:
        """ "B7" -> (1, 7). None bei falscher Form oder außerhalb des Feldes."""
        s = text.strip().upper()
        if len(s) != 2:                                    # eine Ziffer: reicht für bis zu 10 Spalten
            return None
        row, col = ord(s[0]) - ord("A"), ord(s[1]) - ord("0")
        # Grenzen ausdrücklich prüfen. In Python ist das doppelt wichtig: cells[-1] ist kein Fehler,
        # sondern die LETZTE Zeile; eine Eingabe knapp vor "A" träfe sonst still das falsche Feld.
        return (row, col) if 0 <= row < self.rows and 0 <= col < self.cols else None

    def pick(self, row: int, col: int) -> Outcome:
        cell = self.cells[row][col]
        if cell is Cell.MINE:
            return Outcome.EXPLODED
        radius = RADIUS.get(cell)
        if radius is None:
            return Outcome.ALREADY_REVEALED

        # Umkreis: die Grenzen stecken in den range()-Aufrufen, Zeilen gegen rows und Spalten gegen cols.
        # max/min schneiden den Bereich am Rand ab, statt jedes Feld einzeln zu prüfen.
        for r in range(max(0, row - radius), min(self.rows, row + radius + 1)):
            for c in range(max(0, col - radius), min(self.cols, col + radius + 1)):
                here = self.cells[r][c]
                if here is Cell.MINE:
                    self.cells[r][c] = Cell.REVEALED_MINE
                    self.hidden_mines -= 1
                elif here in RADIUS:
                    self.cells[r][c] = Cell.REVEALED
                    self.revealed += 1
                # schon aufgedeckt: nicht doppelt zählen
        return Outcome.WON if self.revealed == self.safe_total or self.hidden_mines == 0 else Outcome.CONTINUE

    def render(self) -> str:
        symbol = {Cell.REVEALED: "[ ]", Cell.REVEALED_MINE: "[*]"}
        lines = ["  " + "".join(f" {c} " for c in range(self.cols))]
        lines += [chr(ord("A") + r) + " " + "".join(symbol.get(cell, "[?]") for cell in row) for r, row in enumerate(self.cells)]
        return "\n".join(lines)


def play() -> None:
    field = Minefield.random(10, 10)
    tried: set[str] = set()                                # Menge statt Liste: `in` ohne Durchsuchen
    while True:
        print(field.render())
        try:
            text = input("Feld (z. B. B7)? ").strip().upper()
        except (EOFError, KeyboardInterrupt):              # Eingabe zu Ende oder Strg+C: ohne Traceback aufhören
            print()
            return
        position = field.parse_position(text)
        if position is None or text in tried:
            print("Ungültig oder schon versucht.")
            continue
        tried.add(text)
        match field.pick(*position):
            case Outcome.EXPLODED:
                print("Mine. Verloren.")
                return
            case Outcome.WON:
                print(field.render() + "\nGewonnen!")
                return
            case Outcome.ALREADY_REVEALED:
                print("Schon aufgedeckt.")
            case Outcome.CONTINUE:
                print(f"{field.revealed}/{field.safe_total} aufgedeckt, noch {field.hidden_mines} Minen verborgen.")


def demo() -> None:
    # 4 Zeilen × 6 Spalten, absichtlich nicht quadratisch. Minen (0) auf B1 und D0.
    f = Minefield.parse("113111", "101111", "111112", "011111")

    def pick(text: str) -> Outcome:
        position = f.parse_position(text)
        assert position is not None, text
        return f.pick(*position)

    assert (f.safe_total, f.hidden_mines) == (22, 2)
    assert f.parse_position(" b3 ") == (1, 3)
    for bad in ["E0", "A6", "A", "A10", "7B", "", "@0"]:      # "@" liegt direkt vor "A": ergäbe Zeile -1
        assert f.parse_position(bad) is None, bad

    assert pick("A0") is Outcome.CONTINUE and f.revealed == 1
    assert pick("A0") is Outcome.ALREADY_REVEALED

    # C5 hat Radius 1 und liegt am rechten Rand: Zeilen B-D, Spalten 4-5 = 6 Felder.
    # Mit der Spaltengrenze gegen die Zeilenzahl (4) wären die Spalten 4 und 5 nie aufgedeckt worden.
    assert pick("C5") is Outcome.CONTINUE and f.revealed == 7

    # A2 hat Radius 2 am oberen Rand: Zeilen A-C, Spalten 0-4 = 15 Felder, davon 1 Mine und 3 schon aufgedeckt.
    assert pick("A2") is Outcome.CONTINUE
    assert (f.revealed, f.hidden_mines) == (18, 1)
    assert pick("B1") is Outcome.ALREADY_REVEALED             # sichtbare Mine ist kein neuer Zug
    assert pick("D0") is Outcome.EXPLODED

    assert Minefield.parse("31", "11").pick(0, 0) is Outcome.WON          # alle sicheren Felder aufgedeckt
    assert Minefield.parse("2011", "1111").pick(0, 0) is Outcome.WON      # alle Minen sichtbar

    print(f.render())
    print("demo ok: Eingabeprüfung, Umkreis an den Rändern, Zähler und Spielende geprüft")


if __name__ == "__main__":
    play() if sys.argv[1:] == ["play"] else demo()

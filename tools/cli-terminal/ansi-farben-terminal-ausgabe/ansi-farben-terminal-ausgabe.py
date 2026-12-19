"""
Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen

Wozu:      Konsolenprogramme (Spielbrett, Statuskasten, Fehlermeldung) lesbarer machen, ohne Bibliothek:
           Farben sind nur besondere Zeichenfolgen im Text, Rahmen sind Unicode-Linienzeichen.
Ablauf:    1. Farbcodes als Konstanten; `paint(text, farbe)` hängt IMMER ein RESET an.
           2. Zuordnung Zahl -> Farbe als Dictionary (z. B. Spielsteine 1-6).
           3. Sichtbare Länge = Text ohne ANSI-Codes. Damit auffüllen (`pad_right`), nicht mit f"{x:<10}".
           4. Rahmen: Breite aus der längsten sichtbaren Zeile berechnen.
           5. Tabelle/Spielbrett: jede Zelle einfärben und auf feste sichtbare Breite bringen.
           6. Farben abschalten, wenn die Ausgabe kein Terminal ist oder NO_COLOR gesetzt ist.
Herkunft:  eigenes Projekt (privat): src/UI/Art.java; eigenes Projekt (privat): MasterMind/MasterMind.java (print, color);
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (printResult) – aus Java übertragen
Braucht:   nichts (Python 3.13)
Starten:   python3 ansi-farben-terminal-ausgabe.py
Geprüft:   ja, am 2026-11-16 mit `python3 ansi-farben-terminal-ausgabe.py` (in einer Pipe und mit FORCE_COLOR=1)

Fallstricke:
- Nach jeder Farbe RESET, sonst bleibt alles Folgende gefärbt, auch der Shell-Prompt danach.
- f"{text:<6}" und str.ljust zählen die Farbcodes mit: ein gefärbtes "ab" ist 11 Zeichen lang und wird nicht
  aufgefüllt. Darum `visible_length`.
- "\033" (oktal), "\x1b" (hex) und "\u001b" sind dasselbe ESC-Zeichen.
- Bildschirm löschen: ESC[2J + ESC[H, nicht viele Leerzeilen drucken.
- Altes Windows-cmd versteht die Codes erst nach `os.system("")` bzw. im Windows Terminal.
"""

import os
import re
import sys

RESET = "\x1b[0m"
BOLD = "\x1b[1m"
RED, GREEN, YELLOW, BLUE, PURPLE, CYAN = (f"\x1b[{n}m" for n in (31, 32, 33, 34, 35, 36))
CLEAR_SCREEN = "\x1b[2J\x1b[H"

# Zuordnung Zahl -> Farbe: in Python ein Dictionary statt switch; .get() liefert den Ersatzwert.
STONE_COLORS = {1: RED, 2: YELLOW, 3: GREEN, 4: BLUE, 5: PURPLE, 6: CYAN}

BANNER = """\
╔═╗╔═╗╔╦╗╔═╗
║ ╦╠═╣║║║║╣
╚═╝╩ ╩╩ ╩╚═╝
"""

_ANSI = re.compile(r"\x1b\[[0-9;]*m")

# Farben nur, wenn ein Mensch am Terminal sitzt (isatty). NO_COLOR: Konvention von no-color.org.
color_enabled = "FORCE_COLOR" in os.environ or (sys.stdout.isatty() and "NO_COLOR" not in os.environ)


def rgb(r, g, b):
    """24-Bit-Schriftfarbe: ESC[38;2;R;G;Bm (48 statt 38 = Hintergrund)."""
    return f"\x1b[38;2;{r};{g};{b}m"


def paint(text, color):
    """Einzige Stelle, die Farbe anhängt, und damit die einzige, die RESET vergessen könnte."""
    return f"{color}{text}{RESET}" if color_enabled else text


def visible_length(text):
    return len(_ANSI.sub("", text))


def pad_right(text, width):
    return text + " " * max(0, width - visible_length(text))


def box(lines):
    """Rahmen um beliebig viele (auch gefärbte) Zeilen. Liefert Zeilen statt zu drucken: testbar."""
    inner = max(map(visible_length, lines), default=0) + 2
    return ["┌" + "─" * inner + "┐",
            *("│ " + pad_right(line, inner - 2) + " │" for line in lines),
            "└" + "─" * inner + "┘"]


def board_row(cells, note):
    """Eine Brettzeile: jede Zelle 3 breit, Stein in seiner Farbe, 0 = leer."""
    stones = (" " if c == 0 else paint(str(c), STONE_COLORS.get(c, RESET)) for c in cells)
    return "|" + "".join(f" {s} |" for s in stones) + " " + pad_right(note, 6) + "|"


if __name__ == "__main__":
    print(paint(BANNER, rgb(205, 87, 255)), end="")

    separator = "+---+---+---+---+-------+"
    board = [([1, 2, 3, 4], paint("WON!", GREEN)), ([6, 5, 0, 0], "##+")]
    for cells, note in board:
        print(separator)
        print(board_row(cells, note))
    print(separator)
    print("\n".join(box(["Ergebnis: " + paint("42.00", BOLD + GREEN), paint("Fehler: keine", RED)])))

    # ---- Prüfungen ----
    saved, color_enabled = color_enabled, True
    red = paint("ab", RED)
    assert red == "\x1b[31mab\x1b[0m"
    assert len(red) == 11 and visible_length(red) == 2
    assert len(f"{red:<6}") == 11, "Format-Breite füllt gefärbten Text nicht auf"
    assert visible_length(pad_right(red, 6)) == 6
    assert visible_length(board_row([1, 2, 3, 4], paint("WON!", GREEN))) == len(separator)
    assert len({visible_length(line) for line in box([paint("kurz", RED), "eine längere Zeile"])}) == 1
    assert rgb(1, 2, 3) == "\x1b[38;2;1;2;3m"
    color_enabled = False
    assert paint("ab", RED) == "ab"
    color_enabled = saved
    print("Demo ok")

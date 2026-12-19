"""
Konsoleneingabe so lange wiederholen, bis sie gültig ist

Wozu:      Ein Konsolenprogramm soll bei Tippfehlern nicht abstürzen und nicht mit halb gültigen Werten
           weiterarbeiten. Kleine Lesefunktionen je Eingabeart fragen so lange nach, bis der Wert passt;
           der restliche Code bekommt nur fertige Werte (int, date, bool).
Ablauf:    1. Eine allgemeine Schleife `ask(frage, pruefer)`: Zeile lesen, trimmen, Prüfer aufrufen.
           2. Der Prüfer gibt den umgewandelten Wert zurück oder wirft ValueError mit dem Hinweistext.
           3. ValueError -> Hinweis ausgeben, erneut fragen. Sonst Wert zurückgeben.
           4. Je Eingabeart eine kurze Funktion, die nur ihren Prüfer übergibt.
           5. Eingabeende (EOFError von input()) wird NICHT gefangen: sonst Endlosschleife.
Herkunft:  eigenes Projekt (privat): src/UI/Menu.java; java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
           (aus Java übertragen)
Braucht:   Python 3.11+ (geprüft mit 3.13), nur Standardbibliothek
Starten:   python3 eingabe-pruefen-in-schleife.py               (Selbsttest mit vorgegebenen Eingaben)
           python3 eingabe-pruefen-in-schleife.py --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `python3 eingabe-pruefen-in-schleife.py`

Fallstricke:
- `re.match` prüft nur den ANFANG ("12abc" passt auf r"\\d+"). Für "ganzer Text" `re.fullmatch` nehmen.
- In Python ist ValueError der übliche Weg, "passt nicht" zu melden (int(), date.fromisoformat() tun das
  selbst). Das ist hier idiomatisch; in der Java-Fassung steht dafür ein Ergebnis-Objekt.
- Nur ValueError fangen, kein nacktes `except:`. Das würde auch Strg+C (KeyboardInterrupt) und das
  Eingabeende (EOFError) schlucken, und die Schleife wäre nicht mehr zu beenden.
- `str.isdigit()` ist auch für "²" und arabisch-indische Ziffern wahr, int() scheitert dann teils.
  Für Menüziffern die Regex `[0-9]+` nehmen.
- `date.fromisoformat` nimmt seit 3.11 auch "20240229" und Wochenformate an. Erst die Form per Regex
  festlegen, dann die Gültigkeit prüfen lassen (30. Februar -> ValueError).
- Erst trimmen, dann prüfen; sonst gilt "   " als Name.
"""
import re
import sys
from collections.abc import Callable
from datetime import date
from typing import TypeVar

T = TypeVar("T")


def ask(prompt: str, parse: Callable[[str], T], read: Callable[[str], str] = input) -> T:
    """Die eine Schleife. `read` ist austauschbar, damit der Selbsttest ohne Tastatur läuft."""
    while True:
        text = read(f"{prompt}: ").strip()   # EOFError geht absichtlich nach oben durch
        try:
            return parse(text)
        except ValueError as error:
            print(f"  Fehler: {error}")


def parse_choice(low: int, high: int) -> Callable[[str], int]:
    """Grenzen als Parameter statt einer kopierten Funktion pro Bereich."""
    def parse(text: str) -> int:
        if not re.fullmatch(r"[0-9]{1,3}", text):
            raise ValueError("bitte eine Zahl eingeben")
        number = int(text)
        if not low <= number <= high:
            raise ValueError(f"nur {low} bis {high}")
        return number
    return parse


def parse_name(text: str) -> str:
    # [^\W\d_] = "Wortzeichen, aber keine Ziffer und kein Unterstrich" = Buchstabe, auch ä, é, ß.
    if not re.fullmatch(r"[^\W\d_](?:[^\W\d_]|[ '-]){1,29}", text):
        raise ValueError("2-30 Zeichen, nur Buchstaben, Leerzeichen, - und '")
    return text


def parse_digits(min_length: int, max_length: int) -> Callable[[str], str]:
    def parse(text: str) -> str:
        if not re.fullmatch(rf"[0-9]{{{min_length},{max_length}}}", text):
            raise ValueError(f"nur Ziffern, {min_length} bis {max_length} Stellen")
        return text   # bleibt Text: eine PLZ "01234" darf ihre Null nicht verlieren
    return parse


def parse_date(text: str) -> date:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        raise ValueError("Form JJJJ-MM-TT")
    try:
        return date.fromisoformat(text)
    except ValueError:
        raise ValueError("dieses Datum gibt es nicht") from None   # eigener, verständlicher Text


def parse_yes_no(text: str) -> bool:
    answers = {"j": True, "ja": True, "y": True, "true": True, "n": False, "nein": False, "no": False, "false": False}
    try:
        return answers[text.lower()]
    except KeyError:
        raise ValueError("nur j oder n") from None


def scripted(lines: list[str]) -> Callable[[str], str]:
    """Ersatz für input(): liefert vorgegebene Zeilen und wirft am Ende EOFError wie das Original."""
    remaining = iter(lines)

    def read(prompt: str) -> str:
        try:
            line = next(remaining)
        except StopIteration:
            raise EOFError from None
        print(f"{prompt}{line}")
        return line
    return read


def self_test() -> None:
    read = scripted(["abc", "7", "2", "R2D2", "  Zoë Müller-Lüdenscheidt  ", "12a", "01234",
                     "2024-2-3", "2024-02-30", "2024-02-29", "vielleicht", "J"])
    assert ask("Wahl (1-3)", parse_choice(1, 3), read) == 2
    assert ask("Name", parse_name, read) == "Zoë Müller-Lüdenscheidt"
    assert ask("PLZ", parse_digits(4, 5), read) == "01234"
    assert ask("Geburtstag (JJJJ-MM-TT)", parse_date, read) == date(2024, 2, 29)
    assert ask("Regeln bekannt (j/n)", parse_yes_no, read) is True
    try:
        ask("Wahl (1-3)", parse_choice(1, 3), read)
    except EOFError:
        print("\n  (Eingabeende erkannt)")
    else:
        raise AssertionError("Eingabeende muss EOFError geben")
    print("Demo ok")


if __name__ == "__main__":
    if "--interaktiv" in sys.argv:
        try:
            choice = ask("Wahl (1-3)", parse_choice(1, 3))
            name = ask("Name", parse_name)
            day = ask("Geburtstag (JJJJ-MM-TT)", parse_date)
            print(choice, name, day, sep=" / ")
        except (EOFError, KeyboardInterrupt):
            print("\nabgebrochen")
    else:
        self_test()

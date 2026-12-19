"""
MasterMind: schwarze und weiße Stifte korrekt zählen

Wozu:      Einen Tipp gegen den Geheimcode bewerten: schwarz = richtige Zahl an richtiger Stelle,
           weiß = richtige Zahl an falscher Stelle. Knifflig sind doppelte Zahlen: jede Stelle
           des Codes darf nur einen Stift auslösen. Naives Zählen ("kommt die Zahl irgendwo im
           Code vor?") vergibt zu viele weiße Stifte.
Ablauf:    1. Auf Kopien von Tipp und Code arbeiten.
           2. Durchgang 1: alle exakten Treffer zählen und in beiden Kopien als verbraucht markieren.
           3. Durchgang 2: für jede übrige Tipp-Stelle die erste noch freie Code-Stelle mit
              derselben Zahl suchen, weiß zählen, Code-Stelle markieren, Suche abbrechen.
Herkunft:  eigenes Projekt (privat): MasterMind/MasterMind.java (evaluate), Beschreibung MasterMind/README_MasterMind.md, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 mastermind-bewertung.py
Geprüft:   ja, am 2026-11-15 mit python3 mastermind-bewertung.py
"""
import re
from collections import Counter
from typing import Sequence


def evaluate(guess: Sequence[int], secret: Sequence[int]) -> tuple[int, int]:
    """Liefert (schwarz, weiß). Verändert die Eingaben nicht."""
    if len(guess) != len(secret):
        raise ValueError("Tipp und Code müssen gleich lang sein")

    # Durchgang 1 muss vollständig durchlaufen, bevor weiß gezählt wird. Sonst könnte eine
    # Tipp-Stelle eine Code-Stelle als "weiß" verbrauchen, die weiter hinten ein exakter Treffer
    # gewesen wäre.
    black = sum(g == s for g, s in zip(guess, secret))

    # Statt verbrauchte Stellen mit Sonderwerten zu markieren, kommen die übrigen in neue Listen.
    # Das Original (Java) schreibt 0 in den Tipp und 7 in den Code: zwei verschiedene Werte
    # außerhalb von 1-6, damit Markierung nie auf Markierung passt.
    rest_guess = [g for g, s in zip(guess, secret) if g != s]
    rest_secret = [s for g, s in zip(guess, secret) if g != s]

    white = 0
    for value in rest_guess:
        if value in rest_secret:
            white += 1
            rest_secret.remove(value)  # entfernt nur das ERSTE Vorkommen: genau eine Stelle verbraucht
    return black, white


def evaluate_by_counting(guess: Sequence[int], secret: Sequence[int]) -> tuple[int, int]:
    """Dasselbe Ergebnis ohne Schleifen über Stellen: Pro Zahl stimmen min(Anzahl im Tipp, Anzahl
    im Code) Stellen überein, egal wo. Davon die exakten Treffer abziehen, der Rest ist weiß."""
    black = sum(g == s for g, s in zip(guess, secret))
    common = Counter(guess) & Counter(secret)  # "&" nimmt je Schlüssel das Minimum
    return black, common.total() - black


def parse_code(text: str) -> list[int] | None:
    """Eingabe wie '1234' prüfen und in Zahlen umwandeln; None bei ungültiger Eingabe."""
    # fullmatch, nicht match: match prüft nur den Anfang und ließe "12345" durch.
    if not re.fullmatch(r"[1-6]{4}", text):
        return None
    return [int(c) for c in text]


if __name__ == "__main__":
    cases = [
        ("1234", "1234", (4, 0)),
        ("4321", "1234", (0, 4)),
        ("5555", "1234", (0, 0)),
        # Die Doppel-Falle: der Code enthält nur EINE 1, also nur ein Stift (der schwarze).
        ("1111", "1234", (1, 0)),
        # Tipp 1 2 1 1 gegen 1 1 2 2: Stelle 1 schwarz; die 2 und eine der übrigen Einsen weiß.
        ("1211", "1122", (1, 2)),
        ("1166", "6611", (0, 4)),
        # Die erste 2 darf die 2 im Code nicht als weiß verbrauchen: sie gehört dem exakten Treffer dahinter.
        ("2255", "1234", (1, 0)),
    ]
    for guess_text, secret_text, expected in cases:
        guess, secret = parse_code(guess_text), parse_code(secret_text)
        assert guess and secret
        assert evaluate(guess, secret) == expected, (guess_text, secret_text)
        assert evaluate_by_counting(guess, secret) == expected
        assert secret == parse_code(secret_text)  # Eingabe unverändert

    assert parse_code("1237") is None and parse_code("123") is None and parse_code("12345") is None
    print("ok")

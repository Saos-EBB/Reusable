"""
Eigene Ausnahmeklassen (Python-Gegenstück zu Javas geprüften und ungeprüften Ausnahmen)

Wozu:      Eigene Ausnahmen geben einem Fehler einen Namen, den der Aufrufer gezielt fangen kann. Python
           kennt keine geprüften Ausnahmen: was eine Funktion wirft, steht nur im Docstring. Umso wichtiger
           sind eine eigene Basisklasse und die richtige Reihenfolge der except-Blöcke.
Ablauf:    1. Eine Basisklasse für alle eigenen Fehler der Anwendung, davon die konkreten ableiten.
           2. Wo es passt, zusätzlich von der eingebauten Ausnahme erben (ValueError), damit bestehender
              Code sie weiter fängt.
           3. Beim Fangen: spezielle except-Blöcke vor allgemeinen.
           4. Beim Umverpacken "raise … from err", damit die Ursache erhalten bleibt.
Herkunft:  eigenes Projekt (privat): PersonalManagement/InvalidPersonNameException.java;
           eigenes Projekt (privat): calc/calc/NegativeNumberError.java, Calculator.java, CalculatorApp.java
           (Java-Originale, hier übertragen)
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 eigene-exceptions-geprueft-und-ungeprueft.py
Geprüft:   ja, am 2026-11-15 mit python3 eigene-exceptions-geprueft-und-ungeprueft.py
"""
import math


class AppError(Exception):
    """Basis aller eigenen Fehler: der Aufrufer kann mit einem except alles Eigene fangen, ohne
    fremde Fehler (KeyError, TypeError aus einem Programmierfehler) mit zu verschlucken."""


class InvalidNameError(AppError, ValueError):
    """Zusätzlich ein ValueError: wer schon 'except ValueError' schreibt, fängt sie weiterhin."""


class NegativeNumberError(AppError):
    def __init__(self, value: float) -> None:
        super().__init__(f"Wurzel aus negativer Zahl nicht möglich: {value}")
        self.value = value  # Daten zum Fehler als Attribut, nicht nur im Text


def square_root(a: float) -> float:
    """Wirft NegativeNumberError. Das steht nur hier im Docstring; kein Werkzeug erzwingt das Fangen."""
    if a < 0:
        raise NegativeNumberError(a)
    return math.sqrt(a)


def require_name(name: str) -> str:
    if not name.strip():
        raise InvalidNameError("Name darf nicht leer sein")
    return name.strip()


def parse_age(text: str) -> int:
    try:
        return int(text)
    except ValueError as err:
        # "from err" setzt __cause__: im Traceback steht dann "The above exception was the direct cause".
        # Ohne from hängt Python die Ursache zwar auch an, aber als "During handling … another exception
        # occurred", was wie ein Fehler in der Fehlerbehandlung aussieht.
        raise InvalidNameError(f"Alter ist keine Zahl: {text}") from err


def run_calculator(inputs: list[str]) -> list[str]:
    log = []
    for text in inputs:
        try:
            log.append(f"sqrt = {square_root(float(text))}")
        except NegativeNumberError as err:
            # Speziell VOR allgemein: Python nimmt den ersten passenden Block. Stünde "except Exception"
            # oben, käme dieser Block nie dran, und anders als Java meldet das niemand.
            log.append(f"Fehler: {err}")
        except ValueError:
            log.append("Fehler: ungültige Eingabe")
        # Kein nacktes "except:" und kein "except Exception" als Auffangnetz: das versteckt Programmierfehler,
        # und ein nacktes except fängt sogar KeyboardInterrupt (Strg+C).
    return log


if __name__ == "__main__":
    assert run_calculator(["9", "abc", "-4", "2.25"]) == [
        "sqrt = 3.0",
        "Fehler: ungültige Eingabe",
        "Fehler: Wurzel aus negativer Zahl nicht möglich: -4.0",
        "sqrt = 1.5",
    ]

    try:
        require_name("   ")
        raise AssertionError("hätte werfen müssen")
    except AppError as err:  # über die eigene Basis gefangen
        assert isinstance(err, ValueError) and "leer" in str(err)

    try:
        parse_age("zwölf")
        raise AssertionError("hätte werfen müssen")
    except InvalidNameError as err:
        assert isinstance(err.__cause__, ValueError)  # Ursache bleibt erhalten

    try:
        square_root(-1)
    except NegativeNumberError as err:
        assert err.value == -1
    print("ok")

"""
Rechner in umgekehrter polnischer Notation (RPN)

Wozu:      Ausdrücke wie "3 4 + 2 *" ohne Klammern und ohne Vorrangregeln auswerten. Das ist die
           einfachste Form eines Interpreters und zeigt, wie ein Stack als Zwischenspeicher dient.
Ablauf:    1. Eingabe an Leerzeichen in Token zerlegen.
           2. Token ist eine Zahl -> auf den Stack.
           3. Token ist ein Befehl -> prüfen, ob genug Werte auf dem Stack liegen (Stelligkeit).
           4. Operanden nur ANSEHEN, Ergebnis berechnen; bei einem Fehler bleibt der Stack unverändert.
           5. Erst bei Erfolg die Operanden entfernen und das Ergebnis ablegen.
Herkunft:  eigenes Projekt (privat): RPNRechner/TaschenRechnerV42Adv.java (Beschreibung: RPNRechner/README.md), dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 rpn-rechner-mit-stack.py        (Demo)   oder   python3 rpn-rechner-mit-stack.py -i   (interaktiv)
Geprüft:   ja, am 2026-11-15 mit python3 rpn-rechner-mit-stack.py
"""
import math
import re
import sys
from typing import Callable


class RpnError(Exception):
    """Fachlicher Fehler (Division durch 0 usw.). Der Stack ist danach unverändert."""


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise RpnError(message)


def _divide(a: float, b: float) -> list[float]:
    _require(b != 0, "Division durch 0")
    return [a / b]


def _sqrt(x: float) -> list[float]:
    _require(x >= 0, "Wurzel aus negativer Zahl")
    return [math.sqrt(x)]


def _inverse(x: float) -> list[float]:
    _require(x != 0, "Kehrwert von 0")
    return [1 / x]


def _ln(x: float) -> list[float]:
    _require(x > 0, "ln braucht eine positive Zahl")
    return [math.log(x)]


def _factorial(x: float) -> list[float]:
    # Über 170! passt das Ergebnis nicht mehr in einen float.
    _require(0 <= x <= 170 and x == int(x), "Fakultät braucht eine ganze Zahl von 0 bis 170")
    return [float(math.factorial(int(x)))]


# Befehl -> (Stelligkeit, Funktion). Die Funktion bekommt die Operanden in Eingabereihenfolge:
# der letzte Parameter lag oben auf dem Stack. "5 3 -" ruft also f(5, 3) auf und ergibt 2.
# Genau hier passiert der klassische Fehler: wer zweimal pop() aufruft, bekommt zuerst die 3 und
# rechnet leicht 3 - 5. Rückgabe ist die Liste der Werte, die zurück auf den Stack kommen;
# dadurch passen auch die Stack-Befehle (swap, dup, drop) ins selbe Schema.
COMMANDS: dict[str, tuple[int, Callable[..., list[float]]]] = {
    "+": (2, lambda a, b: [a + b]),
    "-": (2, lambda a, b: [a - b]),
    "*": (2, lambda a, b: [a * b]),
    "/": (2, _divide),
    "yx": (2, lambda y, x: [math.pow(y, x)]),
    "sqrt": (1, _sqrt),
    "inv": (1, _inverse),
    "ln": (1, _ln),
    "fact": (1, _factorial),
    "swap": (2, lambda a, b: [b, a]),
    "dup": (1, lambda a: [a, a]),
    "drop": (1, lambda a: []),
    "pi": (0, lambda: [math.pi]),
}

# float() nähme auch "nan", "inf" und "1_000" an; hier nur Ziffernformen zulassen.
# "-3" ist eine Zahl, ein einzelnes "-" nicht.
NUMBER = re.compile(r"[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?")


class RpnCalculator:
    def __init__(self) -> None:
        self.stack: list[float] = []  # Ende der Liste = oberstes Element

    def enter(self, token: str) -> None:
        if NUMBER.fullmatch(token):
            self.stack.append(float(token))
            return
        if token == "clear":
            self.stack.clear()
            return
        if token not in COMMANDS:
            raise RpnError(f"Unbekannter Befehl: {token}")
        arity, function = COMMANDS[token]
        # Stelligkeit VOR der Ausführung prüfen, sonst scheitert pop() auf leerem Stack mittendrin.
        if len(self.stack) < arity:
            raise RpnError(f"{token} braucht {arity} Wert(e) auf dem Stack")
        split = len(self.stack) - arity  # nicht stack[-arity:]: bei arity 0 wäre das der ganze Stack
        try:
            results = function(*self.stack[split:])  # wirft bei Fehler; Stack noch unberührt
        except OverflowError:
            raise RpnError("Ergebnis zu groß") from None
        self.stack[split:] = results  # Operanden durch Ergebnis ersetzen

    def enter_line(self, line: str) -> None:
        for token in line.split():
            self.enter(token)

    def display(self) -> str:
        """Die obersten vier Ebenen; Ebene 1 (oben auf dem Stack) steht unten wie beim Taschenrechner."""
        lines = []
        for level in range(4, 0, -1):
            value = f"{self.stack[-level]:22f}" if level <= len(self.stack) else ""
            lines.append(f"{level}:{value}")
        return "\n".join(lines)


def _fails(calculator: RpnCalculator, token: str) -> bool:
    try:
        calculator.enter(token)
        return False
    except RpnError:
        return True


if __name__ == "__main__":
    if sys.argv[1:] == ["-i"]:
        calc = RpnCalculator()
        for input_line in sys.stdin:
            for word in input_line.split():
                if word == "exit":
                    sys.exit()
                try:
                    calc.enter(word)
                except RpnError as error:
                    print(error)
            print(calc.display())
        sys.exit()

    c = RpnCalculator()
    c.enter_line("3 4 + 2 *")                 # (3 + 4) * 2
    assert c.stack == [14]

    c.enter_line("clear 5 3 -")               # Reihenfolge: 5 - 3, nicht 3 - 5
    assert c.stack == [2]
    c.enter_line("clear 2 10 yx")
    assert c.stack == [1024]
    c.enter_line("clear 8 -2 /")              # "-2" ist eine Zahl, kein Minus
    assert c.stack == [-4]
    c.enter_line("clear 1 2 swap dup")
    assert c.stack == [2, 1, 1]
    c.enter_line("clear 5 fact 16 sqrt")
    assert c.stack == [120, 4]
    c.enter_line("clear 9 pi drop")
    assert c.stack == [9]

    # Fehler lassen den Stack unverändert.
    c.enter_line("clear 7 0")
    assert _fails(c, "/") and c.stack == [7, 0]
    c.enter_line("clear -4")
    assert _fails(c, "sqrt") and _fails(c, "ln") and _fails(c, "fact")
    assert _fails(c, "+") and c.stack == [-4]
    assert _fails(c, "foo") and _fails(c, "nan")

    c.enter_line("clear 1 2 3 4 5")
    print(c.display())                        # zeigt 2 bis 5, die 1 liegt tiefer
    assert c.display().splitlines()[0].startswith("4:") and len(c.display().splitlines()) == 4
    print("ok")

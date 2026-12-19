"""
Textmenü mit Schleife und Verteiler (match/case oder Wörterbuch)

Wozu:      Das Grundgerüst jedes Konsolenprogramms mit mehreren Funktionen: Menü zeigen, Wahl lesen,
           passende Funktion aufrufen, wiederholen, bis "Beenden" gewählt wird.
Ablauf:    1. Schleife: Menü ausgeben, eine Zeile lesen.
           2. Verteilen: `match` über die Wahl, je Menüpunkt genau ein Funktionsaufruf. Die Funktion holt
              sich ihre weiteren Eingaben selbst und gibt einen Text zurück.
           3. Der Rückgabetext wird an einer Stelle ausgegeben.
           4. Eine Wahl beendet die Schleife; unbekannte Wahl -> Hinweis und weiter.
           5. try/except um den ganzen Befehl: ein Fehler in einem Menüpunkt beendet nicht das Programm.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Main.java, first-steps-in-java/src/BibFixed.java;
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (aus Java übertragen)
Braucht:   Python 3.10+ (match/case; geprüft mit 3.13), nur Standardbibliothek
Starten:   python3 konsolenmenue-befehlsverteiler.py               (Selbsttest mit vorgegebenen Eingaben)
           python3 konsolenmenue-befehlsverteiler.py --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `python3 konsolenmenue-befehlsverteiler.py`

Fallstricke:
- Python hatte lange kein switch. Vor 3.10 nimmt man ein Wörterbuch Wahl -> Funktion (unten als
  `COMMANDS` gezeigt); das ist auch heute die kürzeste Form, wenn alle Zweige gleich aussehen.
- `match` fällt nie durch, mehrere Werte pro Zweig mit `|`. Der Auffangzweig ist `case _:`.
- Achtung bei `case name:` mit einem nackten Namen: das VERGLEICHT nicht mit der Variable, sondern
  bindet den Wert an diesen Namen und passt immer. Konstanten als Literal oder mit Punkt (Priority.HIGH).
- Nur `Exception` fangen, nicht alles: `except:` schluckt auch Strg+C und EOFError.
- Funktionen, die Text zurückgeben statt zu drucken, prüft man mit einem einfachen Vergleich.
- EOFError von input() (leere Pipe, Strg+D) wie "Beenden" behandeln.
"""
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum

MENU = """
--- MENÜ ---
[1] Aufgaben anzeigen
[2] Aufgabe hinzufügen
[3] Aufgabe erledigen
[0] Beenden
Wahl: """


class Priority(Enum):
    HIGH = "hoch"
    NORMAL = "normal"
    LOW = "tief"


@dataclass
class Task:
    title: str
    priority: Priority


def parse_priority(text: str) -> Priority:
    """Zuordnung Eingabe -> Enum. Als match-Ausdruck; ein dict.get(text, Priority.NORMAL) ginge genauso."""
    match text.strip().upper():
        case "H" | "HOCH":
            return Priority.HIGH
        case "T" | "TIEF":
            return Priority.LOW
        case _:
            return Priority.NORMAL


class TaskMenu:
    def __init__(self, read: Callable[[str], str] = input, write: Callable[[str], None] = print) -> None:
        self.tasks: list[Task] = []
        self.read = read      # austauschbar, damit der Selbsttest ohne Tastatur läuft
        self.write = write

    # ── Je Menüpunkt eine Methode, Rückgabe = Text ───────────────────────────────────────────────
    def list_tasks(self) -> str:
        if not self.tasks:
            return "Keine Aufgaben."
        return "\n".join(f"{i}. {t.title} ({t.priority.value})" for i, t in enumerate(self.tasks, start=1))

    def add_task(self) -> str:
        title = self.read("Titel: ").strip()
        if not title:
            return "Abgebrochen: Titel fehlt."
        self.tasks.append(Task(title, parse_priority(self.read("Priorität (H/N/T): "))))
        return f"Hinzugefügt: {title}"

    def complete_task(self) -> str:
        number = int(self.read("Nummer: "))        # "abc" -> ValueError -> except in run()
        if not 1 <= number <= len(self.tasks):
            raise ValueError(f"Nummer {number} gibt es nicht")
        return f"Erledigt: {self.tasks.pop(number - 1).title}"

    def dispatch(self, choice: str) -> str:
        """Der Verteiler. Eigene Methode, damit man ihn ohne Schleife prüfen kann."""
        match choice:
            case "1":
                return self.list_tasks()
            case "2":
                return self.add_task()
            case "3":
                return self.complete_task()
            case _:
                return f"Ungültige Wahl: {choice}"

    def run(self) -> None:
        while True:
            try:
                choice = self.read(MENU).strip()
            except EOFError:
                choice = "0"
            if choice == "0":
                self.write("Tschüss.")
                return
            try:
                result = self.dispatch(choice)
            except Exception as error:             # Netz um den ganzen Befehl; das Menü kommt wieder
                result = f"Fehler: {error}"
            self.write(result)                      # die eine Ausgabestelle


# Die Wörterbuch-Variante desselben Verteilers: Wahl -> ungebundene Methode. Neue Menüpunkte sind eine Zeile.
COMMANDS: dict[str, Callable[[TaskMenu], str]] = {
    "1": TaskMenu.list_tasks,
    "2": TaskMenu.add_task,
    "3": TaskMenu.complete_task,
}


def dispatch_with_dict(menu: TaskMenu, choice: str) -> str:
    command = COMMANDS.get(choice)
    return command(menu) if command else f"Ungültige Wahl: {choice}"


def self_test() -> None:
    assert parse_priority(" h ") is Priority.HIGH and parse_priority("?") is Priority.NORMAL

    script = iter(["1", "2", "Bericht schreiben", "h", "2", "Blumen gießen", "",
                   "9", "3", "abc", "3", "7", "3", "1", "1"])    # danach Eingabeende statt "0"
    log: list[str] = []

    def read(prompt: str) -> str:
        try:
            return next(script)
        except StopIteration:
            raise EOFError from None

    menu = TaskMenu(read, log.append)
    menu.run()
    assert log[0] == "Keine Aufgaben."
    assert "Ungültige Wahl: 9" in log
    assert any(line.startswith("Fehler: invalid literal") for line in log), "Fehler beendet das Programm nicht"
    assert "Fehler: Nummer 7 gibt es nicht" in log
    assert "Erledigt: Bericht schreiben" in log
    assert log[-2] == "1. Blumen gießen (normal)"
    assert log[-1] == "Tschüss."
    assert dispatch_with_dict(menu, "1") == menu.dispatch("1")
    assert dispatch_with_dict(menu, "x") == "Ungültige Wahl: x"
    print("\n".join(log))
    print("Demo ok")


if __name__ == "__main__":
    if "--interaktiv" in sys.argv:
        TaskMenu().run()
    else:
        self_test()

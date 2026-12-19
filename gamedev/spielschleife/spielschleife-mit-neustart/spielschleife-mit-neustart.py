"""
Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?

Wozu:      Gerüst für jedes Konsolenspiel, das man mehrmals hintereinander spielen kann, ohne das Programm neu zu
           starten. Trennt, was einmal passiert (Daten laden), was pro Partie passiert (Auswahl, Kampf) und was
           zwischen zwei Partien wieder auf Anfang muss.
Ablauf:    1. Einmal vor der Schleife: Daten laden.
           2. Äußere Schleife, solange der Spieler weiterspielen will:
              a) Auswahl treffen, Gegner würfeln.
              b) Partie spielen (innere Schleife: bis jemand gewonnen hat ODER die Runden aufgebraucht sind).
              c) Zustand der Partie zurücksetzen, auch wenn die Partie mit einem Fehler endete.
              d) Fragen, ob es weitergeht.
Herkunft:  eigenes Projekt (privat): src/Logik/GameEngine.java, src/Main.java; eigenes Projekt (privat): MasterMind/MasterMind.java (main)
           (Java; hier nach Python übertragen). Anders als im Original spielt die Partie mit KOPIEN der Figuren
           aus dem Datenbestand, statt die Bestandsobjekte nach dem Kampf zu heilen.
Braucht:   nichts (Standardbibliothek). Geprüft mit Python 3.13.
Starten:   python3 spielschleife-mit-neustart.py          (Prüfungen mit eingespielten Eingaben)
           python3 spielschleife-mit-neustart.py play     (spielen im Terminal)
Geprüft:   ja, am 2026-11-16 mit python3 spielschleife-mit-neustart.py (Demo mit Assertions, "play" mit eingespielten Eingaben)
"""

import random
import sys
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum

MAX_ROUNDS = 20


@dataclass(frozen=True)
class FighterTemplate:
    """Vorlage im Datenbestand. frozen: eine Partie kann sie gar nicht verändern."""
    name: str
    max_hp: int
    attack: int

    def spawn(self) -> "Fighter":
        return Fighter(self.name, self.attack, self.max_hp)


@dataclass
class Fighter:
    """Figur in einer laufenden Partie. Lebt nur so lange wie die Partie."""
    name: str
    attack: int
    hp: int


class Result(Enum):
    WIN = "win"
    LOSS = "loss"
    DRAW = "draw"


class GameLoop:
    # Eingabe, Ausgabe und Zufall kommen von außen: im Spiel input/print, im Test feste Werte.
    # read_line liefert None, wenn die Eingabe zu Ende ist.
    def __init__(self, read_line: Callable[[], str | None], show: Callable[[str], None], rng: random.Random) -> None:
        self.read_line = read_line
        self.show = show
        self.rng = rng
        self.load_count = 0                 # nur für die Prüfung
        self.results: list[Result] = []
        self.status = ""                    # Zustand, der zur Partie gehört und danach weg muss

    def load_roster(self) -> list[FighterTemplate]:
        # Im echten Spiel liest das eine Datei. Pfade relativ zum Arbeitsverzeichnis brechen, sobald man aus einem
        # anderen Ordner startet; besser relativ zur Datei: Path(__file__).parent / "fighters.json".
        self.load_count += 1
        return [FighterTemplate("Glutkatze", 30, 9), FighterTemplate("Moosbär", 42, 6), FighterTemplate("Sturmfink", 24, 12)]

    def run(self) -> None:
        roster = self.load_roster()         # 1. einmal, VOR der Schleife
        again = True
        while again:
            chosen = self._choose(roster)
            if chosen is None:              # Eingabe zu Ende
                return
            rolled = self.rng.choice(roster)
            try:
                result = self.battle(chosen.spawn(), rolled.spawn())   # frische Kopien je Partie
                self.results.append(result)
                self.show(f"Ergebnis: {result.value}")
            finally:
                self.status = ""            # Zurücksetzen auch nach einer Ausnahme in der Partie
            again = self._ask_yes_no("Nochmal? (j/n)")
        self.show("Bis bald.")

    def battle(self, player: Fighter, opponent: Fighter) -> Result:
        # Innere Schleife. Die Bedingung trennt die zwei Gründe fürs Ende: jemand ist besiegt ODER die Runden sind
        # aufgebraucht. Danach wird ausgewertet, welcher Grund es war.
        self.status = f"{player.name} gegen {opponent.name}"
        self.show(self.status)
        rounds = 0
        while player.hp > 0 and opponent.hp > 0 and rounds < MAX_ROUNDS:
            opponent.hp -= self.rng.randint(1, player.attack)
            if opponent.hp > 0:
                player.hp -= self.rng.randint(1, opponent.attack)
            rounds += 1
        if opponent.hp <= 0:
            return Result.WIN
        return Result.LOSS if player.hp <= 0 else Result.DRAW

    def _choose(self, roster: list[FighterTemplate]) -> FighterTemplate | None:
        """Auswahl mit Wiederholung bei ungültiger Eingabe. None = Eingabe zu Ende."""
        while True:
            self.show("\n".join(["Wähle deine Figur:", *(f"  {i}. {f.name}" for i, f in enumerate(roster, 1)), "  z. Zufall"]))
            line = self.read_line()
            if line is None:
                return None
            text = line.strip().lower()
            if text == "z":
                return self.rng.choice(roster)
            # isdecimal() vor int(): int() nähme auch "-1" an, und roster[-1] wäre still die LETZTE Figur.
            if text.isdecimal() and 1 <= int(text) <= len(roster):
                return roster[int(text) - 1]
            self.show(f"Bitte 1-{len(roster)} oder z.")

    def _ask_yes_no(self, question: str) -> bool:
        """Nur klare Antworten zählen. Alles andere wird nochmal gefragt, statt still als "nein" zu gelten."""
        while True:
            self.show(question)
            line = self.read_line()
            if line is None:                # Eingabe zu Ende: aufhören statt endlos fragen
                return False
            text = line.strip().lower()
            if text in ("j", "ja", "y"):
                return True
            if text in ("n", "nein"):
                return False
            self.show("Bitte j oder n.")


def read_terminal_line() -> str | None:
    try:
        return input()
    except (EOFError, KeyboardInterrupt):   # Strg+D oder Strg+C: wie "Eingabe zu Ende" behandeln
        return None


def demo() -> None:
    # Figur 1, nochmal; ungültig, dann Zufall, unklare Antwort, nochmal; Figur 3, Schluss.
    inputs = ["1", "j", "9", "z", "vielleicht", "ja", "3", "n"]
    output: list[str] = []
    game = GameLoop(lambda: inputs.pop(0) if inputs else None, output.append, random.Random(42))
    game.run()

    assert game.load_count == 1, "Daten nur einmal geladen"
    assert len(game.results) == 3
    assert not inputs
    assert game.status == "", "Partie-Zustand zurückgesetzt"
    assert "Bitte 1-3 oder z." in output and "Bitte j oder n." in output
    assert output[-1] == "Bis bald."

    # Der Datenbestand bleibt unberührt: eine veränderte Kopie ändert die Vorlage nicht.
    template = game.load_roster()[0]
    template.spawn().hp = 1
    assert template.spawn().hp == template.max_hp

    # Rundengrenze: zwei Figuren, die sich kaum schaden, enden unentschieden statt endlos.
    assert game.battle(Fighter("A", 1, 1000), Fighter("B", 1, 1000)) is Result.DRAW

    # Eingabe bricht mitten in der Auswahl ab: die Schleife endet ohne Ausnahme.
    cut = GameLoop(lambda: None, lambda _: None, random.Random(1))
    cut.run()
    assert cut.results == []

    # Negative Zahl wird abgelehnt und nicht als Index von hinten gelesen.
    negative: list[str] = []
    GameLoop(lambda it=iter(["-1"]): next(it, None), negative.append, random.Random(1)).run()
    assert "Bitte 1-3 oder z." in negative

    print(f"demo ok: {', '.join(r.value for r in game.results)}, einmal geladen, Zustand zurückgesetzt")


if __name__ == "__main__":
    if sys.argv[1:] == ["play"]:
        GameLoop(read_terminal_line, print, random.Random()).run()
    else:
        demo()

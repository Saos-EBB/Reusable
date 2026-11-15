"""
Erweiterbare Spiele über Handler-Protokoll, Registry und JSON-Zustand
Wozu:      Mehrere Varianten derselben Sache (hier Mini-Spiele) sollen dazukommen können, ohne dass
           der aufrufende Dienst oder das Datenbankschema sich ändert. Jede Variante erfüllt dasselbe
           Protokoll; der Zustand liegt als JSON in EINER Tabelle mit Typ-Spalte.
Ablauf:    1. Protocol GameHandler: create_initial_state, apply_move, get_winner, shape_board_update.
           2. Jedes Spiel wird per Dekorator @register unter seinem game_type in die Registry eingetragen.
           3. Der Dienst lädt die Zeile {game_type, state}, holt den Handler, ruft apply_move und
              speichert den neuen Zustand zurück.
           4. Nach außen geht nie der rohe Zustand, sondern shape_board_update(state): der Handler
              entscheidet, was alle sehen dürfen.
Herkunft:  YourBrand: backend/src/modules/(intern)/games/game-handler.interface.ts, game.registry.ts,
           rps.handler.ts, tictactoe.handler.ts; Begründung: backend/docs/adr/0001-(intern)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 handler-interface-mit-registry.py
Geprüft:   ja, am 2026-11-15 mit python3 handler-interface-mit-registry.py
"""
import json
from dataclasses import dataclass
from typing import Any, Protocol

Json = dict[str, Any]  # so kommt ein JSONB-Feld aus der DB; die Form ist Vertrag des Handlers


class InvalidMove(Exception):
    pass


class GameHandler(Protocol):
    # Protocol statt Basisklasse: ein Handler muss nichts erben, nur die Methoden haben
    # (strukturelle Typisierung, wie ein TypeScript-Interface).
    game_type: str

    def create_initial_state(self) -> Json: ...
    def apply_move(self, state: Json, move: Json, role: str) -> tuple[Json, bool]:
        """Rein: ändert state nicht. Liefert (neuer Zustand, beendet). Wirft InvalidMove."""
        ...
    def get_winner(self, state: Json) -> str | None: ...
    def shape_board_update(self, state: Json) -> Json: ...


REGISTRY: dict[str, GameHandler] = {}


def register(cls):
    """Klassendekorator: Anmelden steht direkt an der Klasse, keine zentrale Liste zu pflegen.

    Fallstrick: Der Dekorator läuft erst beim Import des Moduls. Liegen Handler in eigenen Dateien,
    muss irgendwer sie importieren, sonst fehlen sie in der Registry.
    """
    handler = cls()
    if handler.game_type in REGISTRY:  # doppelt = Verdrahtungsfehler, sofort melden statt überschreiben
        raise ValueError(f"Doppelter Spieltyp: {handler.game_type}")
    REGISTRY[handler.game_type] = handler
    return cls


@register
class RpsHandler:
    """Schere-Stein-Papier: beide ziehen verdeckt."""
    game_type = "rps"
    BEATS = {"rock": "scissors", "paper": "rock", "scissors": "paper"}

    def create_initial_state(self) -> Json:
        return {"initiator": None, "target": None}

    def apply_move(self, state: Json, move: Json, role: str) -> tuple[Json, bool]:
        choice = move.get("choice")
        if choice not in self.BEATS:  # der Zug kommt vom Client: prüfen
            raise InvalidMove("Unbekannte Wahl")
        if state[role] is not None:
            raise InvalidMove("Schon gezogen")
        new_state = {**state, role: choice}  # Kopie, Eingabe bleibt unberührt
        return new_state, None not in (new_state["initiator"], new_state["target"])

    def get_winner(self, state: Json) -> str | None:
        i, t = state["initiator"], state["target"]
        if not i or not t or i == t:
            return None
        return "initiator" if self.BEATS[i] == t else "target"

    def shape_board_update(self, state: Json) -> Json:
        # Solange nur einer gezogen hat, darf dessen Wahl nicht hinaus, sonst liest der Zweite mit.
        both = None not in (state["initiator"], state["target"])
        return {"both_submitted": both,
                "initiator": state["initiator"] if both else None,
                "target": state["target"] if both else None}


@register
class NimHandler:
    """Nim: abwechselnd 1-3 Hölzer nehmen, wer das letzte nimmt, gewinnt."""
    game_type = "nim"

    def create_initial_state(self) -> Json:
        return {"left": 7, "turn": "initiator", "last_mover": None}

    def apply_move(self, state: Json, move: Json, role: str) -> tuple[Json, bool]:
        take = move.get("take")
        if state["turn"] != role:
            raise InvalidMove("Nicht am Zug")
        # type(...) is int statt isinstance: True ist in Python ein int und würde als 1 durchgehen.
        if type(take) is not int or not 1 <= take <= min(3, state["left"]):
            raise InvalidMove("1 bis 3 Hölzer, höchstens so viele wie da sind")
        new_state = {"left": state["left"] - take,
                     "turn": "target" if role == "initiator" else "initiator",
                     "last_mover": role}
        return new_state, new_state["left"] == 0

    def get_winner(self, state: Json) -> str | None:
        return state["last_mover"] if state["left"] == 0 else None

    def shape_board_update(self, state: Json) -> Json:
        return {"left": state["left"], "turn": state["turn"]}


@dataclass
class GameRow:
    """Steht für eine Tabellenzeile: game_type text, state jsonb, winner text."""
    game_type: str
    state: str  # serialisiertes JSON
    winner: str | None = None


def start(game_type: str) -> GameRow:
    return GameRow(game_type, json.dumps(REGISTRY[game_type].create_initial_state()))


def move(row: GameRow, role: str, the_move: Json) -> Json:
    """Der Dienst kennt nur das Protokoll. Liefert, was an die Clients geht."""
    if row.winner is not None:
        raise InvalidMove("Spiel ist beendet")
    handler = REGISTRY[row.game_type]
    new_state, finished = handler.apply_move(json.loads(row.state), the_move, role)
    # Echte DB: Lesen und Schreiben in einer Transaktion mit SELECT ... FOR UPDATE.
    row.state = json.dumps(new_state)
    if finished:
        row.winner = handler.get_winner(new_state) or "draw"
    return {**handler.shape_board_update(new_state), "finished": finished, "winner": row.winner}


def _raises(fn) -> bool:
    try:
        fn()
    except InvalidMove:
        return True
    return False


if __name__ == "__main__":
    assert list(REGISTRY) == ["rps", "nim"]

    rps = start("rps")
    first = move(rps, "initiator", {"choice": "rock"})
    assert first["initiator"] is None and not first["both_submitted"]  # bleibt verdeckt
    assert _raises(lambda: move(rps, "initiator", {"choice": "paper"}))
    second = move(rps, "target", {"choice": "scissors"})
    assert second["finished"] and second["winner"] == "initiator" and second["initiator"] == "rock"

    nim = start("nim")
    assert _raises(lambda: move(nim, "target", {"take": 1}))
    assert _raises(lambda: move(nim, "initiator", {"take": 4}))
    assert _raises(lambda: move(nim, "initiator", {"take": True}))
    move(nim, "initiator", {"take": 3})
    move(nim, "target", {"take": 1})
    last = move(nim, "initiator", {"take": 3})
    assert last["left"] == 0 and last["winner"] == "initiator"

    # apply_move ist rein: Handler lassen sich ohne DB und Mocks testen.
    before = {"left": 7, "turn": "initiator", "last_mover": None}
    NimHandler().apply_move(before, {"take": 2}, "initiator")
    assert before["left"] == 7
    print("rps:", second, "\nnim:", last, "\nok")

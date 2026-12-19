"""
Gitterkarte: Wände als Kanten-Set
Wozu:      Karte aus Feldern, zwischen denen Wände stehen können (Labyrinth, Dungeon). Die Wand gehört zu
           keinem der beiden Felder, sondern zur Kante dazwischen. So gibt es genau eine Stelle, an der sie
           steht, und "von A nach B gesperrt, von B nach A offen" kann nicht passieren.
Ablauf:    1. Feld = Tupel (x, y). Wand = frozenset({a, b}): eine Menge hat keine Reihenfolge, damit ist
              edge(a, b) == edge(b, a) ohne Sortieren erfüllt.
           2. Alle Wände liegen in EINEM set.
           3. neighbor(): Nachbarfeld über eine Delta-Tabelle pro Richtung, None am Kartenrand.
           4. move(): Nachbar holen, Kante nachschlagen, Ergebnis als Moved | Blocked.
Herkunft:  eigenes Projekt (privat): games/text-adventure/newPke/logik/map/grid.ts, logik/map/types.ts (TypeScript; dort sind
           Felder Strings "x,y" und Kanten sortierte Strings "a|b")
Braucht:   nichts (geprüft mit Python 3.13; match braucht 3.10)
Starten:   python3 gitter-mit-kanten-als-waenden.py
Geprüft:   ja, am 2026-11-15 mit python3 gitter-mit-kanten-als-waenden.py
"""
from collections import deque
from dataclasses import dataclass, field
from typing import Literal

Coord = tuple[int, int]  # x = links -> rechts, y = unten -> oben
Edge = frozenset[Coord]
Dir = Literal["n", "e", "s", "w"]

DELTA: dict[Dir, Coord] = {"n": (0, 1), "e": (1, 0), "s": (0, -1), "w": (-1, 0)}


def edge(a: Coord, b: Coord) -> Edge:
    """Kante zwischen zwei Feldern. frozenset ist hashbar (set nicht) und darf deshalb in ein set."""
    return frozenset((a, b))


@dataclass(frozen=True)
class Moved:
    to: Coord
    goal: bool


@dataclass(frozen=True)
class Blocked:
    """Kein Exception-Wurf: gegen die Wand laufen ist ein normaler Spielzug, kein Fehler."""
    message: str = "Blocked."


@dataclass
class GridMap:
    size: int
    goal: Coord
    # EINE Wahrheit für Wände: Kanten, keine Booleans pro Feld (wall_north, wall_east ... wären pro Wand zwei
    # Einträge, die auseinanderlaufen können). default_factory, weil ein veränderlicher Default (= set()) von
    # allen Instanzen geteilt würde.
    walls: set[Edge] = field(default_factory=set)
    pos: Coord = (0, 0)
    steps: int = 0

    def neighbor(self, start: Coord, direction: Dir) -> Coord | None:
        dx, dy = DELTA[direction]
        nx, ny = start[0] + dx, start[1] + dy
        if not (0 <= nx < self.size and 0 <= ny < self.size):
            return None
        return (nx, ny)

    def can_move(self, start: Coord, direction: Dir) -> bool:
        to = self.neighbor(start, direction)
        return to is not None and edge(start, to) not in self.walls

    def move(self, direction: Dir) -> Moved | Blocked:
        to = self.neighbor(self.pos, direction)
        if to is None or edge(self.pos, to) in self.walls:
            return Blocked()  # Zustand bleibt unverändert
        self.pos = to
        self.steps += 1
        return Moved(to, to == self.goal)


if __name__ == "__main__":
    grid = GridMap(size=8, goal=(7, 7))
    for a, b in [((2, 0), (3, 0)), ((3, 1), (2, 1)), ((4, 3), (4, 4)), ((5, 3), (5, 4))]:
        grid.walls.add(edge(a, b))

    assert edge((3, 2), (4, 2)) == edge((4, 2), (3, 2))

    assert isinstance(grid.move("s"), Blocked)  # Kartenrand
    grid.move("e")
    grid.move("e")
    match grid.move("e"):  # Wand zwischen (2,0) und (3,0)
        case Moved(to=to):
            text = f"moved to {to}"
        case Blocked(message=message):
            text = message
    assert text == "Blocked." and grid.steps == 2  # blockierter Zug zählt nicht
    assert not grid.can_move((3, 0), "w")  # dieselbe Wand von der anderen Seite
    assert not grid.can_move((3, 1), "w")  # Reihenfolge beim Anlegen ist egal

    # Breitensuche über can_move: kürzester Weg zum Ziel trotz Wänden.
    dist: dict[Coord, int] = {(0, 0): 0}
    queue = deque([(0, 0)])
    while queue:
        cur = queue.popleft()
        for direction in DELTA:
            nxt = grid.neighbor(cur, direction)
            if nxt is None or nxt in dist or not grid.can_move(cur, direction):
                continue
            dist[nxt] = dist[cur] + 1
            queue.append(nxt)
    assert len(dist) == 64  # jedes Feld erreichbar
    assert dist[(7, 7)] == 14
    print("ok")

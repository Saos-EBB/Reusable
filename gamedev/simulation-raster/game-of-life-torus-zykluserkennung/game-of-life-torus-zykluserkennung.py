"""
Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung

Wozu:      Grundmuster für jeden Zellautomaten und jede Raster-Simulation: aus einem Feld das nächste berechnen,
           ohne dass sich Lesen und Schreiben stören, Ränder ohne Sonderfälle behandeln und erkennen, wann sich
           die Simulation nur noch wiederholt.
Ablauf:    1. Startfeld als Tupel von Tupeln aus bool anlegen (unveränderlich, taugt als dict-Schlüssel).
           2. Für jede Zelle die 8 Nachbarn zählen; über den Rand hinaus geht es auf der anderen Seite weiter (Torus).
           3. Regel anwenden und das Ergebnis als NEUES Feld bauen.
           4. Jedes Feld mit seiner Generationsnummer in einem dict merken.
           5. Taucht ein Feld wieder auf, wiederholt sich ab hier alles: abbrechen und die Generation nennen.
Herkunft:  eigenes Projekt (privat): GameOfLife/GameOfLife.java (Java; hier nach Python übertragen).
           Abweichung: dict vom Feld auf die Generation statt Vergleich mit der ganzen Historie.
Braucht:   nichts (Standardbibliothek). Geprüft mit Python 3.13.
Starten:   python3 game-of-life-torus-zykluserkennung.py          (Prüfungen und Ergebnis)
           python3 game-of-life-torus-zykluserkennung.py watch    (zufälliges Feld als Animation im Terminal)
Geprüft:   ja, am 2026-11-16 mit python3 game-of-life-torus-zykluserkennung.py (Demo mit Assertions, kurzer Lauf mit "watch")
"""

import random
import sys
import time
from collections.abc import Iterator
from typing import NamedTuple

# Tupel statt Listen: ein Feld kann nicht versehentlich an Ort und Stelle geändert werden und ist hashbar.
Grid = tuple[tuple[bool, ...], ...]

# Einstellwerte an einer Stelle oben.
ROWS, COLS = 20, 50
MAX_GENERATIONS = 1000
ALIVE_PROBABILITY = 0.2
FRAME_SECONDS = 0.12


class Result(NamedTuple):
    generations: int
    repeats_generation: int | None      # None = keine Wiederholung gefunden


def count_neighbors(grid: Grid, x: int, y: int) -> int:
    rows, cols = len(grid), len(grid[0])
    # Pythons % liefert bei negativem Wert schon ein positives Ergebnis (-1 % 5 == 4): kein "+ rows" nötig wie in
    # Java oder C++. Der Index -1 allein würde am oberen Rand zufällig auch stimmen, rows am unteren aber nicht.
    return sum(grid[(x + dx) % rows][(y + dy) % cols]
               for dx in (-1, 0, 1) for dy in (-1, 0, 1)
               if (dx, dy) != (0, 0))               # die Zelle selbst ist kein Nachbar


def rule(alive: bool, neighbors: int) -> bool:
    # Geburt bei genau 3 Nachbarn, Überleben bei 2 oder 3.
    return neighbors == 3 or (alive and neighbors == 2)


def next_generation(grid: Grid) -> Grid:
    # Baut ein neues Feld. Würde man eine Liste an Ort und Stelle ändern, zählten die Zellen weiter unten
    # schon mit den neuen Nachbarn oben.
    return tuple(tuple(rule(alive, count_neighbors(grid, x, y)) for y, alive in enumerate(row))
                 for x, row in enumerate(grid))


def simulate(start: Grid, max_generations: int) -> Iterator[Grid | Result]:
    """Liefert jede Generation und als LETZTES Element das Result. Der Aufrufer zeigt an, wartet oder bricht ab."""
    seen: dict[Grid, int] = {}
    current = start
    for generation in range(max_generations):
        seen[current] = generation
        yield current
        following = next_generation(current)
        # Der Automat ist deterministisch: gleiches Feld -> gleiche Zukunft. Ein Treffer heißt Endlosschleife.
        if following in seen:
            yield Result(generation + 1, seen[following])
            return
        current = following
    yield Result(max_generations, None)


def run(start: Grid, max_generations: int) -> Result:
    *_, result = simulate(start, max_generations)
    assert isinstance(result, Result)
    return result


def parse(*lines: str) -> Grid:
    return tuple(tuple(ch == "#" for ch in line) for line in lines)


def render(grid: Grid) -> str:
    return "\n".join("".join("#" if cell else "." for cell in row) for row in grid)


def random_grid(rows: int, cols: int, alive_probability: float) -> Grid:
    return tuple(tuple(random.random() < alive_probability for _ in range(cols)) for _ in range(rows))


def watch() -> None:
    try:
        for frame in simulate(random_grid(ROWS, COLS, ALIVE_PROBABILITY), MAX_GENERATIONS):
            if isinstance(frame, Result):
                print(f"Generation {frame.generations} gleicht Generation {frame.repeats_generation}"
                      if frame.repeats_generation is not None else f"Keine Wiederholung in {frame.generations} Generationen")
            else:
                print("\x1b[2J\x1b[H" + render(frame), flush=True)
                time.sleep(FRAME_SECONDS)
    except KeyboardInterrupt:
        pass                                        # Strg+C beendet die Animation ohne Traceback


def demo() -> None:
    # Blinker: wechselt zwischen waagrecht und senkrecht, Periode 2.
    blinker = parse(".....", ".....", ".###.", ".....", ".....")
    assert render(next_generation(blinker)) == ".....\n..#..\n..#..\n..#..\n....."
    assert run(blinker, 100) == Result(2, 0)

    # Block: Stillleben, schon die nächste Generation ist gleich.
    assert run(parse("....", ".##.", ".##.", "...."), 100) == Result(1, 0)

    # Umlauf: der Blinker liegt über dem Rand (Spalten 4, 0, 1) und verhält sich wie in der Mitte.
    wrapped = parse(".....", ".....", "##..#", ".....", ".....")
    assert count_neighbors(wrapped, 2, 0) == 2
    assert render(next_generation(wrapped)) == ".....\n#....\n#....\n#....\n....."
    # Unterer und rechter Rand: dort würde ein Index ohne Modulo einen IndexError werfen.
    assert count_neighbors(parse("#..", "...", "..#"), 2, 2) == 1

    # Gleiter auf einem 6x6-Torus: wandert je 4 Generationen ein Feld diagonal, nach 24 ist er wieder am Start.
    glider = parse(".#....", "..#...", "###...", "......", "......", "......")
    assert run(glider, 100) == Result(24, 0)
    assert run(glider, 3) == Result(3, None)        # Obergrenze greift

    print("demo ok: Blinker, Block, Umlauf und Gleiter geprüft")


if __name__ == "__main__":
    watch() if sys.argv[1:] == ["watch"] else demo()

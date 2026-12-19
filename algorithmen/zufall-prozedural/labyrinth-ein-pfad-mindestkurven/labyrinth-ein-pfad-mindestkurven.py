"""
Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken
Wozu:      Ein Level soll jedes Mal anders aussehen, aber man darf sich nicht verirren: genau ein Weg vom
           Start zum Ziel, lang und kurvig genug. Nischen von einem Feld Tiefe sehen aus wie Abzweige,
           Gegenstände liegen an Ecken mit Abstand zueinander.
Ablauf:    1. Raster: Gänge auf ungeraden Zeichen, Wände auf geraden.
           2. Zufällige Tiefensuche vom Start, Nachbarn per Fisher-Yates gemischt; am Ziel zählt der Weg nur
              mit Mindestlänge und Mindestzahl an Ecken, sonst Rückweg.
           3. Schrittdeckel je Versuch, dann neuer Versuch; nach allen Versuchen ein klarer Fehler.
           4. Pfad ausschneiden, Gegenstände je 3 bis 7 Ecken nach dem vorigen (gedeckelt).
           5. Nischen: Wandstück neben einer Pfadzelle öffnen, wenn dahinter eine ungenutzte Zelle liegt.
Herkunft:  eigenes Projekt (privat): src/games/eigenes Projekt (privat)/horror-maze.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (Python 3.11+)
Starten:   python3 labyrinth-ein-pfad-mindestkurven.py
Geprüft:   ja, am 2026-12-02 mit python3 labyrinth-ein-pfad-mindestkurven.py (Python 3.14); Ausgabe gleich
           der TypeScript-Fassung (gleicher Seed, gleiches Labyrinth)
"""
import sys
from collections import deque
from dataclasses import dataclass, replace
from typing import Callable

_MASK = 0xFFFFFFFF
STEPS = ((1, 0), (-1, 0), (0, 1), (0, -1))


def mulberry32(seed: int) -> Callable[[], float]:
    """Gleiche Zahlen wie die TypeScript-Fassung (siehe Eintrag seed-rng-mulberry32)."""
    state = seed & _MASK

    def rnd() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _MASK
        t = state
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t = (t ^ (t + (t ^ (t >> 7)) * (t | 61))) & _MASK
        return (t ^ (t >> 14)) / 4294967296

    return rnd


@dataclass(frozen=True)
class MazeOptions:
    cols: int
    rows: int
    start: tuple[int, int]
    end: tuple[int, int]
    min_length: int
    min_turns: int
    items: tuple[str, ...]
    turn_gap: tuple[int, int]
    niche_chance: float
    attempts: int
    step_cap: int


def shuffle(a: list, rnd) -> list:
    for i in range(len(a) - 1, 0, -1):
        j = int(rnd() * (i + 1))
        a[i], a[j] = a[j], a[i]
    return a


def corners(p: list[tuple[int, int]]) -> list[int]:
    out = []
    for i in range(1, len(p) - 1):
        a = (p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])
        b = (p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1])
        if a != b:
            out.append(i)
    return out


def find_path(o: MazeOptions, rnd) -> list[tuple[int, int]]:
    for _ in range(o.attempts):
        path = [o.start]
        used = {o.start}
        steps = 0

        def walk() -> bool:
            nonlocal steps
            steps += 1
            if steps > o.step_cap:
                return False
            x, z = path[-1]
            if (x, z) == o.end:
                return len(path) >= o.min_length and len(corners(path)) >= o.min_turns
            for dx, dz in shuffle(list(STEPS), rnd):
                n = (x + dx, z + dz)
                if not (0 <= n[0] < o.cols and 0 <= n[1] < o.rows) or n in used:
                    continue
                path.append(n)
                used.add(n)
                if walk():
                    return True
                path.pop()
                used.discard(n)
            return False

        if walk():
            return path
    raise ValueError(f"kein Weg mit Länge >= {o.min_length} und >= {o.min_turns} Ecken nach {o.attempts} Versuchen")


def carve_maze(o: MazeOptions, rnd) -> list[str]:
    W, H = 2 * o.cols + 1, 2 * o.rows + 1
    g = [["#"] * W for _ in range(H)]
    path = find_path(o, rnd)
    for i, (cx, cz) in enumerate(path):
        g[2 * cz + 1][2 * cx + 1] = "."
        if i:
            px, pz = path[i - 1]
            g[cz + pz + 1][cx + px + 1] = "."
    g[2 * o.start[1] + 1][2 * o.start[0] + 1] = "S"
    g[2 * o.end[1] + 1][2 * o.end[0] + 1] = "Z"

    turns = corners(path)
    if len(turns) < len(o.items):
        raise ValueError("zu wenige Ecken für alle Gegenstände")
    t = 0
    for n, item in enumerate(o.items):
        gap = o.turn_gap[0] + int(rnd() * (o.turn_gap[1] - o.turn_gap[0] + 1))
        t = min(t + gap, len(turns) - (len(o.items) - 1 - n))
        cx, cz = path[turns[t - 1]]
        g[2 * cz + 1][2 * cx + 1] = item

    for cx, cz in path:
        if rnd() > o.niche_chance:
            continue
        x, z = 2 * cx + 1, 2 * cz + 1
        open_ = [(dx, dz) for dx, dz in STEPS
                 if 0 < x + 2 * dx < W - 1 and 0 < z + 2 * dz < H - 1
                 and g[z + 2 * dz][x + 2 * dx] == "#" and g[z + dz][x + dx] == "#"]
        if open_:
            dx, dz = open_[int(rnd() * len(open_))]
            g[z + dz][x + dx] = "."
    return ["".join(r) for r in g]


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


if __name__ == "__main__":
    sys.setrecursionlimit(10_000)  # Tiefensuche: höchstens eine Ebene je Zelle
    OPTIONS = MazeOptions(cols=7, rows=6, start=(0, 2), end=(6, 3), min_length=24, min_turns=15,
                          items=("a", "b", "c"), turn_gap=(3, 7), niche_chance=0.25, attempts=200, step_cap=3000)
    m = carve_maze(OPTIONS, mulberry32(2024))
    print("\n".join(m))

    is_open = lambda x, z: 0 <= z < len(m) and 0 <= x < len(m[0]) and m[z][x] != "#"
    cells = [(x, z) for z in range(len(m)) for x in range(len(m[0])) if is_open(x, z)]
    edges = sum(is_open(x + 1, z) + is_open(x, z + 1) for x, z in cells)
    check(edges == len(cells) - 1, "keine Kreise")
    seen, queue = {(1, 5)}, deque([(1, 5)])
    while queue:
        x, z = queue.popleft()
        for dx, dz in STEPS:
            n = (x + dx, z + dz)
            if is_open(*n) and n not in seen:
                seen.add(n)
                queue.append(n)
    check(len(seen) == len(cells), "alles erreichbar")
    check(all(c in "".join(m) for c in "abc"), "alle Gegenstände liegen")
    check(carve_maze(OPTIONS, mulberry32(2024)) == m, "gleicher Seed, gleiches Labyrinth")
    try:
        carve_maze(replace(OPTIONS, cols=3, rows=3, start=(0, 0), end=(2, 2), attempts=5), mulberry32(1))
        failed = False
    except ValueError:
        failed = True
    check(failed, "unmögliche Vorgaben: Fehler statt leerer Karte")
    print(f"open={len(cells)}")
    print("ok")

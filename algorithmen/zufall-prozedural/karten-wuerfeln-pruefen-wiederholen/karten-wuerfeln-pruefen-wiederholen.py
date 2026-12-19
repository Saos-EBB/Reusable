"""
Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu" (Python-Fassung)

Wozu:      Zufällige Karten sollen immer spielbar sein: alles erreichbar, Start frei, Ziel weit genug
           weg. Statt einen Generator zu bauen, der das garantiert, würfelt man ein Layout, prüft es
           und würfelt bei Problemen neu. Die Regeln stehen an EINER Stelle (der Prüfung).
Ablauf:    1. Seed für den Versuch ableiten: mix_seed(name, seed, versuch).
           2. Layout aufs Raster würfeln (zufällige Rechteck-Räume bzw. zufällige Wand-Kanten).
           3. Prüfen: BFS ab dem Start. Erreichte Felder = alle Bodenfelder? Fernstes Feld weit genug weg?
           4. Bei Problem: nächster Versuch, höchstens `tries` Mal.
           5. Danach: Notlösung (leere Halle) statt Endlosschleife, und das Problem melden.
Herkunft:  AoeGrinder: src/mapgen/grid.ts, src/mapgen/genZone.ts; eigenes Projekt (privat): PainInTextForm/logik/map/gen.ts
           (TypeScript-Originale)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 karten-wuerfeln-pruefen-wiederholen.py
Geprüft:   ja, am 2026-11-15 mit python3 karten-wuerfeln-pruefen-wiederholen.py; Ausgabe stimmt
           zeichengleich mit der TypeScript-, Java- und C++-Fassung überein
"""
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from math import floor

Rng = Callable[[], float]  # 0 <= x < 1
M32 = 0xFFFFFFFF


def make_rng(seed: int) -> Rng:
    """mulberry32, bitgleich zur JS-Fassung. Python-Ganzzahlen laufen nicht über, deshalb nach jeder
    Rechnung auf 32 Bit maskieren. random.Random(seed) ginge auch, liefert aber andere Karten als
    die übrigen Sprachfassungen."""
    s = seed & M32

    def rng() -> float:
        nonlocal s
        s = (s + 0x6D2B79F5) & M32
        t = s
        t = ((t ^ (t >> 15)) * (t | 1)) & M32
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & M32)) & M32
        return (t ^ (t >> 14)) / 4294967296

    return rng


def rand_int(rng: Rng, a: int, b: int) -> int:
    return floor(a + rng() * (b - a + 1))  # a..b inklusive


def mix_seed(*parts: str | int) -> int:
    """Aus Name + Seed + Versuchsnummer einen neuen Seed mischen (FNV-1a): derselbe Start-Seed liefert
    dieselbe Karte, auch wenn sie erst im dritten Versuch gelingt."""
    h = 2166136261
    for ch in "|".join(str(p) for p in parts):
        h = ((h ^ ord(ch)) * 16777619) & M32
    return h


# ---------------------------------------------------------------- Variante A: Zellen-Raster
# Das Raster des Generators muss deckungsgleich mit dem Raster von Kollision und Wegsuche sein
# (gleiche Zellgröße, gleicher Ursprung), sonst steht eine Figur in der Wand.
SIZE = 20


@dataclass(frozen=True)
class Rules:
    tries: int = 20
    rooms: int = 8
    min_exit_steps: int = 16


@dataclass
class CaveLayout:
    floor: list[bool]  # Index = y * SIZE + x
    spawn: int
    exit: int          # von check_cave gesetzt: das vom Start am weitesten entfernte Feld


def bfs_steps(floor_cells: list[bool], start: int) -> list[int]:
    """Schritte vom Start zu jedem Bodenfeld, -1 = unerreichbar. Liefert Erreichbarkeit (Flood-Fill)
    und Abstände in einem Durchlauf."""
    dist = [-1] * (SIZE * SIZE)
    if not floor_cells[start]:
        return dist
    dist[start] = 0
    queue = deque([start])  # deque: popleft() ist O(1), list.pop(0) wäre O(n)
    while queue:
        k = queue.popleft()
        x, y = k % SIZE, k // SIZE
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if not (0 <= nx < SIZE and 0 <= ny < SIZE):
                continue  # ohne Randprüfung greift Python mit negativem Index ans andere Ende der Liste
            nk = ny * SIZE + nx
            if floor_cells[nk] and dist[nk] == -1:
                dist[nk] = dist[k] + 1
                queue.append(nk)
    return dist


def roll_cave(rng: Rng, rules: Rules) -> CaveLayout:
    """Räume als Rechtecke an zufällige Stellen; ob sie zusammenhängen, ist dem Würfeln egal.
    Die Reihenfolge der rng()-Aufrufe ist Teil des Formats: wer sie ändert, bekommt andere Karten."""
    floor_cells = [False] * (SIZE * SIZE)
    spawn = 0
    for r in range(rules.rooms):
        w = rand_int(rng, 3, 6)
        h = rand_int(rng, 3, 6)
        x0 = rand_int(rng, 1, SIZE - 1 - w)  # der Rand bleibt immer Wand
        y0 = rand_int(rng, 1, SIZE - 1 - h)
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                floor_cells[y * SIZE + x] = True
        if r == 0:
            spawn = (y0 + 1) * SIZE + (x0 + 1)  # mitten im ersten Raum: 3x3 um den Start ist frei
    return CaveLayout(floor_cells, spawn, spawn)


def check_cave(layout: CaveLayout, rules: Rules) -> str | None:
    """Gibt den Grund zurück oder None, wenn alles passt (Text statt bool: man sieht, woran es scheitert)."""
    dist = bfs_steps(layout.floor, layout.spawn)
    floor_count = sum(layout.floor)
    reached = sum(1 for d in dist if d >= 0)
    far = max(range(len(dist)), key=dist.__getitem__)  # erstes Maximum = kleinster Index: eindeutig
    if reached != floor_count:
        return f"Boden nicht verbunden ({reached}/{floor_count})"
    if dist[far] < rules.min_exit_steps:
        return f"Ausgang zu nah ({dist[far]} Schritte)"
    layout.exit = far
    return None


def generate_cave(seed: int, rules: Rules = Rules()) -> tuple[CaveLayout, int, str | None]:
    problem = None
    for n in range(rules.tries):
        layout = roll_cave(make_rng(mix_seed("cave", seed, n)), rules)
        problem = check_cave(layout, rules)
        if problem is None:
            return layout, n + 1, None
    # Obergrenze erreicht: lieber eine leere Halle als eine Endlosschleife. Das Problem geht mit zurück.
    hall = [0 < k % SIZE < SIZE - 1 and 0 < k // SIZE < SIZE - 1 for k in range(SIZE * SIZE)]
    return CaveLayout(hall, SIZE + 1, (SIZE - 2) * SIZE + SIZE - 2), rules.tries, problem


def draw_cave(layout: CaveLayout) -> str:
    def char(k: int) -> str:
        return "S" if k == layout.spawn else "E" if k == layout.exit else "." if layout.floor[k] else "#"
    return "\n".join("".join(char(y * SIZE + x) for x in range(SIZE)) for y in range(SIZE))


# ---------------------------------------------------------------- Variante B: Wände als Kanten
# Jedes Feld ist begehbar, Wände stehen ZWISCHEN zwei Feldern: eine Menge von Kanten. frozenset({a, b})
# ist richtungslos, also gibt es genau eine Wahrheit pro Wand.
N = 6
WALL_CHANCE = 0.3


def neighbors(k: int) -> list[int]:
    x, y = k % N, k // N
    out = []
    if x + 1 < N:
        out.append(k + 1)
    if x > 0:
        out.append(k - 1)
    if y + 1 < N:
        out.append(k + N)
    if y > 0:
        out.append(k - N)
    return out


def roll_walls(rng: Rng) -> set[frozenset[int]]:
    walls = set()
    for k in range(N * N):
        # Nur nach Osten und Süden schauen: so kommt jede Kante genau einmal dran.
        if k % N + 1 < N and rng() < WALL_CHANCE:
            walls.add(frozenset((k, k + 1)))
        if k + N < N * N and rng() < WALL_CHANCE:
            walls.add(frozenset((k, k + N)))
    return walls


def reachable_count(walls: set[frozenset[int]], start: int) -> int:
    seen = {start}
    queue = deque([start])
    while queue:
        cur = queue.popleft()
        for nxt in neighbors(cur):
            if nxt not in seen and frozenset((cur, nxt)) not in walls:
                seen.add(nxt)
                queue.append(nxt)
    return len(seen)


def generate_board(seed: int, tries: int = 100) -> tuple[set[frozenset[int]], int]:
    for n in range(tries):
        walls = roll_walls(make_rng(mix_seed("board", seed, n)))
        if reachable_count(walls, 0) == N * N:
            return walls, n + 1
    return set(), tries  # Notlösung: Feld ohne Wände


if __name__ == "__main__":
    layout, tries, problem = generate_cave(3)
    steps = bfs_steps(layout.floor, layout.spawn)[layout.exit]
    print(f"cave seed=3 tries={tries} spawn={layout.spawn} exit={layout.exit} steps={steps}")
    print(draw_cave(layout))
    assert problem is None and 1 <= tries <= Rules().tries
    assert check_cave(layout, Rules()) is None
    assert draw_cave(generate_cave(3)[0]) == draw_cave(layout)  # gleicher Seed, gleiche Karte
    assert draw_cave(generate_cave(4)[0]) != draw_cave(layout)  # anderer Seed, andere Karte

    hall, hall_tries, hall_problem = generate_cave(3, Rules(tries=3, min_exit_steps=999))
    assert hall_problem is not None and hall_tries == 3       # unerfüllbare Regel: Notlösung
    assert sum(hall.floor) == (SIZE - 2) * (SIZE - 2)

    walls, board_tries = generate_board(3)
    print(f"board seed=3 tries={board_tries} walls={len(walls)}")
    assert reachable_count(walls, 0) == N * N
    print("ok")

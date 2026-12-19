"""
Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)

Wozu:      Eine Oberfläche als Punktwolke zeichnen (oder Gras, Bäume, Partikel darauf setzen). Rein
           zufällige Punkte klumpen und lassen Löcher. Mit Mindestabstand ("Dart Throwing", ergibt
           eine Poisson-Disk-Verteilung) wirkt die Fläche gleichmäßig; mit festem Seed sitzen die
           Punkte bei jedem Lauf an derselben Stelle.
Ablauf:    1. Fläche jedes Dreiecks ausrechnen und aufsummieren (kumulierte Flächen).
           2. Pro Wurf: Dreieck proportional zur Fläche wählen (bisect in den kumulierten Flächen).
           3. Gleichverteilten Punkt im Dreieck bestimmen (baryzentrische Gewichte mit Wurzel-Trick).
           4. Im Gitter (Zellgröße = Abstand) die 27 Nachbarzellen absuchen: liegt schon ein Punkt
              näher als spacing auf derselben Seite der Fläche, wird der Wurf verworfen.
           5. Sonst behalten und ins Gitter eintragen. Ende bei Obergrenze der Punkte oder der Würfe.
Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (mulberry, scatter), Nutzung src/ct/skull.ts
           (dort TypeScript mit interpolierten Vertex-Normalen; hier genügt die Dreiecks-Normale)
Braucht:   nichts (geprüft mit Python 3.13). Für große Meshes wäre numpy/scipy (cKDTree) schneller.
Starten:   python3 punkte-gleichmaessig-streuen.py
Geprüft:   ja, am 2026-11-15 mit python3 punkte-gleichmaessig-streuen.py; Ausgabezeile stimmt mit
           der TypeScript-, Java- und C++-Fassung überein

Zum Zeichnen (nicht Teil dieser Datei): Das Mesh zusätzlich NUR in den Tiefenpuffer zeichnen
(Farbausgabe aus), dann verdeckt die Vorderwand die Punkte der Rückwand. Farbe je Region als
Uniform, dann ist ein Highlight nur ein Uniform-Update. Ausgeführt (three.js, mit polygonOffset, Schnitt
und mitwanderndem Okkluder) in gamedev/partikel-shader/punktwolke-schnitt-und-tiefen-okkluder.
"""

import math
from bisect import bisect_left
from collections import defaultdict
from collections.abc import Callable, Sequence
from itertools import combinations, product
from typing import NamedTuple


class Dot(NamedTuple):
    x: float
    y: float
    z: float
    nx: float  # Normale der Fläche an dieser Stelle (Länge 1)
    ny: float
    nz: float
    triangle: int


def make_rng(seed: int) -> Callable[[], float]:
    """mulberry32 (siehe Eintrag seed-rng-mulberry32). random.Random(seed) ginge auch, liefert aber
    andere Zahlen als die Fassungen in den anderen Sprachen. Python-Ganzzahlen laufen nicht über,
    deshalb nach jedem Schritt auf 32 Bit maskieren."""
    mask = 0xFFFFFFFF
    state = seed & mask

    def rand() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & mask
        t = state
        t = ((t ^ (t >> 15)) * (t | 1)) & mask
        t = (t ^ (t + (t ^ (t >> 7)) * (t | 61))) & mask
        return (t ^ (t >> 14)) / 4294967296

    return rand


def scatter(positions: Sequence[float], indices: Sequence[int], spacing: float, rand: Callable[[], float]) -> list[Dot]:
    """positions: x, y, z je Vertex; indices: drei Vertex-Nummern je Dreieck."""
    pos = positions
    tri_count = len(indices) // 3
    cumulative: list[float] = []  # Fläche aller Dreiecke bis einschließlich t
    normals: list[tuple[float, float, float]] = []
    area = 0.0
    for t in range(tri_count):
        a, b, c = (indices[t * 3 + k] * 3 for k in range(3))
        ux, uy, uz = pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]
        vx, vy, vz = pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]
        # Kreuzprodukt: seine Länge ist die doppelte Dreiecksfläche, seine Richtung die Normale.
        cx, cy, cz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        length = math.sqrt(cx * cx + cy * cy + cz * cz)
        area += length / 2
        cumulative.append(area)
        normals.append((cx / length, cy / length, cz / length) if length > 0 else (0.0, 0.0, 0.0))
    if not (area > 0) or not (spacing > 0):  # auch NaN landet hier
        return []

    # Obergrenzen, damit die Schleife sicher endet: Auf eine Fläche passen etwa area / spacing² Punkte;
    # gegen Ende trifft fast jeder Wurf einen belegten Platz, deshalb ist nach 4 Würfen je Platz Schluss.
    cap = math.ceil(1.2 * area / (spacing * spacing)) + 1
    max_throws = cap * 4

    # Gitter mit Zellen so breit wie der Abstand: Ein störender Nachbar kann dann nur in der eigenen
    # oder einer der 26 angrenzenden Zellen liegen. Ohne Gitter müsste jeder Wurf gegen ALLE Punkte
    # geprüft werden (quadratisch). Ein Tupel als Schlüssel ist in Python das Einfachste.
    grid: defaultdict[tuple[int, int, int], list[Dot]] = defaultdict(list)
    min_dist2 = spacing * spacing  # Quadrate vergleichen spart die Wurzel
    neighbours = list(product((-1, 0, 1), repeat=3))

    dots: list[Dot] = []
    for _ in range(max_throws):
        if len(dots) >= cap:
            break
        # Die Reihenfolge der drei rand()-Aufrufe ist fest: sie zu ändern, verschiebt alle Punkte.
        # Dreieck wählen: große Dreiecke öfter. bisect_left = erstes t mit cumulative[t] >= target.
        tri = min(bisect_left(cumulative, rand() * area), tri_count - 1)
        # Punkt im Dreieck. Die WURZEL ist nötig: ohne sie würden sich die Punkte an der Ecke a häufen.
        s = math.sqrt(rand())
        q = rand()
        wa, wb, wc = 1 - s, s * (1 - q), s * q  # drei Gewichte, Summe 1
        a, b, c = (indices[tri * 3 + k] * 3 for k in range(3))
        x = pos[a] * wa + pos[b] * wb + pos[c] * wc
        y = pos[a + 1] * wa + pos[b + 1] * wb + pos[c + 1] * wc
        z = pos[a + 2] * wa + pos[b + 2] * wb + pos[c + 2] * wc
        nx, ny, nz = normals[tri]

        # math.floor, nicht int(): int() schneidet zur Null hin ab, bei negativen Koordinaten wären
        # die Zellen um 0 sonst doppelt so breit.
        ix, iy, iz = math.floor(x / spacing), math.floor(y / spacing), math.floor(z / spacing)
        # Nur Punkte auf DERSELBEN Seite zählen (Normalen zeigen in dieselbe Halbkugel). Bei einer dünnen
        # Wand lägen Vorder- und Rückseite sonst näher als spacing und eine Seite bliebe fast leer.
        # .get statt grid[...]: der Zugriff per Index würde im defaultdict leere Zellen anlegen.
        blocked = any(
            (d.x - x) ** 2 + (d.y - y) ** 2 + (d.z - z) ** 2 < min_dist2 and d.nx * nx + d.ny * ny + d.nz * nz > 0
            for dx, dy, dz in neighbours
            for d in grid.get((ix + dx, iy + dy, iz + dz), ())
        )
        if blocked:
            continue
        dot = Dot(x, y, z, nx, ny, nz, tri)
        grid[(ix, iy, iz)].append(dot)
        dots.append(dot)
    return dots


if __name__ == "__main__":
    # Demo: eine dünne Wand, 2 x 2 groß, Vorderseite bei z = 0, Rückseite bei z = -0.05
    WALL_POSITIONS = [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 0, 0, -0.05, 2, 0, -0.05, 2, 2, -0.05, 0, 2, -0.05]
    # Umlaufsinn bestimmt die Normale: vorne gegen den Uhrzeigersinn (+z), hinten andersherum (-z).
    WALL_INDICES = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6]
    SPACING = 0.2

    dots = scatter(WALL_POSITIONS, WALL_INDICES, SPACING, make_rng(42))
    front = sum(1 for d in dots if d.nz > 0)
    # Ganzzahlige Prüfsumme (auf Tausendstel), damit sich die Sprachfassungen vergleichen lassen.
    checksum = sum(math.floor(d.x * 1000) + math.floor(d.y * 1000) for d in dots)
    print(f"dots={len(dots)} front={front} back={len(dots) - front} checksum={checksum}")

    same_side = [math.dist(a[:3], b[:3]) for a, b in combinations(dots, 2) if a.nz * b.nz > 0]
    other_side = [math.dist(a[:3], b[:3]) for a, b in combinations(dots, 2) if a.nz * b.nz <= 0]
    assert min(same_side) >= SPACING, "Mindestabstand auf derselben Seite eingehalten"
    assert min(other_side) < SPACING, "Vorder- und Rückseite behindern sich nicht"
    # 4 Flächeneinheiten je Seite: bei Abstand 0.2 passen grob 60 bis 100 Punkte auf jede.
    assert front > 50 and len(dots) - front > 50 and len(dots) <= 241, "plausible Anzahl"
    assert all(0 <= d.x <= 2 and 0 <= d.y <= 2 for d in dots), "alle Punkte liegen auf der Fläche"

    assert scatter(WALL_POSITIONS, WALL_INDICES, SPACING, make_rng(42)) == dots, "gleicher Seed, gleiche Punkte"
    assert scatter(WALL_POSITIONS, WALL_INDICES, SPACING, make_rng(43))[0].x != dots[0].x, "anderer Seed, andere Punkte"
    assert scatter([0, 0, 0, 1, 0, 0, 2, 0, 0], [0, 1, 2], SPACING, make_rng(1)) == [], "entartetes Dreieck: nichts"
    print("ok")

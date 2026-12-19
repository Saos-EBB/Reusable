"""
Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos²
Wozu:      Ein Modell ist in Regionen eingeteilt (Bausatz-Teile, Länder, Zonen). Die Grenzen sollen als
           weiche Rille sichtbar werden, die genau der Grenze folgt. Dazu braucht jeder Eckpunkt seinen
           Abstand zur nächsten Grenze, gemessen über die Fläche.
Ablauf:    1. Nachbarliste je Eckpunkt aus den Dreiecken.
           2. Saat: Eckpunkte mit einem Nachbarn anderer Region (Abstand 0).
           3. Multi-source BFS, nur in der eigenen Region, nur bis `width` Kanten.
           4. Entlang der negativen Normale eindrücken: Tiefe * cos²(d / (width + 1) * π/2).
Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript mit three.js, hier nach Python übertragen)
Braucht:   nichts (Python 3.11+)
Starten:   python3 rillen-an-regionsgrenzen-mesh-bfs.py
Geprüft:   ja, am 2026-12-02 mit python3 rillen-an-regionsgrenzen-mesh-bfs.py (Python 3.14); Ausgabe gleich
           der TypeScript-Fassung
"""
import math
from collections import deque


def vertex_normals(positions: list[float], indices: list[int]) -> list[float]:
    n = [0.0] * len(positions)
    for t in range(0, len(indices), 3):
        a, b, c = indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3
        ux, uy, uz = (positions[b + k] - positions[a + k] for k in range(3))
        vx, vy, vz = (positions[c + k] - positions[a + k] for k in range(3))
        cross = (uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        for i in (a, b, c):
            for k in range(3):
                n[i + k] += cross[k]
    for i in range(0, len(n), 3):
        length = math.hypot(n[i], n[i + 1], n[i + 2]) or 1
        for k in range(3):
            n[i + k] /= length
    return n


def border_distance(indices: list[int], region: list[int], count: int, width: int) -> list[float]:
    adj: list[list[int]] = [[] for _ in range(count)]
    for t in range(0, len(indices), 3):
        a, b, c = indices[t:t + 3]
        adj[a] += (b, c)
        adj[b] += (a, c)
        adj[c] += (a, b)
    dist = [math.inf] * count
    queue: deque[int] = deque()
    for a in range(count):
        if any(region[b] != region[a] for b in adj[a]):
            dist[a] = 0
            queue.append(a)
    while queue:
        a = queue.popleft()
        if dist[a] >= width:
            continue
        for b in adj[a]:
            if region[b] == region[a] and dist[b] > dist[a] + 1:
                dist[b] = dist[a] + 1
                queue.append(b)
    return dist


def carve_seams(positions: list[float], indices: list[int], region: list[int], depth: float, width: int) -> list[float]:
    dist = border_distance(indices, region, len(positions) // 3, width)
    nrm = vertex_normals(positions, indices)  # vor dem Eindrücken
    for i, d in enumerate(dist):
        if not d <= width:
            continue
        s = depth * math.cos(d / (width + 1) * math.pi / 2) ** 2
        for k in range(3):
            positions[i * 3 + k] -= nrm[i * 3 + k] * s
    return dist


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


if __name__ == "__main__":
    N = 24
    positions: list[float] = []
    region: list[int] = []
    indices: list[int] = []
    for y in range(N):
        for x in range(N):
            positions += (x, y, 0.0)
            region.append(0 if x + y / 2 < 9 else 1 if x + y / 2 < 20 else 2)
    for y in range(N - 1):
        for x in range(N - 1):
            i = y * N + x
            indices += (i, i + 1, i + N + 1, i, i + N + 1, i + N)
    WIDTH, DEPTH = 3, 1
    dist = carve_seams(positions, indices, region, DEPTH, WIDTH)

    shades = "@%#*+=-:. "
    for y in range(0, N, 2):
        print("".join(shades[min(9, math.floor((positions[(y * N + x) * 3 + 2] + DEPTH) * 9.99))] for x in range(N)))

    seeds = touched = 0
    for i in range(N * N):
        z = positions[i * 3 + 2]
        if dist[i] == 0:
            seeds += 1
            check(abs(z + DEPTH) < 1e-12, "an der Grenze volle Tiefe")
        if dist[i] > WIDTH:
            check(z == 0, "außerhalb der Breite unverändert")
        if z != 0:
            touched += 1
    profile = [math.cos(d / (WIDTH + 1) * math.pi / 2) ** 2 for d in range(4)]
    per_distance = [0, 0, 0, 0]
    for i, d in enumerate(dist):
        if d <= WIDTH:
            per_distance[int(d)] += 1
            check(abs(-positions[i * 3 + 2] - profile[int(d)]) < 1e-12, "cos²-Profil")
    check(all(per_distance) and profile[0] > profile[1] and profile[2] > profile[3], "alle Abstände kommen vor, weich auslaufend")
    check(len({region[i] for i in range(N * N) if dist[i] == 0}) == 3, "Saaten in allen Regionen")
    print(f"seeds={seeds} touched={touched} perDistance={','.join(map(str, per_distance))}")
    print("ok")

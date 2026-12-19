"""
Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe und Nähte per Jump Flooding
Wozu:      Ein Umriss (Buchstabe, Logo, Fläche) soll aussehen wie eine aufgeblasene Folie: in der Mitte
           gewölbt, am Rand verschweißt, mit Falten, die von der Naht nach innen laufen. Daraus wird
           eine Höhen- und eine Faltentextur für einen Shader (oder ein Relief für den 3D-Druck).
Ablauf:    1. Exaktes euklidisches Distanzfeld (Felzenszwalb/Huttenlocher, zwei 1D-Durchläufe über
              untere Parabel-Hüllen, O(n)); damit die Maske um `grow` Pixel verbreitern (Schweißnaht).
           2. Höhe: Poisson-Gleichung Δh = -1 in der Maske, h = 0 außerhalb, Gauß-Seidel mit
              Überrelaxation (SOR, omega 1.88).
           3. Nächster Randpunkt je Pixel per Jump Flooding (Schritte N/2, N/4 … 1, je 8 Nachbarn).
           4. Falten: Rauschen am Randpunkt lesen, so bleibt der Wert entlang Rand → innen konstant.
Herkunft:  eigenes Projekt (privat): src/intro/balloon-field.worker.ts (TypeScript im Web Worker, hier nach Python übertragen)
Braucht:   nichts (Python 3.11+). Für echte Bildgrößen numpy/scipy nehmen; hier reine Schleifen zum Nachlesen.
Starten:   python3 folie-aus-maske-distanzfeld-poisson-jfa.py
Geprüft:   ja, am 2026-12-02 mit python3 folie-aus-maske-distanzfeld-poisson-jfa.py (Python 3.14);
           Ausgabe gleich der TypeScript-Fassung

Höhe und Falten liegen wie im Original in float32 (array 'f'): gerechnet wird in double, gespeichert gerundet.
Nur deshalb sind die Ausgaben der beiden Fassungen Zeichen für Zeichen gleich.
"""
import math
from array import array

INF = 1e20


# --- 1. Distanzfeld (Felzenszwalb) -------------------------------------------------------------------
def edt1d(f: list[float], n: int) -> list[float]:
    """d[q] = min_q' ((q - q')² + f[q']). v: Parabeln der unteren Hülle, z: Grenzen dazwischen."""
    v = [0] * n
    z = [0.0] * (n + 1)
    k = 0
    z[0], z[1] = -INF, INF
    for q in range(1, n):
        while True:
            r = v[k]
            s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r)
            if s > z[k] or k == 0:
                break
            k -= 1
        if s <= z[k]:  # k == 0 und trotzdem verdeckt: neue Parabel ersetzt die erste
            v[0], z[0], z[1] = q, -INF, INF
            continue
        k += 1
        v[k], z[k], z[k + 1] = q, s, INF
    d = [0.0] * n
    k = 0
    for q in range(n):
        while z[k + 1] < q:
            k += 1
        r = v[k]
        d[q] = (q - r) * (q - r) + f[r]
    return d


def distance_squared(seed: list[int], w: int, h: int) -> list[float]:
    """Quadrierter Abstand jedes Pixels zum nächsten Saat-Pixel. Erst Spalten, dann Zeilen."""
    grid = [0.0 if s else INF for s in seed]
    for x in range(w):
        col = edt1d([grid[y * w + x] for y in range(h)], h)
        for y in range(h):
            grid[y * w + x] = col[y]
    for y in range(h):
        grid[y * w:(y + 1) * w] = edt1d(grid[y * w:(y + 1) * w], w)
    return grid


def dilate(mask: list[int], w: int, h: int, grow: float) -> list[int]:
    return [1 if d <= grow * grow else 0 for d in distance_squared(mask, w, h)]


# --- 2. Poisson-Höhe per SOR -------------------------------------------------------------------------
def poisson_height(mask: list[int], w: int, h: int, sweeps: int, omega: float = 1.88) -> array:
    hh = array("f", [0.0]) * (w * h)
    for _ in range(sweeps):
        for y in range(1, h - 1):  # Bildrand bleibt 0
            for x in range(1, w - 1):
                i = y * w + x
                if not mask[i]:
                    continue
                gs = (hh[i - 1] + hh[i + 1] + hh[i - w] + hh[i + w] + 1) / 4
                hh[i] = hh[i] + omega * (gs - hh[i])
    top = max(hh)
    if top > 0:
        for i in range(w * h):
            hh[i] = hh[i] / top
    return hh


# --- 3. Nächster Randpunkt per Jump Flooding ---------------------------------------------------------
def is_rim(mask: list[int], w: int, h: int, x: int, y: int) -> bool:
    i = y * w + x
    if not mask[i]:
        return False
    if x == 0 or y == 0 or x == w - 1 or y == h - 1:
        return True
    return not (mask[i - 1] and mask[i + 1] and mask[i - w] and mask[i + w])


DIRS = ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1), (1, -1), (-1, 1))


def nearest_rim(mask: list[int], w: int, h: int) -> tuple[list[int], list[int]]:
    rx, ry = [-1] * (w * h), [-1] * (w * h)
    for y in range(h):
        for x in range(w):
            if is_rim(mask, w, h, x, y):
                rx[y * w + x], ry[y * w + x] = x, y
    step = 1
    while step * 2 < max(w, h):
        step *= 2
    while step >= 1:
        for y in range(h):
            for x in range(w):
                i = y * w + x
                if not mask[i]:
                    continue
                bx, by = rx[i], ry[i]
                best = math.inf if bx < 0 else (bx - x) ** 2 + (by - y) ** 2
                for dx, dy in DIRS:
                    a, b = x + dx * step, y + dy * step
                    if a < 0 or b < 0 or a >= w or b >= h:
                        continue
                    o = b * w + a
                    if rx[o] < 0:
                        continue
                    dist = (rx[o] - x) ** 2 + (ry[o] - y) ** 2
                    if dist < best:
                        best, bx, by = dist, rx[o], ry[o]
                rx[i], ry[i] = bx, by
        step >>= 1
    return rx, ry


# --- 4. Falten ---------------------------------------------------------------------------------------
def _hash(i: int, salt: int) -> float:
    v = math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453
    return v - math.floor(v)


def value_noise(x: float, y: float) -> float:
    i, j = math.floor(x), math.floor(y)
    f, g = x - i, y - j
    u, v = f * f * (3 - 2 * f), g * g * (3 - 2 * g)
    hh = lambda a, b: _hash(a * 57 + b * 131, 9)
    return (hh(i, j) * (1 - u) + hh(i + 1, j) * u) * (1 - v) + (hh(i, j + 1) * (1 - u) + hh(i + 1, j + 1) * u) * v


def creases(mask: list[int], w: int, h: int, rx: list[int], ry: list[int], scale: float = 1) -> array:
    out = array("f", [0.0]) * (w * h)
    for i in range(w * h):
        x, y = rx[i], ry[i]
        if not mask[i] or x < 0:
            continue
        a = value_noise(x * 0.13 / scale, y * 0.13 / scale)
        b = value_noise(x * 0.045 / scale + 3, y * 0.045 / scale)
        out[i] = (1 - abs(2 * a - 1)) * (0.35 + 0.65 * b)
    return out


def foil_from_mask(glyph: list[int], w: int, h: int, grow: float, sweeps: int):
    mask = dilate(glyph, w, h, grow)
    height = poisson_height(mask, w, h, sweeps)
    rx, ry = nearest_rim(mask, w, h)
    return mask, height, rx, ry, creases(mask, w, h, rx, ry)


# --- Demo und Prüfungen ------------------------------------------------------------------------------
def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


if __name__ == "__main__":
    W, H = 48, 32
    glyph = [0] * (W * H)
    for y in range(6, 26):
        for x in range(8, 16):
            glyph[y * W + x] = 1
    for y in range(18, 26):
        for x in range(8, 38):
            glyph[y * W + x] = 1

    mask, height, rx, ry, crease = foil_from_mask(glyph, W, H, 2, 300)
    shades = " .:-=+*#%@"
    for y in range(0, H, 2):
        row = "".join(shades[min(9, math.floor(height[y * W + x] * 9.99))] if mask[y * W + x] else " " for x in range(W))
        print(row.rstrip())

    seed = 7

    def rnd() -> float:
        global seed
        seed = (seed * 16807) % 2147483647  # Park-Miller
        return seed / 2147483647

    RW, RH = 23, 17
    pts = [1 if rnd() < 0.04 else 0 for _ in range(RW * RH)]
    pts[5] = 1
    edt = distance_squared(pts, RW, RH)
    seeds = [(i % RW, i // RW) for i in range(RW * RH) if pts[i]]
    check(all(edt[y * RW + x] == min((a - x) ** 2 + (b - y) ** 2 for a, b in seeds) for y in range(RH) for x in range(RW)),
          "Distanzfeld exakt wie Brute Force")

    rims = [(a, b) for b in range(H) for a in range(W) if is_rim(mask, W, H, a, b)]
    exact = inside = 0
    worst = 0.0
    for y in range(H):
        for x in range(W):
            i = y * W + x
            if not mask[i]:
                continue
            inside += 1
            best = min((a - x) ** 2 + (b - y) ** 2 for a, b in rims)
            got = (rx[i] - x) ** 2 + (ry[i] - y) ** 2
            exact += got == best
            worst = max(worst, math.sqrt(got) - math.sqrt(best))
    check(exact / inside > 0.98 and worst < 1.5, "Jump Flooding fast exakt")

    peak = max(range(W * H), key=lambda i: (height[i], -i))  # erstes Maximum, wie in der TS-Fassung
    check(height[0] == 0 and height[peak] == 1, "Höhe normiert, außen 0")
    check(peak % W < 20 and peak // W > 14, "höchste Stelle in der Ecke des L")
    crease_sum = sum(crease)
    check(crease_sum > 0, "Falten vorhanden")
    print(f"inside={inside} jfaExact={exact} peak={peak % W},{peak // W} creaseSum={crease_sum:.2f}")
    print("ok")

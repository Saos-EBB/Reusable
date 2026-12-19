"""
Gleich breite, gewundene Linien aus einem Rauschfeld: Wert durch Gradientenbetrag teilen
Wozu:      Lange, gewundene Linien ohne Kurven zu zeichnen (Furchen, Risse, Adern, Flussläufe): die Nulllinien
           eines Rauschfelds. "Wert nahe 0" allein macht sie in flachen Gegenden dick und fleckig, in steilen
           haarfein. Wert / Steigung ist der ungefähre Abstand zur Linie, damit wird sie überall gleich breit.
Ablauf:    1. Feld v(x, y) auswerten (Perlin-Rauschen mit Seed, leicht in sich verzerrt).
           2. Steigung |∇v| per Vorwärtsdifferenzen mit kleinem Schritt h.
           3. Abstand ≈ v / max(|∇v|, min_slope) (Untergrenze gegen Kleckse in flachen Mulden).
           4. Linienstärke = exp(-(Abstand / Breite)²).
Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, 3D-Rauschen; hier 2D und nach Python übertragen)
Braucht:   nichts (Python 3.11+)
Starten:   python3 gleich-breite-linien-aus-rauschfeld.py
Geprüft:   ja, am 2026-12-02 mit python3 gleich-breite-linien-aus-rauschfeld.py (Python 3.14); Ausgabe gleich
           der TypeScript-Fassung
"""
import math
from typing import Callable

Field = Callable[[float, float], float]
_MASK = 0xFFFFFFFF


def mulberry32(seed: int) -> Callable[[], float]:
    state = seed & _MASK

    def rnd() -> float:
        nonlocal state
        state = (state + 0x6D2B79F5) & _MASK
        t = state
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t = (t ^ (t + (t ^ (t >> 7)) * (t | 61))) & _MASK
        return (t ^ (t >> 14)) / 4294967296

    return rnd


def perlin2(seed: int) -> Field:
    rnd = mulberry32(seed)
    p = list(range(256))
    for i in range(255, 0, -1):
        j = int(rnd() * (i + 1))
        p[i], p[j] = p[j], p[i]
    perm = p + p

    def grad(h: int, x: float, y: float) -> float:
        return (x + y, -x + y, x - y, -x - y, x, -x, y, -y)[h & 7]

    fade = lambda t: t * t * t * (t * (t * 6 - 15) + 10)

    def noise(x: float, y: float) -> float:
        X, Y = math.floor(x) & 255, math.floor(y) & 255
        xf, yf = x - math.floor(x), y - math.floor(y)
        u, v = fade(xf), fade(yf)
        aa, ab = perm[perm[X] + Y], perm[perm[X] + Y + 1]
        ba, bb = perm[perm[X + 1] + Y], perm[perm[X + 1] + Y + 1]
        x1 = grad(aa, xf, yf) + u * (grad(ba, xf - 1, yf) - grad(aa, xf, yf))
        x2 = grad(ab, xf, yf - 1) + u * (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1))
        return x1 + v * (x2 - x1)

    return noise


def warped(noise: Field, amount: float = 0.9, scale: float = 0.45) -> Field:
    return lambda x, y: noise(x + amount * noise(x * scale + 3, y * scale), y + amount * noise(x * scale, y * scale + 9))


def naive_line(f: Field, x: float, y: float, width: float) -> float:
    return math.exp(-((f(x, y) / width) ** 2))


def even_line(f: Field, x: float, y: float, width: float, min_slope: float = 0.25, h: float = 0.01) -> float:
    v = f(x, y)
    slope = math.hypot(f(x + h, y) - v, f(x, y + h) - v) / h
    return math.exp(-((v / max(slope, min_slope) / width) ** 2))


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


if __name__ == "__main__":
    ramp: Field = lambda x, y: (x - 0.5) * (0.5 + 2 * y)

    def line_width(line, y: float) -> float:
        return sum(1 for i in range(10000) if line(i / 10000, y) > 0.5) / 10000

    W0 = 0.05
    naive_ratio = line_width(lambda x, y: naive_line(ramp, x, y, W0), 0) / line_width(lambda x, y: naive_line(ramp, x, y, W0), 1)
    even_ratio = line_width(lambda x, y: even_line(ramp, x, y, W0), 0) / line_width(lambda x, y: even_line(ramp, x, y, W0), 1)
    check(naive_ratio > 4, "naiv: flach = fünfmal so breit")
    check(abs(even_ratio - 1) < 0.02, "geteilt: gleich breit")
    print(f"Breite oben/unten: naiv {naive_ratio:.2f}, geteilt {even_ratio:.2f}")

    field = warped(perlin2(7))
    shades = " .:-=+*#%@"
    sx, sy = 0.11, 0.22
    for r in range(18):
        left = "".join(shades[min(9, math.floor(naive_line(field, c * sx, r * sy, 0.08) * 9.99))] for c in range(38))
        right = "".join(shades[min(9, math.floor(even_line(field, c * sx, r * sy, 0.08) * 9.99))] for c in range(38))
        print(f"{left} | {right}")
    print("ok")

"""
Ein Modell in einen Hohlraum einpassen: radiale Richtungskarte (Radius je Richtung), bilinear mit Azimut-Wrap
Wozu:      Ein Modell (Inhalt) soll in eine Hülle anderer Form passen: überall nah an der Wand, nie hindurch.
           Beide Formen werden als "wie weit reicht sie in jede Richtung" um einen Mittelpunkt beschrieben,
           dann wird je Richtung skaliert.
Ablauf:    1. Karte: Raster über Polarwinkel θ (NT Zeilen) und Azimut φ (NP Spalten, läuft im Kreis).
           2. Aus Punkten bauen: weitester Punkt je Zelle (Inhalt) bzw. nächster (Hülle), Löcher aus Nachbarn
              füllen, glätten (Hülle nur absenkend).
           3. Nachschlagen bilinear: θ am Pol geklemmt, φ über die Naht.
           4. Einpassen: voll = Wand * Rand / Inhalt; Faktor = min(voll, Median * (voll / Median)^warp).
Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, hier nach Python übertragen; Hüllen-Karte konservativ)
Braucht:   nichts (Python 3.11+)
Starten:   python3 radiale-richtungskarte-einpassen.py
Geprüft:   ja, am 2026-12-02 mit python3 radiale-richtungskarte-einpassen.py (Python 3.14); Ausgabe gleich der
           TypeScript-Fassung
"""
import math
from dataclasses import dataclass

Vec3 = tuple[float, float, float]


@dataclass
class RadialMap:
    nt: int
    np: int
    r: list[float]


def _cell_of(m: RadialMap, d: Vec3) -> tuple[float, float]:
    t = math.acos(min(max(d[1], -1), 1)) / math.pi * m.nt - 0.5
    p = (math.atan2(d[0], d[2]) / (math.pi * 2)) % 1 * m.np  # Pythons % ist schon nie negativ
    return t, p


def radius_at(m: RadialMap, d: Vec3) -> float:
    t, p = _cell_of(m, d)
    t0 = min(max(math.floor(t), 0), m.nt - 1)
    t1 = min(t0 + 1, m.nt - 1)
    ft = min(max(t - t0, 0), 1)
    p0 = math.floor(p) % m.np
    p1 = (p0 + 1) % m.np
    fp = p - math.floor(p)
    at = lambda a, b: m.r[a * m.np + b]
    return (at(t0, p0) * (1 - fp) + at(t0, p1) * fp) * (1 - ft) + (at(t1, p0) * (1 - fp) + at(t1, p1) * fp) * ft


def build_radial_map(points: list[Vec3], c: Vec3, nt: int, np: int, kind: str, smooth: int = 3) -> RadialMap:
    inner = kind == "inner"
    m = RadialMap(nt, np, [math.nan] * (nt * np))
    for q in points:
        v = (q[0] - c[0], q[1] - c[1], q[2] - c[2])
        length = math.hypot(*v)
        if length == 0:
            continue
        t, p = _cell_of(m, (v[0] / length, v[1] / length, v[2] / length))
        # JS Math.round rundet halb nach oben, Pythons round() halb auf gerade
        k = min(max(math.floor(t + 0.5), 0), nt - 1) * np + (math.floor(p + 0.5) % np)
        if (not m.r[k] <= length) if inner else (not m.r[k] >= length):
            m.r[k] = length
    at = lambda t, p: m.r[min(max(t, 0), nt - 1) * np + (p + np) % np]
    for _ in range(nt + np):
        holes = 0
        nxt = m.r[:]
        for t in range(nt):
            for p in range(np):
                if not math.isnan(m.r[t * np + p]):
                    continue
                holes += 1
                n = [x for x in (at(t - 1, p), at(t + 1, p), at(t, p - 1), at(t, p + 1)) if not math.isnan(x)]
                if n:
                    nxt[t * np + p] = sum(n) / len(n)
        m.r = nxt
        if not holes:
            break
    if any(math.isnan(x) for x in m.r):
        raise ValueError("keine Punkte: Karte bleibt leer")
    for _ in range(smooth):
        nxt = m.r[:]
        for t in range(nt):
            for p in range(np):
                avg = (at(t, p) * 4 + at(t - 1, p) + at(t + 1, p) + at(t, p - 1) + at(t, p + 1)) / 8
                nxt[t * np + p] = min(at(t, p), avg) if inner else avg
        m.r = nxt
    return m


def make_fit(content: RadialMap, content_center: Vec3, shell: RadialMap, shell_center: Vec3, margin=0.96, warp=0.5):
    ratios = sorted(shell.r[i] * margin / k for i, k in enumerate(content.r))
    median = ratios[len(ratios) >> 1]

    def fit(q: Vec3):
        v = (q[0] - content_center[0], q[1] - content_center[1], q[2] - content_center[2])
        length = math.hypot(*v) or 1e-6
        d = (v[0] / length, v[1] / length, v[2] / length)
        full = radius_at(shell, d) * margin / radius_at(content, d)
        s = min(full, median * (full / median) ** warp)
        return tuple(shell_center[i] + d[i] * length * s for i in range(3)), s

    return fit


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


def directions(n: int) -> list[Vec3]:
    golden = math.pi * (3 - math.sqrt(5))
    out = []
    for i in range(n):
        y = 1 - 2 * (i + 0.5) / n
        r = math.sqrt(1 - y * y)
        a = i * golden
        out.append((math.cos(a) * r, y, math.sin(a) * r))
    return out


if __name__ == "__main__":
    dirs = directions(4000)
    shell_r = lambda d: 1 / math.hypot(d[0] / 1.3, d[1] / 1.0, d[2] / 1.6) * (1 - 0.15 * max(0, d[1]) ** 4)
    content_r = lambda d: 0.5 * (1 + 0.3 * math.exp(-((d[0] - 0.8) ** 2 + d[1] ** 2) * 4) + 0.2 * math.exp(-((d[2] + 0.9) ** 2) * 6))
    SC, CC = (0.2, -0.1, 0.3), (0.0, 0.0, 0.0)
    shell_points = [tuple(SC[i] + d[i] * shell_r(d) for i in range(3)) for d in dirs]
    content_points = [tuple(d[i] * content_r(d) for i in range(3)) for d in dirs]
    shell = build_radial_map(shell_points, SC, 16, 32, "inner")
    content = build_radial_map(content_points, CC, 16, 32, "outer")

    eps = 1e-7
    left = radius_at(shell, (-math.sin(eps), 0, math.cos(eps)))
    right = radius_at(shell, (math.sin(eps), 0, math.cos(eps)))
    check(abs(left - right) < 1e-5, "keine Naht bei φ = 0")

    def fills(fit):
        out = []
        for q in content_points:
            p, _ = fit(q)
            v = (p[0] - SC[0], p[1] - SC[1], p[2] - SC[2])
            length = math.hypot(*v)
            out.append(length / shell_r((v[0] / length, v[1] / length, v[2] / length)))
        return out

    f = fills(make_fit(content, CC, shell, SC))
    before = sum(content_r(d) / shell_r(d) for d in dirs) / len(dirs)
    print(f"Füllung vorher {before:.3f}, nachher Mittel {sum(f) / len(f):.3f}, größte {max(f):.3f}")
    check(max(f) <= 1.0, "kein Punkt durch die Wand")
    check(sum(f) / len(f) > 0.8, "im Mittel nah an der Wand")
    worst_outer = max(fills(make_fit(content, CC, build_radial_map(shell_points, SC, 16, 32, "outer"), SC)))
    print(f"Hülle als 'outer' wie in der Quelle: größte {worst_outer:.3f}")
    check(worst_outer > 1, "Gegenprobe: ohne inner geht es durch die Wand")
    try:
        build_radial_map([], CC, 4, 8, "outer")
        failed = False
    except ValueError:
        failed = True
    check(failed, "leere Punktwolke: Fehler statt NaN-Karte")
    print("ok")

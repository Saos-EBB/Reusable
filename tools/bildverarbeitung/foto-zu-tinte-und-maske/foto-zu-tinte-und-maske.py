"""Foto → Tuschezeichnung mit XDoG-Linien und Schraffur (Alternative zum Raster der .sh daneben)

Wozu:      Näher an einem handgezeichneten Manga-Panel als Rasterpunkte: weiche Linien mit wechselnder Stärke
           (wie ein Pinsel) und Schraffur nach Helligkeit, eine Richtung für Mitteltöne, Kreuzschraffur für Schatten,
           volles Schwarz darunter. Der Hintergrund wird mit der Maske aus der .mjs daneben weggeschnitten.
Ablauf:    1. Graustufen, Töne auf das 2./98. Perzentil gespreizt (billige Auto-Levels).
           2. Linien: XDoG (Difference of Gaussians mit weicher Schwelle per tanh). Radien wachsen mit der Bildgröße.
           3. Schraffur: diagonale Striche, leicht gewellt (langsame Sinuswellen + Rauschen), dicker, wo es dunkler
              ist; drei Richtungen mit steigender Schwelle, unter 8 % Helligkeit volle Tinte.
           4. Mit Maske: Inseln unter 1/300 des Bildes verwerfen (Flood-Fill per BFS), außen Papier, um die Person
              eine kräftige Kontur (Max-Filter = Dilatation).
           5. Ausgabe: Graustufenbild, weißes Papier, schwarze Tinte.
Herkunft:  myWebLib: webLab/tools/inkify.py
Braucht:   Python 3, numpy, Pillow.
Starten:   python3 foto-zu-tinte-und-maske.py <foto> <maske.png|-> <aus.png> [--scale 2]
Geprüft:   ja, am 2026-12-02 mit Python 3, numpy 2.4 und Pillow 12.3 an einem erzeugten Testbild, ohne Maske (-)
           und mit einer rechteckigen Testmaske (außen weiß, Kontur vorhanden).
"""
import sys
from collections import deque

import numpy as np
from PIL import Image, ImageFilter

if len(sys.argv) < 4:
    sys.exit("Aufruf: python3 foto-zu-tinte-und-maske.py <foto> <maske.png|-> <aus.png> [--scale 2]")
photo, mask_path, out = sys.argv[1:4]
scale = float(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 1.0

img = Image.open(photo).convert("L")
if scale != 1:
    img = img.resize((int(img.width * scale), int(img.height * scale)), Image.LANCZOS)
W, H = img.size
g = np.asarray(img, dtype=np.float32) / 255.0
# Töne spreizen (billige Auto-Levels auf dem 2./98. Perzentil)
lo, hi = np.percentile(g, [2, 98])
g = np.clip((g - lo) / max(hi - lo, 1e-3), 0, 1)


def blur(a, r):
    im = Image.fromarray((a * 255).astype(np.uint8))
    return np.asarray(im.filter(ImageFilter.GaussianBlur(r)), dtype=np.float32) / 255.0


# --- Linien: XDoG (Difference of Gaussians, weich geschwellt) ---
s = max(W, H) / 1400  # Radien wachsen mit dem Bild
d = blur(g, 0.9 * s) - 0.98 * blur(g, 1.6 * 0.9 * s)
eps, phi = -0.004, 160.0
lines = np.where(d >= eps, 1.0, 1.0 + np.tanh(phi * (d - eps)))  # 1 = Papier, < 1 = Tinte
lines = np.clip(lines, 0, 1)

# --- Schraffur: diagonale Striche, leicht gewellt, dichter wo dunkler ---
L = blur(g, 1.5 * s)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
period = 4.0 * s + 2.5
rng = np.random.default_rng(7)  # fester Seed: gleiches Foto → gleiches Bild
# die Hand ist nicht ruhig: langsame Wellen + Rauschen je Strich, Striche brechen ab und zu ab
wob = 1.5 * np.sin(yy / (31 * s)) + 1.5 * np.sin(xx / (47 * s))
noise = blur(rng.random((H, W)).astype(np.float32), 6 * s)
noise = (noise - noise.min()) / (noise.max() - noise.min() + 1e-6)


def strokes(u, width, dark):
    f = np.abs(((u + wob) / period) % 1.0 - 0.5) * 2  # 0 in der Strichmitte
    # dunkler = dickerer Strich; etwas Rauschen darin, wie dunkel zählt, damit Tonkanten ausfransen
    w = width * np.clip(dark + 0.25 * (noise - 0.5), 0, 1)
    return f < w


dark = 1 - L
h1 = strokes(xx + 0.6 * yy, 0.55, np.clip((dark - 0.22) / 0.4, 0, 1))
h2 = strokes(xx - 0.9 * yy, 0.55, np.clip((dark - 0.45) / 0.3, 0, 1))
h3 = strokes(yy, 0.5, np.clip((dark - 0.75) / 0.2, 0, 1))
solid = L < 0.08
hatch = np.where(h1 | h2 | h3 | solid, 0.0, 1.0)

ink = np.minimum(lines, hatch)

# --- Hintergrund: außerhalb der Maske Papier, mit kräftiger Kontur ---
if mask_path != "-":
    m = Image.open(mask_path).convert("L").resize((W, H), Image.LANCZOS)
    m = np.asarray(m.filter(ImageFilter.GaussianBlur(1.5 * s)), dtype=np.float32) / 255.0 > 0.5
    # Inseln unter 1/300 des Bildes verwerfen (Fehltreffer des Segmentierers); Start nur jedes 4. Pixel
    seen = np.zeros_like(m)
    keep = np.zeros_like(m)
    for y0, x0 in zip(*np.nonzero(m[::4, ::4])):
        y0, x0 = y0 * 4, x0 * 4
        if seen[y0, x0]:
            continue
        q = deque([(y0, x0)])
        seen[y0, x0] = True
        comp = []
        while q:
            y, x = q.popleft()
            comp.append((y, x))
            for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= ny < H and 0 <= nx < W and m[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if len(comp) > W * H / 300:
            ys, xs = zip(*comp)
            keep[ys, xs] = True
    m = keep
    ink = np.where(m, ink, 1.0)
    mi = Image.fromarray((m * 255).astype(np.uint8))
    grown = np.asarray(mi.filter(ImageFilter.MaxFilter(int(2 * s) * 2 + 1)), dtype=np.float32) > 127
    ink = np.where(grown & ~m, 0.0, ink)

Image.fromarray((ink * 255).astype(np.uint8)).save(out)
print(f"{photo} → {out} ({W}x{H})")

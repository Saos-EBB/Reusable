"""
DICOM-CT-Serie per Schwellwert in eine STL-Oberfläche wandeln (nur Standardbibliothek)
Wozu:      Eine CT-Serie ist ein Stapel Graustufenbilder, kein 3D-Modell. Dieses Skript macht daraus eine
           Oberfläche: alles, was dichter ist als ein Schwellwert (z. B. Knochen), wird zum Körper, dessen Hülle
           als Dreiecksnetz in eine STL-Datei geht. Ohne numpy/pydicom, damit man jeden Schritt sieht.
Ablauf:    1. Jede .dcm-Datei lesen: Elemente (Gruppe, Element, Länge, Wert) durchlaufen, ein paar Tags merken,
              bei den Pixeldaten aufhören.
           2. Schichten nach z-Position sortieren; prüfen, dass der Ordner genau EINE Serie enthält.
           3. Schwellwert von Hounsfield in Rohwerte umrechnen: roh = (HU - Intercept) / Slope.
           4. Optional in x/y verkleinern (Maximum je Block).
           5. Optional nur die größte zusammenhängende Struktur behalten (Flutfüllung, 6 Nachbarn).
           6. Marching Tetrahedra: jede Gitterzelle in 6 Tetraeder teilen, pro Tetraeder die Schnittfläche bilden.
           7. Binäres STL schreiben; Schwelle und Verkleinerung stehen im Dateinamen.
Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/dcm2stl.py
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 ct-serie-zu-oberflaeche.py                       (Demo: erzeugt eine künstliche Serie)
           python3 ct-serie-zu-oberflaeche.py <dicom-ordner> <ausgabe-ordner> [HU-Schwelle] [Verkleinerung]
Geprüft:   ja, am 2026-11-15 mit python3 ct-serie-zu-oberflaeche.py (Demo mit künstlicher Serie; nicht mit
           echten Klinikdaten)

Grenzen:   Nur CT. MR hat keine kalibrierte Skala, dort bedeutet derselbe Grauwert auf jedem Gerät etwas anderes
           und ein fester Schwellwert findet nichts. Nur unkomprimierte Dateien, 16 Bit pro Pixel, Little-Endian.
           Die Dreiecke sind nicht einheitlich orientiert und tragen keine Normalen (für Drahtgitter und für
           Programme, die Normalen selbst berechnen, genügt das; für 3D-Druck vorher reparieren lassen).
           Reines Python ist langsam: für 512x512x300 Voxel mit Verkleinerung 4 arbeiten.
"""
import os
import struct
import sys
import tempfile
from array import array
from collections import Counter
from dataclasses import dataclass

Point = tuple[float, float, float]
Triangle = tuple[Point, Point, Point]

# ---------- 1. DICOM lesen ----------
# Diese Wertetypen (VR) tragen die Länge in 4 Byte hinter 2 Reservebytes, alle anderen in 2 Byte direkt hinter der VR.
LONG_VR = {b"OB", b"OW", b"OF", b"OL", b"OD", b"SQ", b"UT", b"UN", b"UC", b"UR"}
WANTED = {
    (0x0020, 0x000E): "series",     # SeriesInstanceUID
    (0x0020, 0x0032): "position",   # ImagePositionPatient "x\y\z", dritter Wert = z in mm
    (0x0028, 0x0010): "rows",
    (0x0028, 0x0011): "columns",
    (0x0028, 0x0030): "spacing",    # PixelSpacing "zeile\spalte" in mm
    (0x0028, 0x0103): "signed",     # PixelRepresentation: 0 = unsigned, 1 = signed
    (0x0028, 0x1052): "intercept",  # RescaleIntercept
    (0x0028, 0x1053): "slope",      # RescaleSlope
}
BINARY_TAGS = {(0x0028, 0x0010), (0x0028, 0x0011), (0x0028, 0x0103)}  # als uint16 gespeichert, der Rest als Text
UNCOMPRESSED = {"1.2.840.10008.1.2": "implicit", "1.2.840.10008.1.2.1": "explicit"}


def read_dicom_slice(path: str) -> dict:
    """Nur so viel Parser, wie für Bilddaten nötig ist. Liefert die Tags aus WANTED plus 'pixels' (bytes)."""
    with open(path, "rb") as fh:
        b = fh.read()
    if b[128:132] != b"DICM":  # 128 Byte Präambel, dann die Kennung
        raise ValueError(f"{path}: keine DICOM-Datei (Kennung DICM fehlt)")

    # Gruppe 0002 (Dateikopf) ist IMMER "Explicit VR Little Endian", egal wie der Rest kodiert ist.
    # Dort steht, wie der Rest zu lesen ist (Transfer Syntax).
    p, transfer = 132, None
    while p + 8 <= len(b):
        group, element = struct.unpack_from("<HH", b, p)
        if group != 0x0002:
            break
        vr = b[p + 4:p + 6]
        if vr in LONG_VR:
            length, p = struct.unpack_from("<I", b, p + 8)[0], p + 12
        else:
            length, p = struct.unpack_from("<H", b, p + 6)[0], p + 8
        if element == 0x0010:
            transfer = b[p:p + length].decode("ascii", "replace").strip("\x00 ")
        p += length
    if transfer not in UNCOMPRESSED:
        raise ValueError(f"{path}: Transfer Syntax {transfer} nicht unterstützt (komprimiert? vorher entpacken)")
    implicit = UNCOMPRESSED[transfer] == "implicit"

    tags: dict = {}
    while p + 8 <= len(b):
        group, element = struct.unpack_from("<HH", b, p)
        # Item- und Begrenzer-Tags (Gruppe FFFE) haben IMMER 8 Byte Kopf ohne VR. Wer sie wie normale Elemente
        # liest, verliert den Takt und liest ab da Müll.
        if group == 0xFFFE:
            p += 8
            continue
        if implicit:
            vr, length, head = b"UN", struct.unpack_from("<I", b, p + 4)[0], 8
        else:
            vr = b[p + 4:p + 6]
            if vr in LONG_VR:
                length, head = struct.unpack_from("<I", b, p + 8)[0], 12
            else:
                length, head = struct.unpack_from("<H", b, p + 6)[0], 8
        if (group, element) == (0x7FE0, 0x0010):  # PixelData: fertig
            tags["pixels"] = b[p + head:p + head + length]
            break
        # Sequenzen nicht überspringen, sondern hineinlaufen: bei Länge FFFFFFFF ("unbekannt") geht es nicht anders.
        if length == 0xFFFFFFFF or vr == b"SQ":
            p += head
            continue
        if (group, element) in WANTED:
            raw = b[p + head:p + head + length]
            if (group, element) in BINARY_TAGS and len(raw) == 2:
                tags[WANTED[(group, element)]] = struct.unpack("<H", raw)[0]
            else:
                tags[WANTED[(group, element)]] = raw.decode("ascii", "replace").strip("\x00 ")
        p += head + length
    if "pixels" not in tags:
        raise ValueError(f"{path}: keine Pixeldaten (7FE0,0010)")
    return tags


# ---------- 2. Serie zu einem Volumen ----------
@dataclass
class Volume:
    width: int
    height: int
    slices: list[list[float]]   # je Schicht width*height Rohwerte, zeilenweise
    zs: list[float]             # z-Position jeder Schicht in mm
    dx: float                   # Voxelbreite in mm
    dy: float
    slope: float                # HU = roh * slope + intercept
    intercept: float

    def raw_from_hu(self, hu: float) -> float:
        """Einmal die Schwelle umrechnen ist billiger, als Millionen Voxel nach HU umzurechnen."""
        return (hu - self.intercept) / self.slope


def load_series(folder: str) -> Volume:
    files = sorted(os.path.join(folder, f) for f in os.listdir(folder)
                   if os.path.isfile(os.path.join(folder, f)) and f != "DICOMDIR")
    if not files:
        raise ValueError(f"{folder}: keine Dateien")
    slices = [read_dicom_slice(f) for f in files]

    # Eine Studie besteht meist aus mehreren Serien (verschiedene Rekonstruktionen, mit/ohne Kontrastmittel).
    # Alle in ein Volumen zu werfen ergibt Unsinn, also abbrechen statt still Müll zu schreiben.
    if len({s.get("series") for s in slices}) > 1:
        raise ValueError(f"{folder} enthält mehrere Serien; vorher nach SeriesInstanceUID (0020,000E) aufteilen")

    # Nach der z-Position sortieren, NICHT nach Dateinamen: der ist oft die Aufnahmenummer und läuft nicht
    # zwingend mit der Anatomie mit.
    for s in slices:
        s["z"] = float(s["position"].split("\\")[2])
    slices.sort(key=lambda s: s["z"])

    first = slices[0]
    width, height = int(first["columns"]), int(first["rows"])
    row_spacing, col_spacing = (float(v) for v in first["spacing"].split("\\"))
    typecode = "h" if int(first.get("signed", 0)) else "H"
    data = []
    for s in slices:
        a = array(typecode)
        a.frombytes(s["pixels"][:width * height * 2])
        if sys.byteorder != "little":
            a.byteswap()
        data.append(list(a))
    return Volume(width, height, data, [s["z"] for s in slices], col_spacing, row_spacing,
                  float(first.get("slope") or 1), float(first.get("intercept") or 0))


# ---------- 4. verkleinern ----------
def downsample_max(vol: Volume, factor: int) -> Volume:
    """Verkleinert nur in x und y; in z gibt der Schichtabstand die Auflösung vor.

    MAXIMUM statt Mittelwert je Block: dünner Knochen ist oft nur ein bis zwei Voxel dick. Ein Mittelwert zieht
    ihn unter die Schwelle und reißt Löcher, das Maximum hält ihn. Der Knochen wird dadurch etwas zu dick,
    das ist der bessere Fehler. Die Dreieckszahl sinkt ungefähr mit dem Quadrat des Faktors.
    """
    if factor == 1:
        return vol
    w, h = vol.width // factor, vol.height // factor
    out = []
    for src in vol.slices:
        dst = []
        for y in range(h):
            for x in range(w):
                dst.append(max(src[(y * factor + j) * vol.width + x * factor + i]
                               for j in range(factor) for i in range(factor)))
        out.append(dst)
    return Volume(w, h, out, vol.zs, vol.dx * factor, vol.dy * factor, vol.slope, vol.intercept)


# ---------- 5. größte zusammenhängende Struktur ----------
def keep_largest_component(vol: Volume, threshold: float) -> tuple[int, int, int]:
    """Setzt alles über der Schwelle, was nicht zur größten Struktur gehört, auf Luft. Ändert vol.

    Der Schwellwert nimmt auch den Patiententisch und die Kopfstütze mit; die hängen nicht am Skelett.
    Liefert (Anzahl Strukturen, Voxel der größten, Voxel über der Schwelle insgesamt).
    """
    w, h, nz = vol.width, vol.height, len(vol.slices)
    label = [[0] * (w * h) for _ in range(nz)]
    sizes: dict[int, int] = {}
    for k0 in range(nz):
        for i0 in range(w * h):
            if vol.slices[k0][i0] < threshold or label[k0][i0]:
                continue
            number = len(sizes) + 1
            label[k0][i0] = number
            # Flutfüllung mit eigenem Stapel statt Rekursion: Python bricht bei rund 1000 Ebenen ab.
            stack, count = [(k0, i0)], 0
            while stack:
                k, i = stack.pop()
                count += 1
                y, x = divmod(i, w)
                neighbors = []
                if x > 0: neighbors.append((k, i - 1))
                if x < w - 1: neighbors.append((k, i + 1))
                if y > 0: neighbors.append((k, i - w))
                if y < h - 1: neighbors.append((k, i + w))
                if k > 0: neighbors.append((k - 1, i))
                if k < nz - 1: neighbors.append((k + 1, i))
                for kk, ii in neighbors:
                    if vol.slices[kk][ii] >= threshold and not label[kk][ii]:
                        label[kk][ii] = number  # beim EINLEGEN markieren, sonst landet ein Voxel mehrfach im Stapel
                        stack.append((kk, ii))
            sizes[number] = count
    if not sizes:
        return 0, 0, 0
    best = max(sizes, key=sizes.get)
    # Auf Luft setzen, nicht auf irgendeinen sehr negativen Wert: der Wert geht in die Interpolation ein, wenn eine
    # Zelle eine behaltene und eine verworfene Ecke hat.
    air = vol.raw_from_hu(-1000)
    for k in range(nz):
        for i in range(w * h):
            if label[k][i] not in (0, best):
                vol.slices[k][i] = air
    return len(sizes), sizes[best], sum(sizes.values())


# ---------- 6. Marching Tetrahedra ----------
# Jeder Würfel wird in 6 Tetraeder zerlegt, die alle die Raumdiagonale 0-6 teilen. Warum nicht Marching Cubes:
# dort braucht man eine Tabelle mit 256 Fällen, von denen einige mehrdeutig sind (falsch gewählt = Löcher).
# Ein Tetraeder hat vier Ecken und nur drei Fälle, die man hinschreiben kann. Weil alle Würfel dieselbe Diagonale
# nehmen, passen Nachbarzellen lückenlos zusammen. Preis: etwa doppelt so viele Dreiecke.
CUBE_CORNERS = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)]
TETRAHEDRA = [(0, 1, 2, 6), (0, 2, 3, 6), (0, 3, 7, 6), (0, 7, 4, 6), (0, 4, 5, 6), (0, 5, 1, 6)]


def marching_tetrahedra(vol: Volume, threshold: float) -> list[Triangle]:
    w, h = vol.width, vol.height
    triangles: list[Triangle] = []
    for k in range(len(vol.slices) - 1):
        lower, upper = vol.slices[k], vol.slices[k + 1]
        for y in range(h - 1):
            for x in range(w - 1):
                # Abstand zur Schwelle an den acht Ecken. >= 0 heißt "drin".
                f = [(upper if dz else lower)[(y + dy) * w + x + dx] - threshold for dx, dy, dz in CUBE_CORNERS]
                inside_count = sum(v >= 0 for v in f)
                if inside_count in (0, 8):
                    continue  # ganz drin oder ganz draußen: keine Fläche (das ist der Normalfall)
                # z aus der echten Schichtposition, nicht aus dem Index: Schichtabstände sind nicht immer gleich.
                pts = [((x + dx) * vol.dx, (y + dy) * vol.dy, vol.zs[k + dz]) for dx, dy, dz in CUBE_CORNERS]

                def cut(i: int, o: int) -> Point:
                    """Punkt auf der Kante i -> o, an dem der Wert genau die Schwelle trifft (linear interpoliert).
                    Immer von innen nach außen rechnen: so liefert dieselbe Kante in jeder Nachbarzelle
                    bitgleich denselben Punkt, und die Fläche bleibt dicht."""
                    t = f[i] / (f[i] - f[o])
                    a, b = pts[i], pts[o]
                    return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]))

                for tet in TETRAHEDRA:
                    inside = [i for i in tet if f[i] >= 0]
                    outside = [i for i in tet if f[i] < 0]
                    if not inside or not outside:
                        continue
                    if len(inside) == 1:        # eine Ecke drin: ein Dreieck schneidet sie ab
                        new = [tuple(cut(inside[0], o) for o in outside)]
                    elif len(outside) == 1:     # eine Ecke draußen: ebenso
                        new = [tuple(cut(i, outside[0]) for i in inside)]
                    else:                       # zwei drin, zwei draußen: Viereck aus zwei Dreiecken
                        q = (cut(inside[0], outside[0]), cut(inside[0], outside[1]),
                             cut(inside[1], outside[1]), cut(inside[1], outside[0]))
                        new = [(q[0], q[1], q[2]), (q[0], q[2], q[3])]
                    # Liegt eine Ecke GENAU auf der Schwelle (f == 0), fallen Schnittpunkte zusammen.
                    # Solche Dreiecke ohne Fläche weglassen.
                    triangles.extend(t for t in new if t[0] != t[1] and t[1] != t[2] and t[0] != t[2])
    return triangles


# ---------- 7. STL schreiben ----------
def write_binary_stl(path: str, triangles: list[Triangle]) -> None:
    """80 Byte Kopf, uint32 Anzahl, je Dreieck 12 float32 (Normale + drei Ecken) und 2 Byte Attribut = 50 Byte."""
    with open(path, "wb") as fh:
        fh.write(b"ct threshold surface, marching tetrahedra".ljust(80, b" "))
        fh.write(struct.pack("<I", len(triangles)))
        for a, b, c in triangles:
            fh.write(struct.pack("<12fH", 0, 0, 0, *a, *b, *c, 0))  # Normale bleibt 0,0,0


def convert(dicom_dir: str, out_dir: str, hu_threshold: float = 300, shrink: int = 1,
            largest_only: bool = True, name: str = "ct") -> tuple[str, list[Triangle]]:
    """Hounsfield-Skala zur Orientierung: Luft -1000, Wasser 0, Weichteile 20-80, Knochen ab etwa 200-300.
    Kleinere Schwelle holt Haut und Muskeln dazu, größere lässt dünne Knochen wegbrechen."""
    vol = downsample_max(load_series(dicom_dir), shrink)
    threshold = vol.raw_from_hu(hu_threshold)
    if largest_only:
        parts, kept, total = keep_largest_component(vol, threshold)
        print(f"{parts} Strukturen, größte {kept} von {total} Voxeln behalten")
    triangles = marching_tetrahedra(vol, threshold)
    if not triangles:
        raise ValueError(f"kein Dreieck bei {hu_threshold} HU: nichts über der Schwelle, oder es ist kein CT")
    os.makedirs(out_dir, exist_ok=True)
    # Schwelle und Verkleinerung im Dateinamen: der nächste Versuch überschreibt den vorigen nicht, und man
    # sieht der Datei an, wie sie entstand.
    target = os.path.join(out_dir, f"{name}_hu{hu_threshold:g}_d{shrink}.stl")
    write_binary_stl(target, triangles)
    return target, triangles


# ---------- Demo ----------
def _write_test_slice(path: str, series: str, z: float, width: int, height: int, raw: list[int]) -> None:
    """Schreibt eine minimale DICOM-Datei (Explicit VR Little Endian). Nur für die Demo."""
    def element(group: int, elem: int, vr: bytes, value: bytes) -> bytes:
        if len(value) % 2:
            value += b" "  # Werte haben immer gerade Länge
        if vr in LONG_VR:
            return struct.pack("<HH2sHI", group, elem, vr, 0, len(value)) + value
        return struct.pack("<HH2sH", group, elem, vr, len(value)) + value

    body = b"\x00" * 128 + b"DICM"
    body += element(0x0002, 0x0010, b"UI", b"1.2.840.10008.1.2.1")
    body += element(0x0020, 0x000E, b"UI", series.encode())
    body += element(0x0020, 0x0032, b"DS", f"0\\0\\{z}".encode())
    body += element(0x0028, 0x0010, b"US", struct.pack("<H", height))
    body += element(0x0028, 0x0011, b"US", struct.pack("<H", width))
    body += element(0x0028, 0x0030, b"DS", b"1.0\\1.0")
    body += element(0x0028, 0x0103, b"US", struct.pack("<H", 0))
    body += element(0x0028, 0x1052, b"DS", b"-1024")  # roh 0 = -1024 HU, wie bei den meisten CT-Geräten
    body += element(0x0028, 0x1053, b"DS", b"1")
    body += element(0x7FE0, 0x0010, b"OW", struct.pack(f"<{len(raw)}H", *raw))
    with open(path, "wb") as fh:
        fh.write(body)


def _test_raw(x: int, y: int, k: int) -> int:
    """Künstlicher 'Patient': eine Kugel (Knochen) und darüber eine getrennte Platte (Tisch)."""
    if k == 18 and 4 <= x <= 19 and 4 <= y <= 19:
        return 1500
    d2 = (x - 12) ** 2 + (y - 12) ** 2 + (k - 9) ** 2
    return max(0, 2000 - 12 * d2)


def _is_closed(triangles: list[Triangle]) -> bool:
    """Geschlossene Fläche: jede Kante gehört zu einer geraden Zahl von Dreiecken (normalerweise genau zwei)."""
    edges = Counter()
    for a, b, c in triangles:
        for p, q in ((a, b), (b, c), (c, a)):
            edges[frozenset((p, q))] += 1
    return all(n % 2 == 0 for n in edges.values())


def demo() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        series_dir = os.path.join(tmp, "series")
        os.mkdir(series_dir)
        W = H = 24
        for k in range(20):
            raw = [_test_raw(x, y, k) for y in range(H) for x in range(W)]
            # Dateinamen absichtlich in umgekehrter Reihenfolge: sortiert wird nach z, nicht nach Namen.
            _write_test_slice(os.path.join(series_dir, f"img{99 - k:03d}.dcm"), "1.2.3", k * 1.5, W, H, raw)

        vol = load_series(series_dir)
        assert (vol.width, vol.height, len(vol.slices)) == (24, 24, 20)
        assert vol.zs == [k * 1.5 for k in range(20)]
        assert vol.raw_from_hu(300) == 1324

        # Mit Tisch: zwei Strukturen. Ohne: nur die Kugel.
        with_table = marching_tetrahedra(vol, 1324)
        target, triangles = convert(series_dir, os.path.join(tmp, "out"), hu_threshold=300)
        assert os.path.basename(target) == "ct_hu300_d1.stl"
        assert os.path.getsize(target) == 84 + 50 * len(triangles)
        assert 0 < len(triangles) < len(with_table)
        assert _is_closed(triangles) and _is_closed(with_table)
        zmax = max(p[2] for t in triangles for p in t)
        assert zmax < 17 * 1.5, "die Platte bei z = 27 mm ist weg"
        # Schnittpunkte liegen ZWISCHEN den Voxeln (interpoliert), nicht auf dem Raster.
        assert any(p[0] != int(p[0]) for t in triangles for p in t)

        # Verkleinern: Maximum je 2x2-Block, Voxel werden doppelt so breit.
        small = downsample_max(vol, 2)
        assert (small.width, small.height, small.dx) == (12, 12, 2.0)
        assert small.slices[9][6 * 12 + 6] == max(_test_raw(x, y, 9) for x in (12, 13) for y in (12, 13))

        # Zwei Serien im selben Ordner müssen abgelehnt werden.
        _write_test_slice(os.path.join(series_dir, "other.dcm"), "9.9.9", 99.0, W, H, [0] * (W * H))
        try:
            load_series(series_dir)
            raise AssertionError("mehrere Serien müssen abgelehnt werden")
        except ValueError:
            pass
        print(f"ok: {len(triangles)} Dreiecke (mit Tisch {len(with_table)})")


if __name__ == "__main__":
    if len(sys.argv) >= 3:
        hu = float(sys.argv[3]) if len(sys.argv) > 3 else 300
        shrink = int(sys.argv[4]) if len(sys.argv) > 4 else 4
        path, tris = convert(sys.argv[1], sys.argv[2], hu, shrink)
        print(f"{len(tris)} Dreiecke geschrieben: {path}")
    else:
        demo()

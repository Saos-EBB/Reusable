"""
Mesh verkleinern durch Vertex-Clustering auf einem Gitter
Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering legt ein
           Würfelgitter über das Modell und fasst alle Eckpunkte in derselben Zelle zu einem zusammen.
           Schnell (ein Durchlauf, O(n)), dafür ohne Rücksicht auf Details.
Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
           2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / grid.
           3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
           4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
           5. Als binäres STL zurückschreiben.
Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js (JavaScript, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 mesh-dezimierung-per-vertex-clustering.py
Geprüft:   ja, am 2026-11-15 mit python3 mesh-dezimierung-per-vertex-clustering.py
"""
import struct
from math import floor

Point = tuple[float, float, float]
Triangle = tuple[Point, Point, Point]


def read_binary_stl(data: bytes) -> list[Triangle]:
    """Dem Kopf ist nicht zu trauen; verlässlich ist nur 84 + 50 * Anzahl == Dateigröße."""
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= 84 else -1
    if len(data) != 84 + count * 50:
        raise ValueError(f"kein gültiges Binär-STL: {len(data)} Byte, Kopf meldet {count} Dreiecke")
    triangles = []
    # iter_unpack läuft in C über alle 50-Byte-Sätze. "12x" überspringt die Normale, "2x" das Attribut.
    # "<" ist Pflicht: ohne es richtet struct die Felder aus und der Satz wäre 52 Byte lang.
    for f in struct.iter_unpack("<12x9f2x", data[84:]):
        triangles.append((f[0:3], f[3:6], f[6:9]))
    return triangles


def decimate(triangles: list[Triangle], grid: float) -> tuple[list[Point], list[tuple[int, int, int]], float]:
    """Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse. Liefert (vertices, faces, cell_size).

    Die Zellgröße kommt aus der eigenen Ausdehnung des Netzes, darum bedeutet grid = 64 bei jedem Modell
    dasselbe, egal in welcher Einheit die Datei vorliegt. Vorher NICHT zentrieren oder skalieren.
    Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
    """
    corners = [v for tri in triangles for v in tri]
    if not corners:
        raise ValueError("das Netz ist leer")
    lo = [min(v[k] for v in corners) for k in range(3)]
    hi = [max(v[k] for v in corners) for k in range(3)]
    extent = max(h - l for h, l in zip(hi, lo))
    if extent <= 0:
        raise ValueError("alle Ecken liegen auf einem Punkt")
    cell_size = extent / grid

    def key_of(v: Point) -> tuple[int, int, int]:
        # Tupel als dict-Schlüssel, kein zusammengebauter String nötig. Die Ecke genau am oberen Rand landet in
        # Zelle "grid" statt "grid - 1"; in einem dict stört das nicht.
        return (floor((v[0] - lo[0]) / cell_size), floor((v[1] - lo[1]) / cell_size), floor((v[2] - lo[2]) / cell_size))

    # Durchlauf 1: Ecken je Zelle aufsummieren -> [sum_x, sum_y, sum_z, anzahl]
    cells: dict[tuple[int, int, int], list[float]] = {}
    for v in corners:
        acc = cells.setdefault(key_of(v), [0.0, 0.0, 0.0, 0])
        acc[0] += v[0]
        acc[1] += v[1]
        acc[2] += v[2]
        acc[3] += 1

    # Durchlauf 2: Dreiecke neu aufbauen. Zwei Ecken in derselben Zelle -> Dreieck entfällt (das ist die Verkleinerung).
    index_of: dict[tuple[int, int, int], int] = {}
    vertices: list[Point] = []
    faces: list[tuple[int, int, int]] = []
    for tri in triangles:
        keys = [key_of(v) for v in tri]
        if len(set(keys)) < 3:
            continue
        for key in keys:
            if key not in index_of:
                index_of[key] = len(vertices)
                sx, sy, sz, n = cells[key]
                # Stellvertreter = MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche.
                vertices.append((sx / n, sy / n, sz / n))
        faces.append((index_of[keys[0]], index_of[keys[1]], index_of[keys[2]]))
    if not faces:
        raise ValueError(f"grid = {grid} ist zu grob: alle Dreiecke sind zusammengefallen")
    return vertices, faces, cell_size


def write_binary_stl(vertices: list[Point], faces: list[tuple[int, int, int]], header: str = "") -> bytes:
    """Normale und Attribut bleiben 0; die meisten Programme rechnen Normalen selbst."""
    out = bytearray(header.encode("ascii", "replace")[:80].ljust(80, b" "))
    out += struct.pack("<I", len(faces))
    for a, b, c in faces:
        out += struct.pack("<12x9f2x", *vertices[a], *vertices[b], *vertices[c])
    return bytes(out)


def make_test_mesh(n: int, scale: float) -> list[Triangle]:
    """Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge."""
    def point(i: int, j: int) -> Point:
        return (i * 0.25 * scale, j * 0.25 * scale, ((i * 7 + j * 3) % 5) * 0.1 * scale)

    triangles = []
    for i in range(n):
        for j in range(n):
            triangles.append((point(i, j), point(i + 1, j), point(i + 1, j + 1)))
            triangles.append((point(i, j), point(i + 1, j + 1), point(i, j + 1)))
    return triangles


if __name__ == "__main__":
    mesh = make_test_mesh(40, 1)  # 3200 Dreiecke, 1681 Eckpunkte, Ausdehnung 10
    vertices, faces, cell_size = decimate(mesh, 8)
    assert cell_size == 1.25
    assert len(vertices) == 81  # 9 x 9 Zellen
    assert len(faces) == 128
    assert all(len({a, b, c}) == 3 for a, b, c in faces)  # keine entarteten Dreiecke

    # Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
    assert decimate(make_test_mesh(40, 1024), 8)[1] == faces
    # Feineres Gitter -> mehr bleibt übrig.
    assert len(decimate(mesh, 20)[0]) > len(vertices)

    # Schreiben und wieder lesen.
    stl = write_binary_stl(vertices, faces, "demo")
    assert len(stl) == 84 + 128 * 50
    assert len(read_binary_stl(stl)) == 128
    try:
        read_binary_stl(stl[:-1])  # abgeschnittene Datei
        raise AssertionError("ValueError erwartet")
    except ValueError:
        pass
    print(f"ok: 3200 -> {len(faces)} Dreiecke, 1681 -> {len(vertices)} Vertices")

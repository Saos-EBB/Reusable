"""
STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln

Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
           sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
           Mesh: jede Ecke einmal (vertices), Dreiecke als Indizes darauf (faces).
Ablauf:    1. Datei als bytes lesen (open(..., "rb"), nicht als Text).
           2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
           3. Dreiecke lesen, Normalen überspringen.
           4. Bounding-Box bestimmen, zentrieren, einheitlich skalieren, optional z spiegeln.
           5. Ecken auf ein Raster runden und über ein dict auf Indizes abbilden.
Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js, dort JavaScript (Node)
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 stl-lesen-und-vertices-verschweissen.py [datei.stl]
Geprüft:   ja, am 2026-11-15 mit python3 stl-lesen-und-vertices-verschweissen.py
"""
import struct
import sys
from pathlib import Path

Vec3 = tuple[float, float, float]
Triangle = tuple[Vec3, Vec3, Vec3]

HEADER_BYTES = 84    # 80 Byte Freitext + uint32 Dreieckszahl
TRIANGLE_BYTES = 50  # 12 Floats (Normale + 3 Ecken) + 2 Byte Attribut
# "<" = Little-Endian ohne Auffüllbytes. 12x = die Normale überspringen, 9f = drei Ecken,
# 2x = das Attribut. Ohne "<" würde struct auf die Wortgrenze der Maschine auffüllen.
TRIANGLE = struct.Struct("<12x9f2x")


def read_binary(data: bytes, count: int) -> list[Triangle]:
    triangles = []
    for i in range(count):
        f = TRIANGLE.unpack_from(data, HEADER_BYTES + i * TRIANGLE_BYTES)
        triangles.append((f[0:3], f[3:6], f[6:9]))
    return triangles


def read_ascii(text: str) -> list[Triangle]:
    """Sammelt alle 'vertex x y z'-Zeilen und schneidet sie in Dreierpakete."""
    corners = []
    for line in text.splitlines():
        parts = line.split()
        if parts and parts[0] == "vertex":
            corners.append((float(parts[1]), float(parts[2]), float(parts[3])))
    return [tuple(corners[i:i + 3]) for i in range(0, len(corners) - 2, 3)]


def parse_stl(data: bytes) -> list[Triangle]:
    # Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
    # melden eine falsche Dreieckszahl. Verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
    count = struct.unpack_from("<I", data, 80)[0] if len(data) >= HEADER_BYTES else 0
    if len(data) >= HEADER_BYTES and len(data) == HEADER_BYTES + count * TRIANGLE_BYTES:
        triangles = read_binary(data, count)
    elif b"facet" in data[:4096]:
        # errors="replace": ein kaputtes Zeichen im Kommentar soll nicht die ganze Datei kippen.
        triangles = read_ascii(data.decode("utf-8", errors="replace"))
    else:
        # Lieber abbrechen als still Müll liefern.
        raise ValueError(f"weder binäres noch ASCII-STL ({len(data)} Byte, Header meldet {count} Dreiecke)")
    if not triangles:
        raise ValueError("keine Dreiecke enthalten")
    return triangles


def weld(triangles: list[Triangle], size: float = 1.2, flip_z: bool = True,
         steps: int = 1000) -> tuple[list[Vec3], list[tuple[int, int, int]]]:
    """size: halbe Ausdehnung des Ergebnisses. steps: Rasterschritte pro Einheit (1000 = 3 Nachkommastellen)."""
    corners = [corner for triangle in triangles for corner in triangle]
    lo = [min(c[k] for c in corners) for k in range(3)]
    hi = [max(c[k] for c in corners) for k in range(3)]
    mid = [(lo[k] + hi[k]) / 2 for k in range(3)]
    max_half = max((hi[k] - lo[k]) / 2 for k in range(3))
    # Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
    scale = size / max_half if max_half > 0 else 1.0
    sign = (1, 1, -1 if flip_z else 1)

    # Schlüssel sind die ganzzahligen Rasterkoordinaten. Damit entfällt jeder Float-Vergleich mit
    # Toleranz: zwei Ecken sind genau dann gleich, wenn sie im selben Rasterpunkt landen.
    vertices: list[Vec3] = []
    faces: list[tuple[int, int, int]] = []
    index_by_key: dict[tuple[int, int, int], int] = {}
    for triangle in triangles:
        face = []
        for corner in triangle:
            key = tuple(round((corner[k] - mid[k]) * scale * sign[k] * steps) for k in range(3))
            # setdefault trägt den nächsten freien Index nur ein, wenn der Schlüssel neu ist.
            index = index_by_key.setdefault(key, len(vertices))
            if index == len(vertices):
                vertices.append(tuple(g / steps for g in key))
            face.append(index)
        faces.append(tuple(face))
    return vertices, faces


if __name__ == "__main__":
    if len(sys.argv) > 1:
        vs, fs = weld(parse_stl(Path(sys.argv[1]).read_bytes()))
        print(f"{len(fs) * 3} rohe Ecken -> {len(vs)} nach dem Verschweißen")
        sys.exit()

    # Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
    v = [(0, 0, 0), (2, 0, 0), (0, 2, 0), (0, 0, 4)]
    tetra = [(v[0], v[2], v[1]), (v[0], v[1], v[3]), (v[1], v[2], v[3]), (v[0], v[3], v[2])]

    # Der Header lügt absichtlich: er beginnt mit "solid" wie eine ASCII-Datei.
    binary = b"solid sieht aus wie ASCII".ljust(80, b"\0") + struct.pack("<I", len(tetra))
    for t in tetra:
        binary += struct.pack("<12x9f2x", *(value for corner in t for value in corner))

    ascii_text = "solid demo\n"
    for t in tetra:
        ascii_text += "facet normal 0 0 0\nouter loop\n"
        ascii_text += "".join(f"vertex {c[0]} {c[1]} {c[2]}\n" for c in t)
        ascii_text += "endloop\nendfacet\n"
    ascii_text += "endsolid demo\n"

    for data in (binary, ascii_text.encode()):
        parsed = parse_stl(data)
        assert len(parsed) == 4
        vertices, faces = weld(parsed)
        assert len(vertices) == 4                                   # 12 rohe Ecken werden zu 4
        assert faces == [(0, 1, 2), (0, 2, 3), (2, 1, 3), (0, 3, 1)]
        # Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
        assert vertices[0] == (-0.6, -0.6, 1.2)
        assert max(abs(value) for vertex in vertices for value in vertex) == 1.2

    try:
        parse_stl(binary[:100])  # abgeschnittene Datei
        raise AssertionError("kaputte Datei wurde nicht abgelehnt")
    except ValueError:
        pass
    print("ok")

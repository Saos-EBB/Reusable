"""
Großes 3D-Modell als kompaktes Binärformat: Int16, Delta-Kodierung, gzip
Wozu:      Ein Modell mit zehntausenden Eckpunkten als Textdatei voller Zahlen ist groß und langsam zu lesen.
           Als Binärdatei mit kleinen Ganzzahlen, Differenzen statt absoluter Werte und gzip wird es ein
           Bruchteil davon. Diese Fassung ist das Build-Skript-Gegenstück zum Leser im Browser.
Ablauf:    1. Kopf: uint32 Anzahl Eckpunkte, uint32 Anzahl Dreiecke (Little Endian).
           2. Positionen in Tausendstel runden, als int16 x,y,z.
           3. Dreiecks-Indizes als uint16.
           4. Jeden Wert durch die Differenz zum Vorgänger ersetzen (Positionen je Achse, also 3 zurück).
           5. gzippen. Lesen läuft umgekehrt: entpacken, Differenzen aufsummieren, durch 1000 teilen.
Herkunft:  horror: src/skull/cranium.ts; kev.dev: src/projects/widgets/renderer-models/cranium.ts
           (dort TypeScript, nur der Leser)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 binaeres-modellformat-delta-gzip.py
Geprüft:   ja, am 2026-11-15 mit python3 binaeres-modellformat-delta-gzip.py

Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
"""
import gzip
import json
import math
import struct

SCALE = 1000
Vertex = tuple[float, float, float]
Triangle = tuple[int, int, int]


def encode_model(vertices: list[Vertex], triangles: list[Triangle]) -> bytes:
    if len(vertices) > 65536:
        raise ValueError("uint16-Indizes reichen nur für 65536 Eckpunkte")
    positions = [round(value * SCALE) for vertex in vertices for value in vertex]
    if any(not -32768 <= p <= 32767 for p in positions):
        raise ValueError("Koordinate passt nicht in int16")
    indices = [index for triangle in triangles for index in triangle]

    # Python-Zahlen laufen nie über. Andere Sprachen speichern eine zu große Differenz einfach modulo 65536;
    # damit die Datei dieselbe wird, hier ausdrücklich maskieren. Beim Lesen wird genauso maskiert, dadurch
    # kommt der richtige Wert wieder heraus. "H" (vorzeichenlos) dient als Behälter für beide Arten.
    position_deltas = [(p - (positions[i - 3] if i >= 3 else 0)) & 0xFFFF for i, p in enumerate(positions)]
    index_deltas = [(v - (indices[i - 1] if i >= 1 else 0)) & 0xFFFF for i, v in enumerate(indices)]

    # "<" = Little Endian, ausdrücklich: ohne Angabe nähme struct die Reihenfolge der Maschine UND fügte
    # Füllbytes ein.
    raw = struct.pack(f"<II{len(position_deltas)}H{len(index_deltas)}H", len(vertices), len(triangles), *position_deltas, *index_deltas)
    # mtime=0: sonst steckt die aktuelle Uhrzeit im gzip-Kopf, und jeder Build erzeugt eine andere Datei.
    return gzip.compress(raw, compresslevel=9, mtime=0)


def decode_model(data: bytes) -> tuple[list[Vertex], list[Triangle]]:
    raw = gzip.decompress(data)
    vertex_count, triangle_count = struct.unpack_from("<II", raw, 0)
    deltas = struct.unpack_from(f"<{vertex_count * 3}H", raw, 8)
    index_deltas = struct.unpack_from(f"<{triangle_count * 3}H", raw, 8 + vertex_count * 6)

    positions: list[int] = []
    for i, delta in enumerate(deltas):
        value = (delta + (positions[i - 3] if i >= 3 else 0)) & 0xFFFF
        positions.append(value - 0x10000 if value >= 0x8000 else value)  # als int16 deuten: obere Hälfte ist negativ
    indices: list[int] = []
    for i, delta in enumerate(index_deltas):
        indices.append((delta + (indices[i - 1] if i >= 1 else 0)) & 0xFFFF)

    vertices = [(positions[i] / SCALE, positions[i + 1] / SCALE, positions[i + 2] / SCALE) for i in range(0, len(positions), 3)]
    triangles = [(indices[i], indices[i + 1], indices[i + 2]) for i in range(0, len(indices), 3)]
    return vertices, triangles


if __name__ == "__main__":
    size = 40  # Gitter aus 40 x 40 Punkten, als Dreiecke verbunden
    grid = [(x * 0.025 - 0.5, y * 0.025 - 0.5, round(math.sin(x / 5) * 100) / 1000) for y in range(size) for x in range(size)]
    faces: list[Triangle] = []
    for y in range(size - 1):
        for x in range(size - 1):
            a = y * size + x
            faces += [(a, a + 1, a + size), (a + 1, a + size + 1, a + size)]

    blob = encode_model(grid, faces)
    vertices, triangles = decode_model(blob)
    assert triangles == faces
    # Gleitkommazahlen nicht mit == vergleichen: 0.025 * 3 ist nicht genau 0.075. Auf Tausendstel stimmt es.
    assert all(abs(a - b) < 1e-9 for v, w in zip(vertices, grid) for a, b in zip(v, w))
    assert len(blob) < len(json.dumps([grid, faces])) / 10
    assert encode_model(grid, faces) == blob  # gleiche Eingabe, gleiche Datei (mtime=0)

    # Überlauf bei den Differenzen: 0 - 5 wird 65531 gespeichert und kommt als 0 zurück.
    assert decode_model(encode_model([(0, 0, 0)] * 6, [(5, 0, 5)]))[1] == [(5, 0, 5)]
    try:
        encode_model([(40.0, 0.0, 0.0)], [])
        raise AssertionError("hätte scheitern müssen")
    except ValueError:
        pass
    print("ok")

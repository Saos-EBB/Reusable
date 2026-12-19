/*
 * STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln
 *
 * Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
 *            sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
 *            Mesh: jede Ecke einmal (vertices), Dreiecke als Indizes darauf (faces).
 *            Diese Fassung arbeitet auf Uint8Array/DataView und läuft damit auch im Browser
 *            (z. B. mit den Bytes aus einem Datei-Upload). Das Schreiben als JS-Modul und der
 *            Ordner-Modus stehen in der .js-Datei daneben.
 * Ablauf:    1. Bytes holen (nicht als Text lesen).
 *            2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
 *            3. Dreiecke lesen, Normalen überspringen.
 *            4. Bounding-Box bestimmen, zentrieren, einheitlich skalieren, optional z spiegeln.
 *            5. Ecken auf ein Raster runden und über einen Schlüssel auf Indizes abbilden.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js, dort JavaScript (Node, Buffer)
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node stl-lesen-und-vertices-verschweissen.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node stl-lesen-und-vertices-verschweissen.ts
 */

type Vec3 = [number, number, number];
type Triangle = [Vec3, Vec3, Vec3];

interface Mesh {
  vertices: Vec3[];
  faces: [number, number, number][];
}

const HEADER_BYTES = 84; // 80 Byte Freitext + uint32 Dreieckszahl
const TRIANGLE_BYTES = 50; // 12 Floats (Normale + 3 Ecken) + 2 Byte Attribut

function readBinary(view: DataView, count: number): Triangle[] {
  const triangles: Triangle[] = [];
  for (let i = 0; i < count; i++) {
    const p = HEADER_BYTES + i * TRIANGLE_BYTES + 12; // +12: Normale überspringen
    // Das "true" (Little-Endian) nicht vergessen: DataView liest sonst Big-Endian.
    const corner = (o: number): Vec3 => [
      view.getFloat32(p + o, true),
      view.getFloat32(p + o + 4, true),
      view.getFloat32(p + o + 8, true),
    ];
    triangles.push([corner(0), corner(12), corner(24)]);
  }
  return triangles;
}

/** Sammelt alle "vertex x y z"-Zeilen und schneidet sie in Dreierpakete; alles andere wird ignoriert. */
function readAscii(text: string): Triangle[] {
  const corners: Vec3[] = [];
  for (const line of text.split("\n")) {
    const [keyword, x, y, z] = line.trim().split(/\s+/);
    if (keyword === "vertex") corners.push([Number(x), Number(y), Number(z)]);
  }
  const triangles: Triangle[] = [];
  for (let i = 0; i + 2 < corners.length; i += 3) triangles.push([corners[i]!, corners[i + 1]!, corners[i + 2]!]);
  return triangles;
}

function parseStl(bytes: Uint8Array): Triangle[] {
  // byteOffset/byteLength mitgeben: ein Uint8Array kann ein Ausschnitt eines größeren Puffers
  // sein, new DataView(bytes.buffer) würde dann an der falschen Stelle lesen.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
  // melden eine falsche Dreieckszahl. Verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
  const count = bytes.length >= HEADER_BYTES ? view.getUint32(80, true) : 0;
  let triangles: Triangle[];
  if (bytes.length >= HEADER_BYTES && bytes.length === HEADER_BYTES + count * TRIANGLE_BYTES) {
    triangles = readBinary(view, count);
  } else {
    const text = new TextDecoder().decode(bytes);
    // Lieber abbrechen als still Müll liefern.
    if (!text.slice(0, 4096).includes("facet")) throw new Error("weder binäres noch ASCII-STL");
    triangles = readAscii(text);
  }
  if (triangles.length === 0) throw new Error("keine Dreiecke enthalten");
  return triangles;
}

/**
 * @param size  halbe Ausdehnung des Ergebnisses: 1.2 heißt, das Modell reicht von -1.2 bis +1.2
 * @param flipZ z spiegeln, falls Exportprogramm und Renderer die Tiefe verschieden herum zählen
 * @param steps Rasterschritte pro Einheit; 1000 = auf drei Nachkommastellen runden
 */
function weld(triangles: Triangle[], size = 1.2, flipZ = true, steps = 1000): Mesh {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const corner of triangles.flat()) {
    corner.forEach((value, k) => {
      lo[k] = Math.min(lo[k]!, value);
      hi[k] = Math.max(hi[k]!, value);
    });
  }
  const mid = lo.map((value, k) => (value + hi[k]!) / 2);
  const maxHalf = Math.max(...lo.map((value, k) => (hi[k]! - value) / 2));
  // Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
  const scale = maxHalf > 0 ? size / maxHalf : 1;
  const sign = [1, 1, flipZ ? -1 : 1];

  // Schlüssel sind die ganzzahligen Rasterkoordinaten. Damit entfällt jeder Float-Vergleich mit
  // Toleranz: zwei Ecken sind genau dann gleich, wenn sie im selben Rasterpunkt landen.
  // "+ 0" macht aus -0 eine 0 (sonst gäbe es die Schlüssel "-0" und "0").
  const mesh: Mesh = { vertices: [], faces: [] };
  const indexByKey = new Map<string, number>();
  for (const triangle of triangles) {
    const face = triangle.map((corner) => {
      const grid = corner.map((value, k) => Math.round((value - mid[k]!) * scale * sign[k]! * steps) + 0);
      const key = grid.join(",");
      let index = indexByKey.get(key);
      if (index === undefined) {
        index = mesh.vertices.length;
        indexByKey.set(key, index);
        mesh.vertices.push(grid.map((g) => g / steps) as Vec3);
      }
      return index;
    });
    mesh.faces.push(face as [number, number, number]);
  }
  return mesh;
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}

// Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
const v: Vec3[] = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 0, 4]];
const tetra: Triangle[] = [
  [v[0]!, v[2]!, v[1]!],
  [v[0]!, v[1]!, v[3]!],
  [v[1]!, v[2]!, v[3]!],
  [v[0]!, v[3]!, v[2]!],
];

const binary = new Uint8Array(HEADER_BYTES + tetra.length * TRIANGLE_BYTES);
binary.set(new TextEncoder().encode("solid sieht aus wie ASCII, ist aber binaer")); // der Header lügt absichtlich
const out = new DataView(binary.buffer);
out.setUint32(80, tetra.length, true);
tetra.forEach((triangle, i) =>
  triangle.flat().forEach((value, j) => out.setFloat32(HEADER_BYTES + i * TRIANGLE_BYTES + 12 + j * 4, value, true)));

const ascii = new TextEncoder().encode(
  "solid demo\n" +
    tetra
      .map((t) => "facet normal 0 0 0\nouter loop\n" + t.map((c) => `vertex ${c.join(" ")}\n`).join("") + "endloop\nendfacet\n")
      .join("") +
    "endsolid demo\n",
);

for (const input of [binary, ascii]) {
  const triangles = parseStl(input);
  check(triangles.length === 4, "vier Dreiecke gelesen");
  const mesh = weld(triangles);
  check(mesh.vertices.length === 4, "12 rohe Ecken werden zu 4");
  check(JSON.stringify(mesh.faces) === "[[0,1,2],[0,2,3],[2,1,3],[0,3,1]]", "Flächen zeigen auf die neuen Indizes");
  // Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
  check(JSON.stringify(mesh.vertices[0]) === "[-0.6,-0.6,1.2]", "zentriert, skaliert, gespiegelt");
  check(Math.max(...mesh.vertices.flat().map(Math.abs)) === 1.2, "größte Ausdehnung = size");
}

let rejected = false;
try {
  parseStl(binary.subarray(0, 100)); // abgeschnittene Datei
} catch {
  rejected = true;
}
check(rejected, "kaputte Datei wird abgelehnt");
console.log("ok");

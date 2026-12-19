/*
 * STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln
 *
 * Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
 *            sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
 *            Mesh: jede Ecke einmal (vs), Dreiecke als Indizes darauf (fs). Dieses Skript liest
 *            beide STL-Varianten, fasst gleiche Ecken zusammen ("verschweißen") und schreibt das
 *            Ergebnis als JS-Modul.
 * Ablauf:    1. Datei als Buffer lesen (nicht als Text).
 *            2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
 *            3. Dreiecke lesen, Normalen überspringen.
 *            4. Bounding-Box bestimmen, Modell zentrieren und auf SIZE skalieren, optional z spiegeln.
 *            5. Ecken runden und über einen Schlüssel auf Indizes abbilden.
 *            6. Als "export default { vs, fs }" schreiben. Ordner-Modus: kaputte Datei melden, weitermachen.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js (Schwesterskript obj2model.js)
 * Braucht:   Node 22, nur node:fs / node:path / node:os
 * Starten:   node stl-lesen-und-vertices-verschweissen.js                      (Demo im Temp-Ordner)
 *            node stl-lesen-und-vertices-verschweissen.js <stl-oder-ordner> <ausgabeordner>
 *            (Meldet Node "require is not defined", steht in der package.json "type": "module";
 *             dann die Datei in .cjs umbenennen.)
 * Geprüft:   ja, am 2026-11-15 mit node stl-lesen-und-vertices-verschweissen.js
 */

// ============================================================================
//  Einstellungen (Stil des Originals: alles Einstellbare steht oben)
// ============================================================================

// Halbe Ausdehnung des fertigen Modells: bei 1.2 reicht es von -1.2 bis +1.2 um den Nullpunkt.
const SIZE = 1.2;

// z spiegeln. Viele Programme exportieren mit "größeres z = näher"; ein Renderer, der durch z
// teilt, sieht es umgekehrt. Ohne Spiegelung schaut man das Modell dann von innen an.
const FLIP_Z = true;

// ============================================================================
//  ab hier nichts mehr eintragen
// ============================================================================

const fs = require("node:fs");
const path = require("node:path");

// Binär: 80 Byte Header, uint32 Dreieckszahl, dann je Dreieck 50 Byte:
// 12 Floats (Normale xyz + 3 Ecken xyz) + 2 Byte Attribut. Alles Little-Endian.
function readBinary(buf, count) {
  const triangles = [];
  for (let i = 0; i < count; i++) {
    const p = 84 + i * 50 + 12; // +12: die Normale überspringen, das Zielformat kennt keine
    const corner = (o) => [buf.readFloatLE(p + o), buf.readFloatLE(p + o + 4), buf.readFloatLE(p + o + 8)];
    triangles.push([corner(0), corner(12), corner(24)]);
  }
  return triangles;
}

// ASCII: solid / facet normal / outer loop / 3x "vertex x y z" / endloop / endfacet / endsolid.
// Es genügt, alle vertex-Zeilen zu sammeln und in Dreierpakete zu schneiden.
function readAscii(text) {
  const corners = [];
  for (const line of text.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "vertex") corners.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
  }
  const triangles = [];
  for (let i = 0; i + 2 < corners.length; i += 3) triangles.push([corners[i], corners[i + 1], corners[i + 2]]);
  return triangles;
}

// buf muss ein Buffer sein (readFileSync OHNE Encoding). Als utf8 gelesen würden ungültige
// Bytefolgen durch U+FFFD ersetzt und die Floats wären zerstört.
function parseStl(buf) {
  // Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
  // melden eine falsche Dreieckszahl. Verlässlich ist nur die Rechnung
  // 80 + 4 + 50 * Anzahl == Dateigröße.
  const count = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
  let triangles;
  if (buf.length >= 84 && buf.length === 84 + count * 50) {
    triangles = readBinary(buf, count);
  } else if (buf.toString("latin1", 0, 4096).includes("facet")) {
    triangles = readAscii(buf.toString("utf8"));
  } else {
    // Lieber abbrechen als still Müll schreiben.
    throw new Error(`weder binäres noch ASCII-STL (${buf.length} Byte, Header meldet ${count} Dreiecke)`);
  }
  if (triangles.length === 0) throw new Error("keine Dreiecke enthalten");
  return triangles;
}

function weld(triangles, size = SIZE, flipZ = FLIP_Z) {
  // Bounding-Box je Achse: Mitte zum Verschieben, halbe Ausdehnung zum Skalieren.
  const mid = [0, 0, 0];
  let maxHalf = 0;
  for (const k of [0, 1, 2]) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const triangle of triangles) {
      for (const corner of triangle) {
        lo = Math.min(lo, corner[k]);
        hi = Math.max(hi, corner[k]);
      }
    }
    mid[k] = (lo + hi) / 2;
    maxHalf = Math.max(maxHalf, (hi - lo) / 2);
  }
  // Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
  const scale = maxHalf > 0 ? size / maxHalf : 1;
  const sign = [1, 1, flipZ ? -1 : 1];

  // Verschweißt wird auf den FERTIGEN, gerundeten Werten. Der String ist als Schlüssel eindeutig
  // (kein Float-Vergleich mit Toleranz nötig) und entspricht genau dem, was in der Datei landet.
  // "+ 0" macht aus -0 eine 0, damit nicht "-0" und "0" als verschiedene Ecken gelten.
  const vs = [];
  const fs_ = [];
  const indexByKey = new Map();
  for (const triangle of triangles) {
    const face = triangle.map((corner) => {
      const [x, y, z] = corner.map((v, k) => Number(((v - mid[k]) * scale * sign[k]).toFixed(3)) + 0);
      const key = `${x},${y},${z}`;
      let index = indexByKey.get(key);
      if (index === undefined) {
        index = vs.length;
        indexByKey.set(key, index);
        vs.push({ x, y, z });
      }
      return index;
    });
    // Hinweis: Durch das Runden können zwei Ecken eines sehr kleinen Dreiecks zusammenfallen.
    // Wen das stört, lässt Flächen mit doppeltem Index hier weg.
    fs_.push(face);
  }
  return { vs, fs: fs_ };
}

// Dateiname -> gültiger JS-Bezeichner, weil der Name als "const <name> = ..." in der Ausgabe steht.
function identifierFrom(file) {
  let name = path
    .basename(file, path.extname(file))
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (/^[0-9]/.test(name)) name = "m" + name; // führende Ziffer ist nicht erlaubt
  return name || "model"; // bliebe nichts übrig, entstünde "const  = {...}"
}

function toModuleSource(name, mesh) {
  return (
    `const ${name} = {\n  vs: [\n` +
    mesh.vs.map((v) => `    {x: ${v.x}, y: ${v.y}, z: ${v.z}},`).join("\n") +
    `\n  ],\n  fs: [\n` +
    mesh.fs.map((f) => `    [${f.join(",")}],`).join("\n") +
    `\n  ]\n};\nexport default ${name};\n`
  );
}

function convertFile(stlFile, outDir) {
  const triangles = parseStl(fs.readFileSync(stlFile)); // ohne Encoding -> Buffer
  const mesh = weld(triangles);
  const name = identifierFrom(stlFile);
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, name + ".js");
  fs.writeFileSync(target, toModuleSource(name, mesh));
  console.log(`${path.basename(stlFile)}: ${triangles.length * 3} rohe Ecken -> ${mesh.vs.length} nach dem Verschweißen`);
  return target;
  // Das Original trägt den Namen danach noch in die Modell-Liste des Renderers ein, damit das
  // neue Modell ohne Handarbeit ladbar ist. Das ist projektspezifisch und fehlt hier.
}

// Einzelne Datei oder ganzer Ordner (nicht rekursiv). Liefert die Zahl der umgewandelten Dateien.
function convert(source, outDir) {
  if (!fs.statSync(source).isDirectory()) {
    convertFile(source, outDir);
    return 1;
  }
  const files = fs.readdirSync(source).filter((n) => n.toLowerCase().endsWith(".stl")).sort();
  let converted = 0;
  for (const file of files) {
    // Eine kaputte Datei darf den Rest des Stapels nicht aufhalten.
    try {
      convertFile(path.join(source, file), outDir);
      converted++;
    } catch (error) {
      console.error(`${file} übersprungen: ${error.message}`);
    }
  }
  console.log(`${converted} von ${files.length} umgewandelt`);
  return converted;
}

// ---- Demo ----
function demo() {
  const assert = require("node:assert/strict");
  const os = require("node:os");

  // Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
  const v = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 0, 4]];
  const triangles = [[v[0], v[2], v[1]], [v[0], v[1], v[3]], [v[1], v[2], v[3]], [v[0], v[3], v[2]]];

  const binary = Buffer.alloc(84 + triangles.length * 50);
  binary.write("solid sieht aus wie ASCII, ist aber binaer"); // der Header lügt absichtlich
  binary.writeUInt32LE(triangles.length, 80);
  triangles.forEach((triangle, i) =>
    triangle.flat().forEach((value, j) => binary.writeFloatLE(value, 84 + i * 50 + 12 + j * 4)));

  const ascii =
    "solid demo\n" +
    triangles
      .map((t) => " facet normal 0 0 0\n  outer loop\n" + t.map((c) => `   vertex ${c.join(" ")}\n`).join("") + "  endloop\n endfacet\n")
      .join("") +
    "endsolid demo\n";

  for (const input of [binary, Buffer.from(ascii)]) {
    const parsed = parseStl(input);
    assert.equal(parsed.length, 4);
    const mesh = weld(parsed, 1.2, true);
    assert.equal(mesh.vs.length, 4);
    assert.deepEqual(mesh.fs, [[0, 1, 2], [0, 2, 3], [2, 1, 3], [0, 3, 1]]);
    // Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
    assert.deepEqual(mesh.vs[0], { x: -0.6, y: -0.6, z: 1.2 });
    assert.equal(Math.max(...mesh.vs.flatMap((p) => [p.x, p.y, p.z].map(Math.abs))), 1.2);
  }
  assert.throws(() => parseStl(Buffer.from("kein stl")));

  // Ordner-Modus mit einer kaputten Datei dazwischen.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stl-demo-"));
  try {
    fs.writeFileSync(path.join(dir, "1 tetra (bin).stl"), binary);
    fs.writeFileSync(path.join(dir, "broken.stl"), binary.subarray(0, 100));
    fs.writeFileSync(path.join(dir, "tetra-ascii.stl"), ascii);
    assert.equal(convert(dir, path.join(dir, "out")), 2);
    const written = fs.readFileSync(path.join(dir, "out", "m1_tetra_bin.js"), "utf8");
    assert.match(written, /^const m1_tetra_bin = \{\n {2}vs: \[\n {4}\{x: -0\.6, y: -0\.6, z: 1\.2\},/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  console.log("ok");
}

if (process.argv.length >= 4) convert(process.argv[2], process.argv[3]);
else demo();

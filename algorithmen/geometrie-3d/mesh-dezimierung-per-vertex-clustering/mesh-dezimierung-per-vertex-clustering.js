/*
 * Mesh verkleinern durch Vertex-Clustering auf einem Gitter
 * Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering ist das einfachste
 *            Verfahren zum Verkleinern: ein Würfelgitter über das Modell legen, alle Eckpunkte in derselben Zelle
 *            zu einem zusammenfassen. Schnell (ein Durchlauf, O(n)), dafür ohne Rücksicht auf Details.
 * Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 *            2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / GRID.
 *            3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
 *            4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
 *            5. Als binäres STL zurückschreiben.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js
 * Braucht:   node (geprüft mit v22), nur node:fs und node:path
 * Starten:   node mesh-dezimierung-per-vertex-clustering.js             (Demo mit erzeugtem Netz)
 *            node mesh-dezimierung-per-vertex-clustering.js modell.stl 64   (schreibt modell_g64.stl daneben)
 * Geprüft:   ja, am 2026-11-15 mit node mesh-dezimierung-per-vertex-clustering.js (Demo) und einem Dateilauf
 *
 * Fallstrick: Die Datei ist CommonJS (require). Steht in einer package.json darüber "type": "module", meldet
 * Node "require is not defined"; dann in .cjs umbenennen.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

/**
 * Binäres STL -> Liste von Dreiecken [[x,y,z],[x,y,z],[x,y,z]]. Alles Little-Endian.
 * Dem Kopf ist nicht zu trauen (manche Programme schreiben eine falsche Anzahl hinein oder beginnen mit "solid"
 * wie eine ASCII-Datei). Verlässlich ist nur die Rechnung 84 + 50 * Anzahl == Dateigröße.
 */
function readBinaryStl(buf) {
  const count = buf.length >= 84 ? buf.readUInt32LE(80) : -1;
  if (buf.length !== 84 + count * 50) {
    throw new Error(`kein gültiges Binär-STL: ${buf.length} Byte, Kopf meldet ${count} Dreiecke`);
  }
  const triangles = [];
  for (let i = 0; i < count; i++) {
    let p = 84 + i * 50 + 12; // +12: die Normale überspringen, geclustert wird über Positionen
    const tri = [];
    for (let c = 0; c < 3; c++, p += 12) {
      tri.push([buf.readFloatLE(p), buf.readFloatLE(p + 4), buf.readFloatLE(p + 8)]);
    }
    triangles.push(tri);
  }
  return triangles;
}

/**
 * Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse.
 * Weil die Zellgröße aus der eigenen Ausdehnung des Netzes kommt, bedeutet grid = 64 bei jedem Modell dasselbe,
 * egal ob die Datei in Millimetern oder Metern vorliegt. Darum vorher NICHT zentrieren oder skalieren.
 * Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
 */
function decimate(triangles, grid) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const tri of triangles) {
    for (const v of tri) {
      for (let k = 0; k < 3; k++) {
        if (v[k] < lo[k]) lo[k] = v[k];
        if (v[k] > hi[k]) hi[k] = v[k];
      }
    }
  }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  if (!(extent > 0)) throw new Error("alle Ecken liegen auf einem Punkt (oder das Netz ist leer)");
  const cellSize = extent / grid;

  // Die Ecke genau am oberen Rand landet in Zelle "grid" statt "grid - 1". Stört nicht, weil die Zellen in einer
  // Map liegen und nicht in einem Array fester Größe.
  const keyOf = (v) =>
    `${Math.floor((v[0] - lo[0]) / cellSize)},${Math.floor((v[1] - lo[1]) / cellSize)},${Math.floor((v[2] - lo[2]) / cellSize)}`;

  // Durchlauf 1: Ecken je Zelle aufsummieren.
  const cells = new Map();
  for (const tri of triangles) {
    for (const v of tri) {
      const key = keyOf(v);
      let cell = cells.get(key);
      if (!cell) cells.set(key, (cell = { x: 0, y: 0, z: 0, n: 0, index: -1 }));
      cell.x += v[0];
      cell.y += v[1];
      cell.z += v[2];
      cell.n++;
    }
  }
  // Stellvertreter ist das MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche,
  // die Zellmitte kann daneben im Leeren sitzen und macht das Modell kantig.
  for (const cell of cells.values()) {
    cell.x /= cell.n;
    cell.y /= cell.n;
    cell.z /= cell.n;
  }

  // Durchlauf 2: Dreiecke neu aufbauen. Fallen zwei Ecken in dieselbe Zelle, ist das Dreieck zu einer Linie
  // oder einem Punkt geschrumpft und entfällt. DAS ist die Verkleinerung.
  const vertices = []; // Stellvertreter in der Reihenfolge, in der sie zuerst gebraucht werden
  const faces = []; // Index-Tripel in vertices
  for (const tri of triangles) {
    const a = cells.get(keyOf(tri[0]));
    const b = cells.get(keyOf(tri[1]));
    const c = cells.get(keyOf(tri[2]));
    if (a === b || b === c || a === c) continue; // Objektidentität: dieselbe Zelle ist dasselbe Map-Objekt
    for (const cell of [a, b, c]) {
      if (cell.index < 0) {
        cell.index = vertices.length;
        vertices.push([cell.x, cell.y, cell.z]);
      }
    }
    faces.push([a.index, b.index, c.index]);
  }
  if (faces.length === 0) throw new Error(`grid = ${grid} ist zu grob: alle Dreiecke sind zusammengefallen`);
  return { vertices, faces, cellSize };
}

/** Buffer.alloc füllt mit Nullen: Normale und Attribut bleiben 0. Die meisten Programme rechnen Normalen selbst. */
function writeBinaryStl(vertices, faces, header) {
  const out = Buffer.alloc(84 + faces.length * 50);
  out.write(header.slice(0, 80), 0, "ascii");
  out.writeUInt32LE(faces.length, 80);
  let p = 84;
  for (const face of faces) {
    p += 12; // Normale
    for (const i of face) {
      out.writeFloatLE(vertices[i][0], p);
      out.writeFloatLE(vertices[i][1], p + 4);
      out.writeFloatLE(vertices[i][2], p + 8);
      p += 12;
    }
    p += 2; // Attribut
  }
  return out;
}

// ---- Dateilauf ----
function runOnFile(file, grid) {
  // Ohne Encoding liefert readFileSync einen Buffer. Als "utf8" gelesen wären die Floats zerstört.
  const triangles = readBinaryStl(fs.readFileSync(file));
  const { vertices, faces, cellSize } = decimate(triangles, grid);
  // Der Gitterwert steht im Dateinamen: der nächste Versuch überschreibt den vorigen nicht, und man sieht der
  // Datei an, wie sie entstand.
  const target = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}_g${grid}.stl`);
  fs.writeFileSync(target, writeBinaryStl(vertices, faces, `vertex clustering grid=${grid}`));
  console.log(`Zellgröße ${cellSize.toFixed(4)}, Dreiecke ${triangles.length} -> ${faces.length}, Vertices ${vertices.length}`);
  console.log(`geschrieben: ${target}`);
}

// ---- Demo ----
/** Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge. */
function makeTestMesh(n, scale) {
  const point = (i, j) => [i * 0.25 * scale, j * 0.25 * scale, ((i * 7 + j * 3) % 5) * 0.1 * scale];
  const triangles = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      triangles.push([point(i, j), point(i + 1, j), point(i + 1, j + 1)]);
      triangles.push([point(i, j), point(i + 1, j + 1), point(i, j + 1)]);
    }
  }
  return triangles;
}

function demo() {
  const mesh = makeTestMesh(40, 1); // 3200 Dreiecke, 41 * 41 = 1681 Eckpunkte, Ausdehnung 10
  const small = decimate(mesh, 8); // Zellgröße 10 / 8 = 1.25
  assert.equal(small.cellSize, 1.25);
  assert.equal(small.vertices.length, 81); // 9 x 9 Zellen (die Ecken am oberen Rand bilden die neunte Reihe)
  assert.equal(small.faces.length, 128);
  for (const [a, b, c] of small.faces) assert.ok(a !== b && b !== c && a !== c); // keine entarteten Dreiecke

  // Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
  const scaled = decimate(makeTestMesh(40, 1024), 8);
  assert.deepEqual(scaled.faces, small.faces);

  // Feineres Gitter -> mehr bleibt übrig.
  assert.ok(decimate(mesh, 20).vertices.length > small.vertices.length);

  // Schreiben und wieder lesen: die Größenrechnung geht auf, die Anzahl stimmt.
  const stl = writeBinaryStl(small.vertices, small.faces, "demo");
  assert.equal(stl.length, 84 + 128 * 50);
  assert.equal(readBinaryStl(stl).length, 128);
  assert.throws(() => readBinaryStl(stl.subarray(0, stl.length - 1)), /kein gültiges/); // abgeschnittene Datei
  assert.throws(() => decimate(mesh, 0.01), /zu grob/);
  console.log(`ok: 3200 -> ${small.faces.length} Dreiecke, 1681 -> ${small.vertices.length} Vertices`);
}

if (process.argv[2]) runOnFile(process.argv[2], Number(process.argv[3] ?? 64));
else demo();

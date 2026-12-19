/*
 * Mesh verkleinern durch Vertex-Clustering auf einem Gitter
 * Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering legt ein
 *            Würfelgitter über das Modell und fasst alle Eckpunkte in derselben Zelle zu einem zusammen.
 *            Diese Fassung arbeitet auf Typed Arrays und DataView und läuft damit auch im Browser.
 * Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck) -> Float32Array, 9 Werte je Dreieck.
 *            2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / grid.
 *            3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
 *            4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
 *            5. Ergebnis ist ein indiziertes Netz (positions + indices), auf Wunsch wieder als STL.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js (JavaScript mit Buffer; siehe die .js-Fassung)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node mesh-dezimierung-per-vertex-clustering.ts
 * Geprüft:   ja, am 2026-11-15 mit node mesh-dezimierung-per-vertex-clustering.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";

/** Indiziertes Netz: jede Ecke einmal in positions (x,y,z hintereinander), Dreiecke als Index-Tripel. */
export interface IndexedMesh {
  positions: Float32Array;
  indices: Uint32Array;
  cellSize: number;
}

/**
 * Binäres STL -> flaches Float32Array mit 9 Werten je Dreieck (drei Ecken, die Normale wird übersprungen).
 * Dem Kopf ist nicht zu trauen; verlässlich ist nur 84 + 50 * Anzahl === Dateigröße.
 */
export function readBinaryStl(bytes: Uint8Array): Float32Array {
  // byteOffset/byteLength mitgeben: ein Uint8Array kann ein Ausschnitt eines größeren ArrayBuffer sein
  // (bei Node-Buffern fast immer). new DataView(bytes.buffer) allein läse dann ab der falschen Stelle.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.byteLength >= 84 ? view.getUint32(80, true) : -1;
  if (bytes.byteLength !== 84 + count * 50) {
    throw new Error(`kein gültiges Binär-STL: ${bytes.byteLength} Byte, Kopf meldet ${count} Dreiecke`);
  }
  const corners = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    const base = 84 + t * 50 + 12;
    // "true" = Little-Endian. DataView liest ohne die Angabe Big-Endian, STL ist immer Little-Endian.
    for (let k = 0; k < 9; k++) corners[t * 9 + k] = view.getFloat32(base + k * 4, true);
  }
  return corners;
}

/**
 * Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse.
 * Die Zellgröße kommt aus der eigenen Ausdehnung des Netzes, darum bedeutet grid = 64 bei jedem Modell dasselbe,
 * egal in welcher Einheit die Datei vorliegt. Vorher NICHT zentrieren oder skalieren.
 * Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
 */
export function decimate(corners: Float32Array, grid: number): IndexedMesh {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < corners.length; i++) {
    const k = i % 3;
    const v = corners[i]!;
    if (v < lo[k]!) lo[k] = v;
    if (v > hi[k]!) hi[k] = v;
  }
  const extent = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  if (!(extent > 0)) throw new Error("alle Ecken liegen auf einem Punkt (oder das Netz ist leer)");
  const cellSize = extent / grid;

  // Durchlauf 1: jede Ecke bekommt die laufende Nummer ihrer Zelle. Summen und Zähler liegen in wachsenden
  // Arrays statt in einem Objekt pro Zelle; bei Millionen Ecken spart das Speicher und GC-Arbeit.
  const cellOfKey = new Map<string, number>();
  const cellOfCorner = new Uint32Array(corners.length / 3);
  const sums: number[] = [];
  const counts: number[] = [];
  for (let c = 0; c < cellOfCorner.length; c++) {
    const x = corners[c * 3]!, y = corners[c * 3 + 1]!, z = corners[c * 3 + 2]!;
    // Die Ecke genau am oberen Rand landet in Zelle "grid" statt "grid - 1"; in einer Map stört das nicht.
    const key = `${Math.floor((x - lo[0]!) / cellSize)},${Math.floor((y - lo[1]!) / cellSize)},${Math.floor((z - lo[2]!) / cellSize)}`;
    let cell = cellOfKey.get(key);
    if (cell === undefined) {
      cell = counts.length;
      cellOfKey.set(key, cell);
      sums.push(0, 0, 0);
      counts.push(0);
    }
    cellOfCorner[c] = cell;
    sums[cell * 3] = sums[cell * 3]! + x;
    sums[cell * 3 + 1] = sums[cell * 3 + 1]! + y;
    sums[cell * 3 + 2] = sums[cell * 3 + 2]! + z;
    counts[cell] = counts[cell]! + 1;
  }

  // Durchlauf 2: Dreiecke neu aufbauen. Zwei Ecken in derselben Zelle -> Dreieck entfällt (das ist die Verkleinerung).
  const vertexOfCell = new Int32Array(counts.length).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  for (let t = 0; t < cellOfCorner.length; t += 3) {
    const a = cellOfCorner[t]!, b = cellOfCorner[t + 1]!, c = cellOfCorner[t + 2]!;
    if (a === b || b === c || a === c) continue;
    for (const cell of [a, b, c]) {
      if (vertexOfCell[cell]! < 0) {
        vertexOfCell[cell] = positions.length / 3;
        // Stellvertreter = MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche.
        const n = counts[cell]!;
        positions.push(sums[cell * 3]! / n, sums[cell * 3 + 1]! / n, sums[cell * 3 + 2]! / n);
      }
      indices.push(vertexOfCell[cell]!);
    }
  }
  if (indices.length === 0) throw new Error(`grid = ${grid} ist zu grob: alle Dreiecke sind zusammengefallen`);
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), cellSize };
}

/** Indiziertes Netz -> binäres STL. Normale und Attribut bleiben 0 (frischer ArrayBuffer ist genullt). */
export function writeBinaryStl(mesh: IndexedMesh, header = ""): Uint8Array {
  const faceCount = mesh.indices.length / 3;
  const bytes = new Uint8Array(84 + faceCount * 50);
  bytes.set(new TextEncoder().encode(header).subarray(0, 80));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, faceCount, true);
  for (let f = 0; f < faceCount; f++) {
    const base = 84 + f * 50 + 12;
    for (let c = 0; c < 3; c++) {
      const v = mesh.indices[f * 3 + c]! * 3;
      for (let k = 0; k < 3; k++) view.setFloat32(base + (c * 3 + k) * 4, mesh.positions[v + k]!, true);
    }
  }
  return bytes;
}

// ---- Demo ----
/** Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge. */
function makeTestMesh(n: number, scale: number): Float32Array {
  const point = (i: number, j: number) => [i * 0.25 * scale, j * 0.25 * scale, ((i * 7 + j * 3) % 5) * 0.1 * scale];
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      out.push(...point(i, j), ...point(i + 1, j), ...point(i + 1, j + 1));
      out.push(...point(i, j), ...point(i + 1, j + 1), ...point(i, j + 1));
    }
  }
  return new Float32Array(out);
}

const mesh = makeTestMesh(40, 1); // 3200 Dreiecke, 1681 Eckpunkte, Ausdehnung 10
const small = decimate(mesh, 8); // Zellgröße 1.25
assert.equal(small.cellSize, 1.25);
assert.equal(small.positions.length / 3, 81); // 9 x 9 Zellen
assert.equal(small.indices.length / 3, 128);
for (let f = 0; f < small.indices.length; f += 3) {
  const [a, b, c] = small.indices.subarray(f, f + 3);
  assert.ok(a !== b && b !== c && a !== c); // keine entarteten Dreiecke
}

// Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
assert.deepEqual(decimate(makeTestMesh(40, 1024), 8).indices, small.indices);
// Feineres Gitter -> mehr bleibt übrig.
assert.ok(decimate(mesh, 20).positions.length > small.positions.length);

// Schreiben und wieder lesen.
const stl = writeBinaryStl(small, "demo");
assert.equal(stl.byteLength, 84 + 128 * 50);
assert.equal(readBinaryStl(stl).length, 128 * 9);
assert.throws(() => readBinaryStl(stl.subarray(0, stl.length - 1)), /kein gültiges/);
// Ausschnitt aus einem größeren Puffer (byteOffset != 0), wie ihn Node-Buffer und fetch-Teilstücke liefern.
const padded = new Uint8Array(stl.length + 7);
padded.set(stl, 7);
assert.deepEqual(readBinaryStl(padded.subarray(7)), readBinaryStl(stl));
console.log(`ok: 3200 -> ${small.indices.length / 3} Dreiecke, 1681 -> ${small.positions.length / 3} Vertices`);

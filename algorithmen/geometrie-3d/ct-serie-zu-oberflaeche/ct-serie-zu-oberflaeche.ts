/*
 * CT-Volumen per Schwellwert in eine STL-Oberfläche wandeln (Kern des Verfahrens, ohne DICOM-Leser)
 * Wozu:      Ein CT ist ein Stapel Graustufenbilder, kein 3D-Modell. Alles, was dichter ist als ein Schwellwert
 *            (z. B. Knochen ab etwa 300 Hounsfield), wird zum Körper, dessen Hülle als Dreiecksnetz in ein STL geht.
 *            Diese Fassung zeigt die drei Rechenschritte auf einem Volumen im Speicher. Das Einlesen der
 *            DICOM-Dateien (Tags, Serienprüfung, Sortierung nach z) steht nur in der Python-Fassung daneben.
 * Ablauf:    1. Volumen = Schichten gleicher Größe mit Rohwerten; Schwelle roh = (HU - Intercept) / Slope.
 *            2. Optional nur die größte zusammenhängende Struktur behalten (Flutfüllung, 6 Nachbarn), damit
 *               Tisch und Kopfstütze wegfallen.
 *            3. Marching Tetrahedra: jede Gitterzelle in 6 Tetraeder teilen, pro Tetraeder die Schnittfläche bilden.
 *            4. Binäres STL erzeugen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/dcm2stl.py (Python, hier nach TypeScript übertragen)
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node ct-serie-zu-oberflaeche.ts
 * Geprüft:   ja, am 2026-11-15 mit node ct-serie-zu-oberflaeche.ts und tsc --noEmit --strict (künstliches Volumen)
 *
 * Grenzen:   Nur CT (kalibrierte Skala), nicht MR. Die Dreiecke sind nicht einheitlich orientiert und tragen
 *            keine Normalen.
 */
import assert from "node:assert/strict";

export interface Volume {
  width: number;
  height: number;
  slices: Float32Array[]; // je Schicht width*height Rohwerte, zeilenweise
  zs: number[]; // z-Position jeder Schicht in mm (aus der Datei, nicht aus dem Index)
  dx: number; // Voxelbreite in mm
  dy: number;
}

/**
 * Setzt alles über der Schwelle, was nicht zur größten Struktur gehört, auf airValue. Ändert das Volumen.
 * airValue ist der Rohwert von Luft (-1000 HU), nicht irgendein sehr negativer Wert: er geht in die Interpolation
 * ein, wenn eine Zelle eine behaltene und eine verworfene Ecke hat.
 */
export function keepLargestComponent(vol: Volume, threshold: number, airValue: number): { parts: number; kept: number } {
  const { width: w, height: h } = vol;
  const nz = vol.slices.length;
  const plane = w * h;
  const label = new Int32Array(plane * nz); // 0 = noch nicht besucht
  const sizes: number[] = [0];
  const stack: number[] = [];
  const value = (i: number) => vol.slices[Math.floor(i / plane)]![i % plane]!;

  for (let start = 0; start < label.length; start++) {
    if (value(start) < threshold || label[start] !== 0) continue;
    const id = sizes.length;
    let count = 0;
    label[start] = id;
    stack.push(start);
    // Flutfüllung mit eigenem Stapel statt Rekursion (die Aufruftiefe reicht für große Strukturen nicht).
    while (stack.length > 0) {
      const i = stack.pop()!;
      count++;
      const x = i % w, y = Math.floor(i / w) % h, k = Math.floor(i / plane);
      const visit = (n: number) => {
        if (label[n] === 0 && value(n) >= threshold) {
          label[n] = id; // beim EINLEGEN markieren, sonst landet ein Voxel mehrfach im Stapel
          stack.push(n);
        }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
      if (k > 0) visit(i - plane);
      if (k < nz - 1) visit(i + plane);
    }
    sizes.push(count);
  }
  if (sizes.length === 1) return { parts: 0, kept: 0 };
  const best = sizes.indexOf(Math.max(...sizes));
  for (let i = 0; i < label.length; i++) {
    if (label[i] !== 0 && label[i] !== best) vol.slices[Math.floor(i / plane)]![i % plane] = airValue;
  }
  return { parts: sizes.length - 1, kept: sizes[best]! };
}

// Jeder Würfel wird in 6 Tetraeder zerlegt, die alle die Raumdiagonale 0-6 teilen. Warum nicht Marching Cubes:
// dort braucht man eine Tabelle mit 256 Fällen, einige davon mehrdeutig (falsch gewählt = Löcher). Ein Tetraeder
// hat nur drei Fälle. Weil alle Würfel dieselbe Diagonale nehmen, passen Nachbarzellen lückenlos zusammen.
// Preis: etwa doppelt so viele Dreiecke.
const CUBE_CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as const;
const TETRAHEDRA = [[0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6], [0, 5, 1, 6]] as const;

type Point = readonly [number, number, number];
const samePoint = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Liefert die Dreiecke flach: 9 Zahlen je Dreieck (drei Ecken x,y,z). */
export function marchingTetrahedra(vol: Volume, threshold: number): number[] {
  const w = vol.width;
  const out: number[] = [];
  const f = new Array<number>(8).fill(0);
  const pts: Point[] = new Array<Point>(8).fill([0, 0, 0]);

  // Punkt auf der Kante i -> o, an dem der Wert genau die Schwelle trifft. Immer von innen nach außen rechnen:
  // so liefert dieselbe Kante in jeder Nachbarzelle bitgleich denselben Punkt, und die Fläche bleibt dicht.
  const cut = (i: number, o: number): Point => {
    const t = f[i]! / (f[i]! - f[o]!);
    const a = pts[i]!, b = pts[o]!;
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
  };
  const emit = (a: Point, b: Point, c: Point) => {
    // Liegt eine Ecke GENAU auf der Schwelle, fallen Schnittpunkte zusammen. Dreiecke ohne Fläche weglassen.
    if (samePoint(a, b) || samePoint(b, c) || samePoint(a, c)) return;
    out.push(...a, ...b, ...c);
  };

  for (let k = 0; k < vol.slices.length - 1; k++) {
    for (let y = 0; y < vol.height - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        let insideCount = 0;
        for (let c = 0; c < 8; c++) {
          const [cx, cy, cz] = CUBE_CORNERS[c]!;
          f[c] = vol.slices[k + cz]![(y + cy) * w + x + cx]! - threshold; // >= 0 heißt "drin"
          if (f[c]! >= 0) insideCount++;
        }
        if (insideCount === 0 || insideCount === 8) continue; // keine Fläche in dieser Zelle (der Normalfall)
        for (let c = 0; c < 8; c++) {
          const [cx, cy, cz] = CUBE_CORNERS[c]!;
          pts[c] = [(x + cx) * vol.dx, (y + cy) * vol.dy, vol.zs[k + cz]!];
        }
        for (const tet of TETRAHEDRA) {
          const inside = tet.filter((i) => f[i]! >= 0);
          const outside = tet.filter((i) => f[i]! < 0);
          if (inside.length === 1) {
            emit(cut(inside[0]!, outside[0]!), cut(inside[0]!, outside[1]!), cut(inside[0]!, outside[2]!));
          } else if (inside.length === 3) {
            emit(cut(inside[0]!, outside[0]!), cut(inside[1]!, outside[0]!), cut(inside[2]!, outside[0]!));
          } else if (inside.length === 2) {
            // zwei drin, zwei draußen: Viereck aus zwei Dreiecken
            const q0 = cut(inside[0]!, outside[0]!), q1 = cut(inside[0]!, outside[1]!);
            const q2 = cut(inside[1]!, outside[1]!), q3 = cut(inside[1]!, outside[0]!);
            emit(q0, q1, q2);
            emit(q0, q2, q3);
          }
        }
      }
    }
  }
  return out;
}

/** Normale und Attribut bleiben 0. Koordinaten werden hier auf float32 gerundet (das Format kennt nichts anderes). */
export function toBinaryStl(triangles: number[]): Uint8Array {
  const count = triangles.length / 9;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, count, true); // true = Little-Endian
  for (let t = 0; t < count; t++) {
    for (let j = 0; j < 9; j++) view.setFloat32(84 + t * 50 + 12 + j * 4, triangles[t * 9 + j]!, true);
  }
  return bytes;
}

// ---- Demo ----
/** Künstlicher "Patient": eine Kugel (Knochen) und darüber eine getrennte Platte (Tisch). Rohwerte wie bei
 *  einem CT mit Intercept -1024: roh = HU + 1024. */
function makeTestVolume(): Volume {
  const width = 24, height = 24, depth = 20;
  const slices: Float32Array[] = [];
  for (let k = 0; k < depth; k++) {
    const s = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d2 = (x - 12) ** 2 + (y - 12) ** 2 + (k - 9) ** 2;
        const table = k === 18 && x >= 4 && x <= 19 && y >= 4 && y <= 19;
        s[y * width + x] = table ? 1500 : Math.max(0, 2000 - 12 * d2);
      }
    }
    slices.push(s);
  }
  return { width, height, slices, zs: slices.map((_, k) => k * 1.5), dx: 1, dy: 1 };
}

/** Geschlossene Fläche: jede Kante gehört zu einer geraden Zahl von Dreiecken (normalerweise genau zwei). */
function isClosed(triangles: number[]): boolean {
  const edges = new Map<string, number>();
  for (let t = 0; t < triangles.length; t += 9) {
    const p = [0, 3, 6].map((o) => triangles.slice(t + o, t + o + 3).join(","));
    for (const [a, b] of [[p[0]!, p[1]!], [p[1]!, p[2]!], [p[2]!, p[0]!]]) {
      const key = a! < b! ? `${a}|${b}` : `${b}|${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return [...edges.values()].every((n) => n % 2 === 0);
}

const intercept = -1024, slope = 1;
const rawFromHu = (hu: number) => (hu - intercept) / slope; // einmal die Schwelle umrechnen statt jedes Voxel
const threshold = rawFromHu(300);
assert.equal(threshold, 1324);

const vol = makeTestVolume();
const withTable = marchingTetrahedra(vol, threshold);
assert.equal(withTable.length / 9, 10680);

assert.deepEqual(keepLargestComponent(vol, threshold, rawFromHu(-1000)), { parts: 2, kept: 1791 });
const triangles = marchingTetrahedra(vol, threshold);
assert.equal(triangles.length / 9, 6336);
assert.ok(isClosed(triangles) && isClosed(withTable));
let zMax = -Infinity;
for (let i = 2; i < triangles.length; i += 3) zMax = Math.max(zMax, triangles[i]!);
assert.ok(zMax < 17 * 1.5); // die Platte bei z = 27 mm ist weg

assert.equal(toBinaryStl(triangles).byteLength, 84 + 50 * 6336);
console.log(`ok: ${triangles.length / 9} Dreiecke (mit Tisch ${withTable.length / 9})`);

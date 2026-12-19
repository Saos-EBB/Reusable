/*
 * Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)
 *
 * Wozu:      Eine Oberfläche als Punktwolke zeichnen (oder Gras, Bäume, Partikel darauf setzen). Rein
 *            zufällige Punkte klumpen und lassen Löcher: das Auge liest Rauschen statt einer Fläche.
 *            Mit Mindestabstand ("Dart Throwing", ergibt eine Poisson-Disk-Verteilung) wirkt die
 *            Fläche gleichmäßig; mit festem Seed sitzen die Punkte bei jedem Laden an derselben Stelle.
 * Ablauf:    1. Fläche jedes Dreiecks ausrechnen und aufsummieren (kumulierte Flächen).
 *            2. Pro Wurf: Dreieck proportional zur Fläche wählen (binäre Suche in den kumulierten Flächen).
 *            3. Gleichverteilten Punkt im Dreieck bestimmen (baryzentrische Gewichte mit Wurzel-Trick).
 *            4. Im Hash-Gitter (Zellgröße = Abstand) die 27 Nachbarzellen absuchen: liegt schon ein Punkt
 *               näher als `spacing` auf derselben Seite der Fläche, wird der Wurf verworfen.
 *            5. Sonst behalten und ins Gitter eintragen. Ende bei Obergrenze der Punkte oder der Würfe.
 * Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (mulberry, scatter), Nutzung src/ct/skull.ts
 *            (dort mit interpolierten Vertex-Normalen; hier genügt die Dreiecks-Normale)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6). Kein three.js: die Funktion nimmt flache Zahlenfelder
 *            und läuft deshalb auch in einem Web Worker (100000 Punkte dauern etwa eine halbe Sekunde).
 * Starten:   node punkte-gleichmaessig-streuen.ts
 * Geprüft:   ja, am 2026-11-15 mit node punkte-gleichmaessig-streuen.ts und tsc --noEmit --strict;
 *            Ausgabezeile stimmt mit der Java-, Python- und C++-Fassung überein
 *
 * Zum Zeichnen (nicht Teil dieser Datei): Das Mesh zusätzlich NUR in den Tiefenpuffer zeichnen
 * (colorWrite aus), dann verdeckt die Vorderwand die Punkte der Rückwand. Punktgröße in Weltmaß im
 * Vertex-Shader berechnen; Farbe je Region als Uniform, dann ist ein Highlight nur ein Uniform-Update.
 * Ausgeführt (mit polygonOffset, Schnitt und mitwanderndem Okkluder) in
 * gamedev/partikel-shader/punktwolke-schnitt-und-tiefen-okkluder; Punktgröße und Licht in
 * gamedev/partikel-shader/runde-punkte-in-weltgroesse.
 */

interface Mesh {
  positions: ArrayLike<number>; // x, y, z je Vertex
  indices: ArrayLike<number>; // drei Vertex-Nummern je Dreieck
}

interface Dot {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number; // Normale der Fläche an dieser Stelle (Länge 1)
  triangle: number;
}

// mulberry32: kleiner Generator mit Seed (siehe Eintrag seed-rng-mulberry32).
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scatter(mesh: Mesh, spacing: number, rand: () => number): Dot[] {
  const { positions: pos, indices } = mesh;
  const triCount = Math.floor(indices.length / 3);
  const cumulative = new Float64Array(triCount); // Fläche aller Dreiecke bis einschließlich t
  const normals = new Float64Array(triCount * 3);
  let area = 0;
  for (let t = 0; t < triCount; t++) {
    const a = indices[t * 3]! * 3, b = indices[t * 3 + 1]! * 3, c = indices[t * 3 + 2]! * 3;
    const ux = pos[b]! - pos[a]!, uy = pos[b + 1]! - pos[a + 1]!, uz = pos[b + 2]! - pos[a + 2]!;
    const vx = pos[c]! - pos[a]!, vy = pos[c + 1]! - pos[a + 1]!, vz = pos[c + 2]! - pos[a + 2]!;
    // Kreuzprodukt: seine Länge ist die doppelte Dreiecksfläche, seine Richtung die Normale.
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
    area += len / 2;
    cumulative[t] = area;
    if (len > 0) { normals[t * 3] = cx / len; normals[t * 3 + 1] = cy / len; normals[t * 3 + 2] = cz / len; }
  }
  if (!(area > 0) || !(spacing > 0)) return []; // auch NaN landet hier

  // Obergrenzen, damit die Schleife sicher endet: Auf eine Fläche passen etwa area / spacing² Punkte;
  // gegen Ende trifft fast jeder Wurf einen belegten Platz, deshalb ist nach 4 Würfen je Platz Schluss.
  const cap = Math.ceil((1.2 * area) / (spacing * spacing)) + 1;
  const maxThrows = cap * 4;

  // Hash-Gitter mit Zellen so breit wie der Abstand: Ein störender Nachbar kann dann nur in der eigenen
  // oder einer der 26 angrenzenden Zellen liegen. Ohne Gitter müsste jeder Wurf gegen ALLE Punkte
  // geprüft werden (quadratisch). Zwei Zellen mit demselben Hash sind harmlos: es werden nur ein paar
  // Punkte zu viel verglichen.
  const grid = new Map<number, number[]>();
  const cellKey = (ix: number, iy: number, iz: number): number =>
    Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791);
  const minDist2 = spacing * spacing; // Quadrate vergleichen spart die Wurzel

  const dots: Dot[] = [];
  for (let i = 0; i < maxThrows && dots.length < cap; i++) {
    // Die Reihenfolge der drei rand()-Aufrufe ist fest: sie zu ändern, verschiebt alle Punkte.
    // Dreieck wählen: große Dreiecke öfter. Erstes t mit cumulative[t] >= target.
    const target = rand() * area;
    let lo = 0, hi = triCount - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! < target) lo = mid + 1; else hi = mid;
    }
    // Punkt im Dreieck. Die WURZEL ist nötig: mit s = rand() würden sich die Punkte an der Ecke a häufen.
    const s = Math.sqrt(rand());
    const q = rand();
    const wa = 1 - s, wb = s * (1 - q), wc = s * q; // drei Gewichte, Summe 1
    const a = indices[lo * 3]! * 3, b = indices[lo * 3 + 1]! * 3, c = indices[lo * 3 + 2]! * 3;
    const x = pos[a]! * wa + pos[b]! * wb + pos[c]! * wc;
    const y = pos[a + 1]! * wa + pos[b + 1]! * wb + pos[c + 1]! * wc;
    const z = pos[a + 2]! * wa + pos[b + 2]! * wb + pos[c + 2]! * wc;
    const nx = normals[lo * 3]!, ny = normals[lo * 3 + 1]!, nz = normals[lo * 3 + 2]!;

    // Math.floor, nicht Abschneiden: bei negativen Koordinaten wären sonst die Zellen um 0 doppelt so breit.
    const ix = Math.floor(x / spacing), iy = Math.floor(y / spacing), iz = Math.floor(z / spacing);
    let free = true;
    for (let dx = -1; dx <= 1 && free; dx++) for (let dy = -1; dy <= 1 && free; dy++) for (let dz = -1; dz <= 1 && free; dz++) {
      for (const j of grid.get(cellKey(ix + dx, iy + dy, iz + dz)) ?? []) {
        const d = dots[j]!;
        const ex = d.x - x, ey = d.y - y, ez = d.z - z;
        // Nur Punkte auf DERSELBEN Seite zählen (Normalen zeigen in dieselbe Halbkugel). Bei einer dünnen
        // Wand lägen Vorder- und Rückseite sonst näher als spacing und eine Seite bliebe fast leer.
        if (ex * ex + ey * ey + ez * ez < minDist2 && d.nx * nx + d.ny * ny + d.nz * nz > 0) { free = false; break; }
      }
    }
    if (!free) continue;

    const key = cellKey(ix, iy, iz);
    const bucket = grid.get(key);
    if (bucket) bucket.push(dots.length); else grid.set(key, [dots.length]);
    dots.push({ x, y, z, nx, ny, nz, triangle: lo });
  }
  return dots;
}

// --- Demo: eine dünne Wand, 2 x 2 groß, Vorderseite bei z = 0, Rückseite bei z = -0.05 ---
const WALL: Mesh = {
  positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, /* Rückseite */ 0, 0, -0.05, 2, 0, -0.05, 2, 2, -0.05, 0, 2, -0.05],
  // Umlaufsinn bestimmt die Normale: vorne gegen den Uhrzeigersinn (+z), hinten andersherum (-z).
  indices: [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6],
};
const SPACING = 0.2;

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

const dots = scatter(WALL, SPACING, makeRng(42));
const front = dots.filter((d) => d.nz > 0).length;
// Ganzzahlige Prüfsumme (auf Tausendstel), damit sich die Sprachfassungen vergleichen lassen.
const checksum = dots.reduce((sum, d) => sum + Math.floor(d.x * 1000) + Math.floor(d.y * 1000), 0);
console.log(`dots=${dots.length} front=${front} back=${dots.length - front} checksum=${checksum}`);

let closestSameSide = Infinity;
let closestOtherSide = Infinity;
for (let i = 0; i < dots.length; i++) for (let j = i + 1; j < dots.length; j++) {
  const a = dots[i]!, b = dots[j]!;
  const dist = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
  if (a.nz * b.nz > 0) closestSameSide = Math.min(closestSameSide, dist);
  else closestOtherSide = Math.min(closestOtherSide, dist);
}
check(closestSameSide >= SPACING, 'Mindestabstand auf derselben Seite eingehalten');
check(closestOtherSide < SPACING, 'Vorder- und Rückseite behindern sich nicht');
// 4 Flächeneinheiten je Seite: bei Abstand 0.2 passen grob 60 bis 100 Punkte auf jede.
check(front > 50 && dots.length - front > 50 && dots.length <= Math.ceil((1.2 * 8) / 0.04) + 1, 'plausible Anzahl');
check(dots.every((d) => d.x >= 0 && d.x <= 2 && d.y >= 0 && d.y <= 2), 'alle Punkte liegen auf der Fläche');

const again = scatter(WALL, SPACING, makeRng(42));
check(again.length === dots.length && again.every((d, i) => d.x === dots[i]!.x && d.y === dots[i]!.y), 'gleicher Seed, gleiche Punkte');
check(scatter(WALL, SPACING, makeRng(43))[0]!.x !== dots[0]!.x, 'anderer Seed, andere Punkte');
check(scatter({ positions: [0, 0, 0, 1, 0, 0, 2, 0, 0], indices: [0, 1, 2] }, SPACING, makeRng(1)).length === 0, 'entartetes Dreieck: nichts');
console.log('ok');

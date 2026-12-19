/*
 * Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos²
 *
 * Wozu:      Ein Modell ist in Regionen eingeteilt (Teile eines Bausatzes, Länder auf einem Globus, Zonen
 *            eines Körpers). Die Grenzen sollen sichtbar "gesteckt" aussehen: eine weiche Rille, die genau
 *            der Grenze folgt, egal wie krumm sie verläuft. Dazu braucht jeder Eckpunkt seinen Abstand zur
 *            nächsten Grenze, gemessen ÜBER die Fläche (nicht durch den Raum, nicht auf einem Raster).
 * Ablauf:    1. Nachbarliste je Eckpunkt aus den Dreiecken (Kanten des Netzes).
 *            2. Saat: jeder Eckpunkt, der einen Nachbarn mit anderer Region hat, bekommt Abstand 0.
 *            3. Breitensuche von allen Saaten zugleich (multi-source BFS), nur innerhalb der eigenen Region
 *               und nur bis `width` Kanten: Abstand in Kanten, O(Ecken + Kanten).
 *            4. Eckpunkte mit Abstand <= width entlang der negativen Normale eindrücken:
 *               Tiefe * cos²(d / (width + 1) * π/2). Am Rand voll, nach innen weich auslaufend, ohne Knick.
 *            5. Der Abstand bleibt als Wert je Eckpunkt erhalten (z. B. für Fugen ohne Punkte oder hellere Kanten).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (seams; dort auf three.js-BufferGeometry, hier flache Zahlenfelder)
 * Braucht:   nichts (Node 22). Kein three.js, läuft auch im Worker.
 * Starten:   node rillen-an-regionsgrenzen-mesh-bfs.ts
 * Geprüft:   ja, am 2026-12-02 mit node rillen-an-regionsgrenzen-mesh-bfs.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung
 *
 * Abstand in Kanten statt in Metern: bei gleichmäßigem Netz (Ikosaeder-Kugel, remeshte Fläche) ist das
 * gut genug und braucht keine Prioritätswarteschlange. Bei sehr ungleichen Kantenlängen Dijkstra nehmen.
 * Das Netz muss verschweißt sein (gemeinsame Ecken), sonst kennt die BFS keine Nachbarn über Dreiecke hinweg.
 */

export interface RegionMesh {
  positions: Float64Array; // x, y, z je Eckpunkt (wird verändert)
  indices: ArrayLike<number>;
  region: ArrayLike<number>; // Region je Eckpunkt
}

/** Flächengewichtete Eckpunkt-Normalen (Summe der Dreiecks-Kreuzprodukte, dann normiert). */
export function vertexNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float64Array {
  const n = new Float64Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3, b = indices[t + 1]! * 3, c = indices[t + 2]! * 3;
    const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    for (const i of [a, b, c]) { n[i] = n[i]! + cx; n[i + 1] = n[i + 1]! + cy; n[i + 2] = n[i + 2]! + cz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1;
    n[i] = n[i]! / len; n[i + 1] = n[i + 1]! / len; n[i + 2] = n[i + 2]! / len;
  }
  return n;
}

/** Abstand jedes Eckpunkts zur nächsten Regionsgrenze in Kanten; Infinity = weiter als `width`. */
export function borderDistance(mesh: RegionMesh, width: number): Float64Array {
  const count = mesh.positions.length / 3;
  const adj: number[][] = Array.from({ length: count }, () => []);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t]!, b = mesh.indices[t + 1]!, c = mesh.indices[t + 2]!;
    adj[a]!.push(b, c); adj[b]!.push(a, c); adj[c]!.push(a, b); // Doppelte stören nicht
  }
  const dist = new Float64Array(count).fill(Infinity);
  const queue: number[] = [];
  for (let a = 0; a < count; a++) {
    if (adj[a]!.some((b) => mesh.region[b] !== mesh.region[a])) { dist[a] = 0; queue.push(a); }
  }
  // Array als Warteschlange mit Lesezeiger: shift() wäre O(n) je Aufruf.
  for (let head = 0; head < queue.length; head++) {
    const a = queue[head]!;
    if (dist[a]! >= width) continue;
    for (const b of adj[a]!) {
      // Nur in der eigenen Region weiter: jede Seite der Grenze bekommt ihre eigene Rillenhälfte.
      if (mesh.region[b] === mesh.region[a] && dist[b]! > dist[a]! + 1) { dist[b] = dist[a]! + 1; queue.push(b); }
    }
  }
  return dist;
}

/** Rillen eindrücken; liefert den Abstand je Eckpunkt. */
export function carveSeams(mesh: RegionMesh, depth: number, width: number): Float64Array {
  const dist = borderDistance(mesh, width);
  const nrm = vertexNormals(mesh.positions, mesh.indices); // Normalen VOR dem Eindrücken
  const p = mesh.positions;
  for (let i = 0; i < dist.length; i++) {
    if (!(dist[i]! <= width)) continue;
    const s = depth * Math.cos(((dist[i]! / (width + 1)) * Math.PI) / 2) ** 2;
    p[i * 3] = p[i * 3]! - nrm[i * 3]! * s;
    p[i * 3 + 1] = p[i * 3 + 1]! - nrm[i * 3 + 1]! * s;
    p[i * 3 + 2] = p[i * 3 + 2]! - nrm[i * 3 + 2]! * s;
  }
  return dist;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// Ebene aus N x N Eckpunkten (Normale +z). Region: drei Streifen, die Grenze dazwischen verläuft schräg.
const N = 24;
const positions = new Float64Array(N * N * 3), region = new Int32Array(N * N), indices: number[] = [];
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  const i = y * N + x;
  positions.set([x, y, 0], i * 3);
  region[i] = x + y / 2 < 9 ? 0 : x + y / 2 < 20 ? 1 : 2;
}
for (let y = 0; y < N - 1; y++) for (let x = 0; x < N - 1; x++) {
  const i = y * N + x;
  indices.push(i, i + 1, i + N + 1, i, i + N + 1, i + N); // gegen den Uhrzeigersinn: Normale +z
}
const WIDTH = 3, DEPTH = 1;
const dist = carveSeams({ positions, indices, region }, DEPTH, WIDTH);

const shades = '@%#*+=-:. ';
for (let y = 0; y < N; y += 2) {
  let row = '';
  for (let x = 0; x < N; x++) { const z = positions[(y * N + x) * 3 + 2]!; row += shades[Math.min(9, Math.floor((z + DEPTH) * 9.99))]; }
  console.log(row);
}

let seeds = 0, touched = 0;
for (let i = 0; i < N * N; i++) {
  const z = positions[i * 3 + 2]!;
  if (dist[i] === 0) { seeds++; check(Math.abs(z + DEPTH) < 1e-12, 'an der Grenze volle Tiefe'); }
  if (dist[i]! > WIDTH) check(z === 0, 'außerhalb der Breite unverändert');
  if (z !== 0) touched++;
}
// Profil: Abstand 0..3 ergibt Tiefen 1, cos²(π/8), cos²(π/4), cos²(3π/8), danach 0. Streng fallend.
const profile = [0, 1, 2, 3].map((d) => Math.cos(((d / (WIDTH + 1)) * Math.PI) / 2) ** 2);
const perDistance = [0, 0, 0, 0];
for (let i = 0; i < N * N; i++) {
  const d = dist[i]!;
  if (d <= WIDTH) { perDistance[d]!++; check(Math.abs(-positions[i * 3 + 2]! - profile[d]!) < 1e-12, 'cos²-Profil'); }
}
check(perDistance.every((c) => c > 0) && profile[0]! > profile[1]! && profile[2]! > profile[3]!, 'alle Abstände kommen vor, weich auslaufend');
// Jede Seite hat ihre eigene Rillenhälfte: Saaten in beiden Regionen einer Grenze.
const seedRegions = new Set<number>();
for (let i = 0; i < N * N; i++) if (dist[i] === 0) seedRegions.add(region[i]!);
check(seedRegions.size === 3, 'Saaten in allen Regionen');
console.log(`seeds=${seeds} touched=${touched} perDistance=${perDistance.join(',')}`);
console.log('ok');

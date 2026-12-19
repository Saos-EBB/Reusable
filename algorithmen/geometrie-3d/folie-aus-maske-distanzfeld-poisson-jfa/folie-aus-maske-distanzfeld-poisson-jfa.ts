/*
 * Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe und Nähte per Jump Flooding
 *
 * Wozu:      Ein Umriss (Buchstabe, Logo, Fläche) soll aussehen wie eine aufgeblasene Folie: in der Mitte
 *            gewölbt, am Rand verschweißt, mit Falten, die von der Naht nach innen laufen. Daraus wird
 *            eine Höhen- und eine Faltentextur für einen Shader. Drei klassische Rasterverfahren reichen.
 * Ablauf:    1. Exaktes euklidisches Distanzfeld (Felzenszwalb/Huttenlocher, zwei 1D-Durchläufe über
 *               untere Parabel-Hüllen, O(n)). Damit wird die Maske um `grow` Pixel verbreitert: die Schweißnaht.
 *            2. Höhe der Membran: Poisson-Gleichung Δh = -1 in der Maske, h = 0 außerhalb. Gelöst mit
 *               Gauß-Seidel plus Überrelaxation (SOR, omega 1.88): ein paar hundert Durchläufe statt tausender.
 *            3. Nächster Randpunkt je Pixel per Jump Flooding (JFA): Randpixel sind Saat, dann Schritte
 *               N/2, N/4 … 1, je Schritt die 8 Nachbarn im Abstand des Schritts fragen. O(n log n), fast exakt.
 *            4. Falten: jedes Pixel liest Rauschen AN SEINEM Randpunkt. Damit ist der Wert entlang der Linie
 *               Rand → innen konstant, und es entstehen Streifen, die senkrecht von der Naht weglaufen.
 * Herkunft:  eigenes Projekt (privat): src/intro/balloon-field.worker.ts (Aufruf: src/intro/balloon-loader.ts, dort im
 *            Web Worker und mit einer Glyphenmaske je Buchstabe aus einem Canvas)
 * Braucht:   nichts (Node 22). Keine DOM-Abhängigkeit: läuft unverändert in einem Web Worker.
 * Starten:   node folie-aus-maske-distanzfeld-poisson-jfa.ts
 * Geprüft:   ja, am 2026-12-02 mit node folie-aus-maske-distanzfeld-poisson-jfa.ts (Node 22.23, Typen
 *            abgestreift) und tsc --noEmit --strict; Ausgabe stimmt mit der Python-Fassung überein
 *
 * Grenze: JFA ist nicht immer exakt (selten ein Pixel daneben, bei sehr schmalen Formen). Für Falten egal;
 * wer exakte Randpunkte braucht, nimmt einen zweiten JFA-Lauf mit Schritt 1 ("JFA+1") oder Brute Force.
 */

const INF = 1e20;

// --- 1. Distanzfeld (Felzenszwalb) ---------------------------------------------------------------------
// f: Kosten je Stelle (0 = Saat, INF = keine). d bekommt min_q' ((q - q')² + f[q']).
// v: Stellen der Parabeln in der unteren Hülle, z: Grenzen zwischen ihnen. Puffer kommen von außen,
// damit die Zeilen- und Spaltendurchläufe nichts neu anlegen.
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s: number;
    // Schnittpunkt der neuen Parabel mit der obersten der Hülle; liegt er links von deren Beginn,
    // ist die oberste ganz verdeckt und fliegt raus.
    for (;;) {
      const r = v[k]!;
      s = (f[q]! + q * q - (f[r]! + r * r)) / (2 * q - 2 * r);
      if (s > z[k]! || k === 0) break;
      k--;
    }
    if (s <= z[k]!) { // k === 0 und trotzdem verdeckt: die neue Parabel ersetzt die erste
      v[0] = q; z[0] = -INF; z[1] = INF; continue;
    }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const r = v[k]!;
    d[q] = (q - r) * (q - r) + f[r]!;
  }
}

/** Quadrierter Abstand jedes Pixels zum nächsten Saat-Pixel (seed[i] = 1). Erst Spalten, dann Zeilen. */
export function distanceSquared(seed: Uint8Array, W: number, H: number): Float64Array {
  const grid = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = seed[i] ? 0 : INF;
  const m = Math.max(W, H);
  const f = new Float64Array(m), d = new Float64Array(m), v = new Int32Array(m), z = new Float64Array(m + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = grid[y * W + x]!;
    edt1d(f, H, d, v, z);
    for (let y = 0; y < H; y++) grid[y * W + x] = d[y]!;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = grid[y * W + x]!;
    edt1d(f, W, d, v, z);
    for (let x = 0; x < W; x++) grid[y * W + x] = d[x]!;
  }
  return grid;
}

/** Maske um `grow` Pixel verbreitern (runde Ecken, nicht quadratisch wie bei einem Box-Filter). */
export function dilate(mask: Uint8Array, W: number, H: number, grow: number): Uint8Array {
  const d = distanceSquared(mask, W, H);
  const out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = d[i]! <= grow * grow ? 1 : 0;
  return out;
}

// --- 2. Poisson-Höhe per SOR ---------------------------------------------------------------------------
/** Löst Δh = -1 in der Maske (Rand und Außen bleiben 0) und normiert auf Maximum 1. */
export function poissonHeight(mask: Uint8Array, W: number, H: number, sweeps: number, omega = 1.88): Float32Array {
  const h = new Float32Array(W * H);
  for (let it = 0; it < sweeps; it++) {
    // Der äußerste Bildrand wird nie angefasst: dort gilt h = 0, auch wenn die Maske bis an den Rand geht.
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!mask[i]) continue;
        // Gauß-Seidel-Wert (Mittel der Nachbarn + Quelle/4), omega > 1 schießt bewusst darüber hinaus.
        const gs = (h[i - 1]! + h[i + 1]! + h[i - W]! + h[i + W]! + 1) / 4;
        h[i] = h[i]! + omega * (gs - h[i]!);
      }
    }
  }
  let top = 0;
  for (let i = 0; i < W * H; i++) if (h[i]! > top) top = h[i]!;
  if (top > 0) for (let i = 0; i < W * H; i++) h[i] = h[i]! / top;
  return h;
}

// --- 3. Nächster Randpunkt per Jump Flooding -----------------------------------------------------------
/** Randpixel: in der Maske, aber mindestens ein 4-Nachbar außerhalb (oder am Bildrand). */
function isRim(mask: Uint8Array, W: number, H: number, x: number, y: number): boolean {
  const i = y * W + x;
  if (!mask[i]) return false;
  if (x === 0 || y === 0 || x === W - 1 || y === H - 1) return true;
  return !(mask[i - 1] && mask[i + 1] && mask[i - W] && mask[i + W]);
}

/** Für jedes Maskenpixel die Koordinate seines (fast) nächsten Randpixels; -1 außerhalb der Maske. */
export function nearestRim(mask: Uint8Array, W: number, H: number): { rx: Int32Array; ry: Int32Array } {
  const rx = new Int32Array(W * H).fill(-1), ry = new Int32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (isRim(mask, W, H, x, y)) { rx[y * W + x] = x; ry[y * W + x] = y; }
  }
  let step = 1;
  while (step * 2 < Math.max(W, H)) step *= 2; // erster Schritt: halbe Bildgröße (aufgerundet auf 2^k)
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const;
  for (; step >= 1; step >>= 1) {
    // In place (Quelle macht es auch so): Werte aus diesem Durchlauf dürfen schon weitergereicht werden,
    // das beschleunigt eher, als dass es schadet.
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      let bx = rx[i]!, by = ry[i]!;
      let best = bx < 0 ? Infinity : (bx - x) ** 2 + (by - y) ** 2;
      for (const [dx, dy] of dirs) {
        const a = x + dx * step, b = y + dy * step;
        if (a < 0 || b < 0 || a >= W || b >= H) continue;
        const o = b * W + a;
        if (rx[o]! < 0) continue;
        const dist = (rx[o]! - x) ** 2 + (ry[o]! - y) ** 2;
        if (dist < best) { best = dist; bx = rx[o]!; by = ry[o]!; }
      }
      rx[i] = bx; ry[i] = by;
    }
  }
  return { rx, ry };
}

// --- 4. Falten: Rauschen am Randpunkt lesen ------------------------------------------------------------
function hash(i: number, salt: number): number {
  const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return v - Math.floor(v);
}
function valueNoise(x: number, y: number): number {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j;
  const u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
  const h = (a: number, b: number): number => hash(a * 57 + b * 131, 9);
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}

/** 0..1 je Maskenpixel: schmale Grate (1 - |2a-1|) aus feinem Rauschen, gewichtet mit grobem Rauschen. */
export function creases(mask: Uint8Array, W: number, H: number, rim: { rx: Int32Array; ry: Int32Array }, scale = 1): Float32Array {
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const x = rim.rx[i]!, y = rim.ry[i]!;
    if (!mask[i] || x < 0) continue;
    const a = valueNoise((x * 0.13) / scale, (y * 0.13) / scale);
    const b = valueNoise((x * 0.045) / scale + 3, (y * 0.045) / scale);
    out[i] = (1 - Math.abs(2 * a - 1)) * (0.35 + 0.65 * b);
  }
  return out;
}

/** Alles zusammen: Glyphenmaske rein, Höhe und Falten raus (je 0..1). */
export function foilFromMask(glyph: Uint8Array, W: number, H: number, grow: number, sweeps: number) {
  const mask = dilate(glyph, W, H, grow);
  const height = poissonHeight(mask, W, H, sweeps);
  const rim = nearestRim(mask, W, H);
  return { mask, height, rim, crease: creases(mask, W, H, rim) };
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// Ein "L" als Glyphe, 48 x 32 Pixel.
const W = 48, H = 32;
const glyph = new Uint8Array(W * H);
for (let y = 6; y < 26; y++) for (let x = 8; x < 16; x++) glyph[y * W + x] = 1;
for (let y = 18; y < 26; y++) for (let x = 8; x < 38; x++) glyph[y * W + x] = 1;

const foil = foilFromMask(glyph, W, H, 2, 300);
const shades = ' .:-=+*#%@';
for (let y = 0; y < H; y += 2) {
  let row = '';
  for (let x = 0; x < W; x++) row += foil.mask[y * W + x] ? shades[Math.min(9, Math.floor(foil.height[y * W + x]! * 9.99))] : ' ';
  console.log(row.trimEnd());
}

// EDT gegen Brute Force auf zufälliger Maske (fester Seed, damit Python dieselbe Maske baut).
let seed = 7;
const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647; // Park-Miller, bleibt unter 2^53
const RW = 23, RH = 17;
const pts = new Uint8Array(RW * RH);
for (let i = 0; i < RW * RH; i++) pts[i] = rnd() < 0.04 ? 1 : 0;
pts[5] = 1; // mindestens eine Saat
const edt = distanceSquared(pts, RW, RH);
let edtOk = true;
for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) {
  let best = Infinity;
  for (let i = 0; i < RW * RH; i++) if (pts[i]) best = Math.min(best, (i % RW - x) ** 2 + (Math.floor(i / RW) - y) ** 2);
  if (edt[y * RW + x] !== best) edtOk = false;
}
check(edtOk, 'Distanzfeld exakt wie Brute Force');

// JFA gegen Brute Force: Abstand zum gefundenen Randpunkt vs. echter kleinster Abstand.
let exact = 0, inside = 0, worst = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const i = y * W + x;
  if (!foil.mask[i]) continue;
  inside++;
  let best = Infinity;
  for (let b = 0; b < H; b++) for (let a = 0; a < W; a++) if (isRim(foil.mask, W, H, a, b)) best = Math.min(best, (a - x) ** 2 + (b - y) ** 2);
  const got = (foil.rim.rx[i]! - x) ** 2 + (foil.rim.ry[i]! - y) ** 2;
  if (got === best) exact++;
  worst = Math.max(worst, Math.sqrt(got) - Math.sqrt(best));
}
check(exact / inside > 0.98 && worst < 1.5, 'Jump Flooding fast exakt');

// Poisson: außen 0, innen > 0, das Maximum liegt in der Ecke des L (dort ist die Form am breitesten).
let peak = 0;
for (let i = 1; i < W * H; i++) if (foil.height[i]! > foil.height[peak]!) peak = i;
check(foil.height[0] === 0 && foil.height[peak] === 1, 'Höhe normiert, außen 0');
check(peak % W < 20 && Math.floor(peak / W) > 14, 'höchste Stelle in der Ecke des L');
let creaseSum = 0;
for (let i = 0; i < W * H; i++) creaseSum += foil.crease[i]!;
check(creaseSum > 0, 'Falten vorhanden');
console.log(`inside=${inside} jfaExact=${exact} peak=${peak % W},${Math.floor(peak / W)} creaseSum=${creaseSum.toFixed(2)}`);
console.log('ok');

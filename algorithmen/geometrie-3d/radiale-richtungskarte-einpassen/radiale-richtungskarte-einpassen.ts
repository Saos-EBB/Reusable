/*
 * Ein Modell in einen Hohlraum einpassen: radiale Richtungskarte (Radius je Richtung), bilinear mit Azimut-Wrap
 *
 * Wozu:      Ein Modell (Inhalt) soll in eine Hülle (Hohlraum, Gehäuse, Schale) passen, die eine andere Form hat:
 *            überall nah an der Wand, aber nie hindurch. Statt aufwendiger Kollision beschreibt man beide Formen
 *            als "wie weit reicht sie in jede Richtung" um einen Mittelpunkt und skaliert je Richtung.
 * Ablauf:    1. Karte: Raster über Polarwinkel θ (von +y, NT Zeilen) und Azimut φ (NP Spalten, läuft im Kreis).
 *            2. Karte aus Punkten bauen: je Zelle der weiteste Punkt (Inhalt) bzw. der nächste (Hülle). Leere
 *               Zellen aus den Nachbarn füllen (wiederholen, bis keine Löcher mehr), dann ein paar Mal glätten;
 *               die Hüllen-Karte darf dabei nur sinken, sonst schätzt sie die Wand an Dellen zu weit.
 *            3. Nachschlagen bilinear: θ wird am Pol geklemmt, φ läuft über die Naht (letzte Spalte neben der ersten).
 *            4. Einpassen je Punkt: voll = Wand(d) * Rand / Inhalt(d). Nicht voll verzerren, sonst blasen sich
 *               Lücken im Inhalt zu Beulen auf: gemeinsamer Median-Faktor plus ein Teil (warp) des Rests,
 *               und nie über `voll` hinaus.
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (radius, kitRadius, makeFit; dort ein prozedurales Modell in den
 *            Hohlraum eines Scans, dessen Karte offline erzeugt wurde. Hier werden beide Karten gleich gebaut.)
 * Braucht:   nichts (Node 22)
 * Starten:   node radiale-richtungskarte-einpassen.ts
 * Geprüft:   ja, am 2026-12-02 mit node radiale-richtungskarte-einpassen.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung
 *
 * Grenze: funktioniert für sternförmige Formen (vom Mittelpunkt aus sieht man jede Stelle der Oberfläche).
 * Überhänge und Taschen kennt eine Radius-Karte nicht. Mit beiden Karten als 'outer' (wie in der Quelle)
 * ragt der Inhalt in der Demo trotz margin 0.96 um 1,4 % durch die Wand; die Gegenprobe zeigt das.
 */

export type Vec3 = [number, number, number];

export interface RadialMap { nt: number; np: number; r: Float64Array }

/** Kontinuierliche Zellkoordinate einer Richtung (Einheitsvektor). Zellmitten liegen auf ganzen Zahlen. */
function cellOf(m: RadialMap, d: Vec3): [number, number] {
  const t = (Math.acos(Math.min(Math.max(d[1], -1), 1)) / Math.PI) * m.nt - 0.5;
  const p = ((((Math.atan2(d[0], d[2]) / (Math.PI * 2)) % 1) + 1) % 1) * m.np;
  return [t, p];
}

/** Radius in Richtung d, bilinear; φ läuft über die Naht, θ wird geklemmt. */
export function radiusAt(m: RadialMap, d: Vec3): number {
  const [t, p] = cellOf(m, d);
  const t0 = Math.min(Math.max(Math.floor(t), 0), m.nt - 1), t1 = Math.min(t0 + 1, m.nt - 1);
  const ft = Math.min(Math.max(t - t0, 0), 1);
  const p0 = Math.floor(p) % m.np, p1 = (p0 + 1) % m.np, fp = p - Math.floor(p);
  const at = (a: number, b: number): number => m.r[a * m.np + b]!;
  return (at(t0, p0) * (1 - fp) + at(t0, p1) * fp) * (1 - ft) + (at(t1, p0) * (1 - fp) + at(t1, p1) * fp) * ft;
}

/**
 * Karte aus einer Punktwolke um `c`: Löcher füllen, `smooth` Mal glätten.
 * kind 'outer' (für den Inhalt): weitester Punkt je Zelle, frei geglättet.
 * kind 'inner' (für die Hülle): nächster Punkt je Zelle, Glätten darf nur absenken. So unterschätzt die
 * Karte die Wand eher, und der Inhalt bleibt drinnen (in der Quelle beide 'outer': bis gut 1 % durch die Wand).
 */
export function buildRadialMap(points: Vec3[], c: Vec3, nt: number, np: number, kind: 'outer' | 'inner', smooth = 3): RadialMap {
  const inner = kind === 'inner';
  const m: RadialMap = { nt, np, r: new Float64Array(nt * np).fill(NaN) };
  for (const q of points) {
    const v: Vec3 = [q[0] - c[0], q[1] - c[1], q[2] - c[2]];
    const len = Math.hypot(...v);
    if (len === 0) continue;
    const [t, p] = cellOf(m, [v[0] / len, v[1] / len, v[2] / len]);
    const k = Math.min(Math.max(Math.round(t), 0), nt - 1) * np + (Math.round(p) % np);
    // NaN-sicher: "nicht größer-gleich" bzw. "nicht kleiner-gleich" trifft auch leere Zellen
    if (inner ? !(m.r[k]! <= len) : !(m.r[k]! >= len)) m.r[k] = len;
  }
  const at = (t: number, p: number): number => m.r[Math.min(Math.max(t, 0), nt - 1) * np + ((p + np) % np)]!;
  for (let pass = 0; pass < nt + np; pass++) { // jede Runde füllt einen Ring um die bekannten Zellen
    let holes = 0;
    const next = m.r.slice();
    for (let t = 0; t < nt; t++) for (let p = 0; p < np; p++) {
      if (!Number.isNaN(m.r[t * np + p]!)) continue;
      holes++;
      const n = [at(t - 1, p), at(t + 1, p), at(t, p - 1), at(t, p + 1)].filter((x) => !Number.isNaN(x));
      if (n.length) next[t * np + p] = n.reduce((a, b) => a + b) / n.length;
    }
    m.r.set(next);
    if (!holes) break;
  }
  if (m.r.some(Number.isNaN)) throw new Error('keine Punkte: Karte bleibt leer');
  for (let pass = 0; pass < smooth; pass++) {
    const next = m.r.slice();
    for (let t = 0; t < nt; t++) for (let p = 0; p < np; p++) {
      const avg = (at(t, p) * 4 + at(t - 1, p) + at(t + 1, p) + at(t, p - 1) + at(t, p + 1)) / 8;
      next[t * np + p] = inner ? Math.min(at(t, p), avg) : avg;
    }
    m.r.set(next);
  }
  return m;
}

/** Abbildung Inhalt → Hülle. Liefert den neuen Punkt und den lokalen Faktor (z. B. für Radien von Kugeln). */
export function makeFit(content: RadialMap, contentCenter: Vec3, shell: RadialMap, shellCenter: Vec3, margin = 0.96, warp = 0.5) {
  const ratios = Array.from(content.r, (k, i) => (shell.r[i]! * margin) / k).sort((a, b) => a - b);
  const median = ratios[ratios.length >> 1]!; // gleiche Rasterung beider Karten vorausgesetzt
  return (q: Vec3): { p: Vec3; s: number } => {
    const v: Vec3 = [q[0] - contentCenter[0], q[1] - contentCenter[1], q[2] - contentCenter[2]];
    const len = Math.hypot(...v) || 1e-6;
    const d: Vec3 = [v[0] / len, v[1] / len, v[2] / len];
    const full = (radiusAt(shell, d) * margin) / radiusAt(content, d);
    const s = Math.min(full, median * Math.pow(full / median, warp));
    return { p: [shellCenter[0] + d[0] * len * s, shellCenter[1] + d[1] * len * s, shellCenter[2] + d[2] * len * s], s };
  };
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// Gleichmäßige Richtungen ohne Zufall (Fibonacci-Kugel).
function directions(n: number): Vec3[] {
  const out: Vec3[] = [], golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * golden;
    out.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return out;
}
const dirs = directions(4000);
// Hülle: Ellipsoid mit einer Delle oben, Mittelpunkt verschoben. Inhalt: kleine Kugel mit zwei Ausbuchtungen.
const shellR = (d: Vec3): number => 1 / Math.hypot(d[0] / 1.3, d[1] / 1.0, d[2] / 1.6) * (1 - 0.15 * Math.max(0, d[1]) ** 4);
const contentR = (d: Vec3): number => 0.5 * (1 + 0.3 * Math.exp(-((d[0] - 0.8) ** 2 + d[1] ** 2) * 4) + 0.2 * Math.exp(-((d[2] + 0.9) ** 2) * 6));
const SC: Vec3 = [0.2, -0.1, 0.3], CC: Vec3 = [0, 0, 0];
const shellPoints = dirs.map((d): Vec3 => [SC[0] + d[0] * shellR(d), SC[1] + d[1] * shellR(d), SC[2] + d[2] * shellR(d)]);
const shell = buildRadialMap(shellPoints, SC, 16, 32, 'inner');
const content = buildRadialMap(dirs.map((d) => [d[0] * contentR(d), d[1] * contentR(d), d[2] * contentR(d)]), CC, 16, 32, 'outer');
const fit = makeFit(content, CC, shell, SC);

// Wrap: knapp links und knapp rechts der Naht (φ = 0) liefert dasselbe.
const eps = 1e-7;
const left = radiusAt(shell, [-Math.sin(eps), 0, Math.cos(eps)]), right = radiusAt(shell, [Math.sin(eps), 0, Math.cos(eps)]);
check(Math.abs(left - right) < 1e-5, 'keine Naht bei φ = 0');

// Eingepasst: wie weit reicht jeder Punkt relativ zur echten Wand?
let worst = 0, sum = 0;
for (const d of dirs) {
  const { p } = fit([d[0] * contentR(d), d[1] * contentR(d), d[2] * contentR(d)]);
  const v: Vec3 = [p[0] - SC[0], p[1] - SC[1], p[2] - SC[2]];
  const len = Math.hypot(...v);
  const fill = len / shellR([v[0] / len, v[1] / len, v[2] / len]);
  worst = Math.max(worst, fill);
  sum += fill;
}
const before = dirs.reduce((a, d) => a + contentR(d) / shellR(d), 0) / dirs.length;
console.log(`Füllung vorher ${before.toFixed(3)}, nachher Mittel ${(sum / dirs.length).toFixed(3)}, größte ${worst.toFixed(3)}`);
check(worst <= 1.0, 'kein Punkt durch die Wand');
check(sum / dirs.length > 0.8, 'im Mittel nah an der Wand');
// Gegenprobe mit der Quell-Variante (Hülle ebenfalls 'outer'): dort ragen Punkte durch die Wand.
const fitOuter = makeFit(content, CC, buildRadialMap(shellPoints, SC, 16, 32, 'outer'), SC);
let worstOuter = 0;
for (const d of dirs) {
  const { p } = fitOuter([d[0] * contentR(d), d[1] * contentR(d), d[2] * contentR(d)]);
  const v: Vec3 = [p[0] - SC[0], p[1] - SC[1], p[2] - SC[2]];
  const len = Math.hypot(...v);
  worstOuter = Math.max(worstOuter, len / shellR([v[0] / len, v[1] / len, v[2] / len]));
}
console.log(`Hülle als 'outer' wie in der Quelle: größte ${worstOuter.toFixed(3)}`);
check(worstOuter > 1, 'Gegenprobe: ohne inner geht es durch die Wand');
let failed = false;
try { buildRadialMap([], CC, 4, 8, 'outer'); } catch { failed = true; }
check(failed, 'leere Punktwolke: Fehler statt NaN-Karte');
console.log('ok');

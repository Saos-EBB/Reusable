/*
 * Gleich breite, gewundene Linien aus einem Rauschfeld: Wert durch Gradientenbetrag teilen
 *
 * Wozu:      Lange, gewundene Linien ohne Zeichnen von Kurven: Furchen, Höhenlinien, Risse, Adern, Flussläufe
 *            auf einer Karte. Die Nulllinien eines Rauschfelds sind solche Linien. Nimmt man aber einfach
 *            "Wert nahe 0", werden sie dort dick und fleckig, wo das Feld flach verläuft, und haarfein, wo
 *            es steil ist. Teilt man den Wert durch die Steigung, ist das der (ungefähre) ABSTAND zur Linie,
 *            und die Linie wird überall gleich breit.
 * Ablauf:    1. Feld v(x, y) auswerten (hier Perlin-Rauschen mit Seed, leicht verzerrt für längere Linien).
 *            2. Steigung |∇v| per Vorwärtsdifferenzen mit kleinem Schritt h.
 *            3. Abstand zur Nulllinie ≈ v / |∇v| (eine Newton-Stufe). Steigung nach unten begrenzen (minSlope),
 *               sonst explodiert der Quotient in flachen Mulden und es entstehen Kleckse.
 *            4. Linienstärke = exp(-(Abstand / Breite)²): 1 auf der Linie, weich auf 0 nach etwa `width`.
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (sulcus; dort 3D-Rauschen auf einer Kugel für Furchen eines Modells)
 * Braucht:   nichts (Node 22). Gleiches Muster funktioniert im Fragment-Shader (Steigung dort per dFdx/dFdy).
 * Starten:   node gleich-breite-linien-aus-rauschfeld.ts
 * Geprüft:   ja, am 2026-12-02 mit node gleich-breite-linien-aus-rauschfeld.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung
 */

export type Field = (x: number, y: number) => number;

// mulberry32 (siehe Eintrag seed-rng-mulberry32).
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Klassisches 2D-Perlin-Rauschen (Werte etwa -1..1) mit gemischter Permutation aus einem Seed. */
export function perlin2(seed: number): Field {
  const rnd = mulberry32(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j]!, p[i]!]; }
  const perm = [...p, ...p];
  const grad = (h: number, x: number, y: number): number => {
    switch (h & 7) { // 8 Richtungen
      case 0: return x + y; case 1: return -x + y; case 2: return x - y; case 3: return -x - y;
      case 4: return x; case 5: return -x; case 6: return y; default: return -y;
    }
  };
  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x), yf = y - Math.floor(y);
    const u = fade(xf), v = fade(yf);
    const aa = perm[perm[X]! + Y]!, ab = perm[perm[X]! + Y + 1]!, ba = perm[perm[X + 1]! + Y]!, bb = perm[perm[X + 1]! + Y + 1]!;
    const x1 = grad(aa, xf, yf) + u * (grad(ba, xf - 1, yf) - grad(aa, xf, yf));
    const x2 = grad(ab, xf, yf - 1) + u * (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1));
    return x1 + v * (x2 - x1);
  };
}

/** Feld leicht in sich selbst verzerren (domain warp): die Nulllinien werden länger und gewundener. */
export function warped(noise: Field, amount = 0.9, scale = 0.45): Field {
  return (x, y) => noise(x + amount * noise(x * scale + 3, y * scale), y + amount * noise(x * scale, y * scale + 9));
}

/** Naiv: nur der Wert. Breite schwankt mit der Steigung des Felds. */
export function naiveLine(f: Field, x: number, y: number, width: number): number {
  return Math.exp(-((f(x, y) / width) ** 2));
}

/** Gleich breit: Wert / Steigung ist der Abstand zur Nulllinie. */
export function evenLine(f: Field, x: number, y: number, width: number, minSlope = 0.25, h = 0.01): number {
  const v = f(x, y);
  const slope = Math.hypot(f(x + h, y) - v, f(x, y + h) - v) / h;
  return Math.exp(-((v / Math.max(slope, minSlope) / width) ** 2));
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// 1. Messbar: Feld mit gerader Nulllinie bei x = 0.5, Steigung 0.5 oben bis 2.5 unten.
const ramp: Field = (x, y) => (x - 0.5) * (0.5 + 2 * y);
const lineWidth = (line: (x: number, y: number) => number, y: number): number => {
  let n = 0; // wie viele von 10000 Proben über x in 0..1 liegen über 0.5
  for (let i = 0; i < 10000; i++) if (line(i / 10000, y) > 0.5) n++;
  return n / 10000;
};
const W0 = 0.05;
const naiveRatio = lineWidth((x, y) => naiveLine(ramp, x, y, W0), 0) / lineWidth((x, y) => naiveLine(ramp, x, y, W0), 1);
const evenRatio = lineWidth((x, y) => evenLine(ramp, x, y, W0), 0) / lineWidth((x, y) => evenLine(ramp, x, y, W0), 1);
check(naiveRatio > 4, 'naiv: flach = fünfmal so breit');
check(Math.abs(evenRatio - 1) < 0.02, 'geteilt: gleich breit');
console.log(`Breite oben/unten: naiv ${naiveRatio.toFixed(2)}, geteilt ${evenRatio.toFixed(2)}`);

// 2. Zum Ansehen: dasselbe Rauschfeld, links naiv, rechts gleich breit.
const field = warped(perlin2(7));
const shades = ' .:-=+*#%@';
const sx = 0.11, sy = 0.22; // eine Textzelle ist etwa doppelt so hoch wie breit
for (let r = 0; r < 18; r++) {
  let left = '', right = '';
  for (let c = 0; c < 38; c++) {
    left += shades[Math.min(9, Math.floor(naiveLine(field, c * sx, r * sy, 0.08) * 9.99))];
    right += shades[Math.min(9, Math.floor(evenLine(field, c * sx, r * sy, 0.08) * 9.99))];
  }
  console.log(`${left} | ${right}`);
}
console.log('ok');

/*
 * Zoom mit gleichmäßig wirkender Geschwindigkeit (exponentieller Scale als Custom-Ease)
 *
 * Wozu:      Zoomt man linear von Scale 1 auf 30, wirkt der Anfang rasend schnell und das
 *            Ende zäh: Von 1 auf 2 verdoppelt sich das Bild, von 29 auf 30 ändert sich fast
 *            nichts. Das Auge nimmt das VERHÄLTNIS wahr, nicht die Differenz. Gleichmäßig
 *            wirkt der Zoom, wenn der Scale pro Zeitschritt um denselben Faktor wächst:
 *            scale(t) = S ** t.
 * Ablauf:    1. Ziel-Scale S bestimmen (so groß, dass das Zielrechteck den Viewport deckt).
 *            2. Tween-Bibliotheken interpolieren linear: wert = start + (ende - start) * e(t).
 *               Aus 1 + (S - 1) * e(t) = S ** t folgt die Ease e(t) = (S ** t - 1) / (S - 1).
 *            3. Mit transform-origin 0 0 ist auch die nötige Verschiebung linear in e(t):
 *               x(t) = endX * e(t), y(t) = endY * e(t). Scale, x und y teilen sich also
 *               eine einzige Ease, und der Zielpunkt bleibt während des ganzen Zooms auf Kurs.
 *            4. endX/endY so wählen, dass die Mitte des Ziels am Ende in der Viewport-Mitte liegt.
 * Herkunft:  eigenes Projekt (privat): src/scroll/transition.ts
 * Braucht:   nichts (reine Rechnung, Node >= 22). Im Original treibt GSAP den Tween:
 *            gsap.to(el, { x: endX, y: endY, scale: S, ease: expEase(S) })
 * Starten:   node exponentieller-zoom-ease.ts
 * Geprüft:   ja, am 2026-11-15 mit node exponentieller-zoom-ease.ts (Node 22) und tsc --strict
 *
 * Fallstricke im DOM:
 * - `transform-origin: 0 0` setzen und die Verschiebung selbst rechnen. Mit dem Standard
 *   (Mitte) müsste man gegen den Ursprung anrechnen, und er hängt von der Elementgröße ab.
 * - Das gezoomte Element darf NICHT in einem Elternteil mit `perspective` liegen und kein
 *   translateZ nutzen: Gezoomt wird das fertig projizierte Bild mit einem 2D-Transform.
 * - Geometrie nur bei resize neu messen, nie pro Frame; vor dem Messen den Transform kurz
 *   auf "none" setzen, sonst misst man das schon skalierte Rechteck.
 */

interface Rect { x: number; y: number; width: number; height: number }
interface Size { width: number; height: number }
interface ZoomTarget { scale: number; x: number; y: number }

/** Custom-Ease für einen linearen Tween 1 → maxScale, der als maxScale ** t ankommt. */
function expEase(maxScale: number): (t: number) => number {
  // S = 1 hieße 0/0. Dann gibt es nichts zu zoomen und linear ist richtig.
  if (maxScale === 1) return (t) => t;
  return (t) => (maxScale ** t - 1) / (maxScale - 1);
}

/**
 * Endwerte des Zooms: `target` (in Koordinaten des ungezoomten Elements) soll den Viewport
 * decken und mittig sitzen. Gilt für transform-origin 0 0 und `translate(x, y) scale(s)`.
 */
function zoomTarget(target: Rect, viewport: Size, margin = 1.002): ZoomTarget {
  // max(): eine Dimension füllt genau, die andere steht über ("cover").
  // Der Hauch Zugabe verhindert, dass durch Subpixel-Rundung am Rand ein Streifen
  // des Rahmens um das Ziel sichtbar bleibt.
  const scale = Math.max(viewport.width / target.width, viewport.height / target.height) * margin;
  const centerX = target.x + target.width / 2;
  const centerY = target.y + target.height / 2;
  // Punkt p landet bei x + scale * p. Gesucht: Mitte des Ziels → Mitte des Viewports.
  return {
    scale,
    x: viewport.width / 2 - scale * centerX,
    y: viewport.height / 2 - scale * centerY,
  };
}

/** Zustand des Zooms beim Fortschritt t (0..1). Entspricht dem, was der Tween schreibt. */
function zoomAt(end: ZoomTarget, t: number): ZoomTarget {
  const e = expEase(end.scale)(t);
  return { scale: 1 + (end.scale - 1) * e, x: end.x * e, y: end.y * e };
}

function toCss({ x, y, scale }: ZoomTarget): string {
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

// ── Demo ────────────────────────────────────────────────────────────────────
import assert from "node:assert/strict";

const viewport = { width: 1200, height: 800 };
const screen = { x: 500, y: 300, width: 60, height: 30 }; // kleines Ziel, z. B. ein Monitor im Bild
const end = zoomTarget(screen, viewport);

// 1. Der Tween mit der Ease liefert exakt S ** t.
for (const t of [0, 0.25, 0.5, 0.75, 1]) {
  assert.ok(Math.abs(zoomAt(end, t).scale - end.scale ** t) < 1e-9);
}

// 2. Gleiche Zeitschritte, gleicher Faktor: Das ist "wirkt gleich schnell".
const steps = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => zoomAt(end, t).scale);
const factors = steps.slice(1).map((s, i) => s / steps[i]!);
for (const f of factors) assert.ok(Math.abs(f - factors[0]!) < 1e-9);

// Zum Vergleich linear: Der erste Schritt vervielfacht, der letzte tut fast nichts.
const linear = [0, 0.2, 0.8, 1].map((t) => 1 + (end.scale - 1) * t);
assert.ok(linear[1]! / linear[0]! > 5 && linear[3]! / linear[2]! < 1.3);

// 3. Am Ende liegt die Mitte des Ziels in der Mitte des Viewports und deckt ihn.
const final = zoomAt(end, 1);
const cx = final.x + final.scale * (screen.x + screen.width / 2);
const cy = final.y + final.scale * (screen.y + screen.height / 2);
assert.ok(Math.abs(cx - 600) < 1e-6 && Math.abs(cy - 400) < 1e-6);
assert.ok(screen.width * final.scale >= viewport.width && screen.height * final.scale >= viewport.height);

// 4. Der Zoom läuft in jedem Moment um denselben festen Bildpunkt: Weil x, y und scale
//    dieselbe Ease teilen, bleibt der Fixpunkt p = x / (1 - scale) konstant.
const fixed = (z: ZoomTarget) => z.x / (1 - z.scale);
assert.ok(Math.abs(fixed(zoomAt(end, 0.3)) - fixed(zoomAt(end, 0.9))) < 1e-6);

// 5. Grenzfall ohne Zoom.
assert.equal(expEase(1)(0.4), 0.4);

console.log(`Ziel-Scale ${end.scale.toFixed(2)}, Faktor je 20 %: ${factors[0]!.toFixed(3)}`);
console.log("Mitte des Zooms:", toCss(zoomAt(end, 0.5)));
console.log("alle Prüfungen bestanden");

/*
3D-Drahtgitter auf 2D-Canvas als React-Komponente

Wozu:      Dasselbe Drahtgitter wie in der .ts nebenan, eingebettet in React: ein sich drehender Würfel
           als Schmuckelement. Die Rechnung bleibt außerhalb von React; die Komponente kümmert sich nur
           um Lebensdauer (Start, Pause, Aufräumen), denn dort passieren in React die Fehler.
Ablauf:    1. Punkte und Kanten liegen als Konstanten außerhalb der Komponente.
           2. `useEffect` holt den 2D-Kontext, startet die rAF-Schleife und gibt eine Aufräumfunktion zurück.
           3. Ein IntersectionObserver pausiert die Schleife, solange die Canvas nicht im Bild ist.
           4. Pro Frame: Punkte in zwei Ebenen weiterdrehen, projizieren, Kanten zeichnen.
           5. Die Farbe wird aus einem CSS-Token gelesen und beim Theme-Wechsel neu geholt.
Herkunft:  laut Inventur, für dieses Beispiel nicht alle gegengelesen:
           eigenes Projekt (privat)/frontend/b2b-cv: lib/site/WireGrid.tsx, lib/portfolio/Renderer.tsx;
           eigenes Projekt (privat): js/modules/wireframe.js; eigenes Projekt (privat): src/slides/live.ts (Würfel)
Braucht:   react 19 (läuft auch mit 18)
Starten:   in eine React-App legen: import { WireCube } from "./drahtgitter-3d-auf-2d-canvas"; <WireCube size={240} />
           In Next.js gehört "use client" in die erste Zeile.
Geprüft:   ja, am 2026-11-15: tsc --noEmit --strict gegen react 19, dann mit Vite gebaut und in Chromium (Playwright)
           unter <StrictMode> gerendert: Würfel wird gezeichnet und dreht sich, Aus- und Wiedereinhängen ohne Konsolenfehler
*/
import { useEffect, useRef } from "react";

// Würfel: 8 Ecken, 12 Kanten. Bei einem Würfel ist die Kantenliste von Hand geschrieben; bei
// geladenen Modellen entsteht sie aus den Flächen (siehe .ts: eindeutige Kanten).
const CUBE = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
const EDGES = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];

// Dreht alle Punkte an Ort und Stelle in der Ebene der Achsen a und b (0 = x, 1 = y, 2 = z).
function rotate(points: Float64Array, angle: number, a: number, b: number): void {
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let k = 0; k < points.length; k += 3) {
    const va = points[k + a], vb = points[k + b];
    points[k + a] = va * c - vb * s;
    points[k + b] = va * s + vb * c;
  }
}

export function WireCube({ size = 240, speed = 0.6 }: { size?: number; speed?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    // Eigene Kopie pro Instanz: die Punkte werden verändert, zwei Würfel auf einer Seite dürfen
    // sich nicht gegenseitig weiterdrehen. Auch der Strict Mode (Effekt läuft in der Entwicklung
    // zweimal) startet so jedes Mal sauber.
    const points = Float64Array.from(CUBE);
    const screen = new Float32Array((points.length / 3) * 2);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvas.height = Math.round(size * dpr);

    let color = "";
    const readColor = () => { color = getComputedStyle(canvas).color; }; // erbt `color` vom Elternelement
    readColor();
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", readColor);

    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let visible = false;
    let rafId = 0;
    let last = 0;

    const draw = () => {
      const w = canvas.width;
      for (let i = 0, k = 0; k < points.length; i += 2, k += 3) {
        const z = points[k + 2] + 4; // Kamera 4 Einheiten entfernt; nie <= 0, der Würfel reicht nur bis 1,73
        screen[i] = w / 2 + (points[k] / z) * w;
        screen[i + 1] = w / 2 - (points[k + 1] / z) * w;
      }
      ctx.clearRect(0, 0, w, w);
      ctx.strokeStyle = color;
      ctx.lineWidth = dpr;
      ctx.beginPath(); // alle Kanten in einem Pfad, ein stroke()
      for (let e = 0; e < EDGES.length; e += 2) {
        ctx.moveTo(screen[EDGES[e] * 2], screen[EDGES[e] * 2 + 1]);
        ctx.lineTo(screen[EDGES[e + 1] * 2], screen[EDGES[e + 1] * 2 + 1]);
      }
      ctx.stroke();
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000); // gedeckelt: kein Sprung nach einem Tab-Wechsel
      last = now;
      rotate(points, dt * speed, 0, 2);
      rotate(points, dt * speed * 0.6, 1, 2);
      draw();
      rafId = requestAnimationFrame(frame);
    };
    const start = () => {
      if (rafId || reduce) return;
      last = performance.now();
      rafId = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(rafId);
      rafId = 0;
    };

    rotate(points, 0.6, 0, 2);
    rotate(points, 0.4, 1, 2);
    draw(); // ein Standbild gibt es immer, auch bei reduzierter Bewegung

    // Schleife nur, solange die Canvas im Bild ist.
    const observer = new IntersectionObserver((records) => {
      visible = records[records.length - 1].isIntersecting;
      if (visible) start();
      else stop();
    });
    observer.observe(canvas);

    // Aufräumen ist Pflicht: ohne cancelAnimationFrame läuft die Schleife nach dem Entfernen der
    // Komponente weiter und zeichnet auf eine Canvas, die es nicht mehr gibt.
    return () => {
      stop();
      observer.disconnect();
      scheme.removeEventListener("change", readColor);
    };
  }, [size, speed]);

  // Die Zeichenpixel setzt der Effekt (wegen devicePixelRatio); hier nur die CSS-Größe.
  return <canvas ref={canvasRef} style={{ width: size, height: size }} aria-hidden="true" />;
}

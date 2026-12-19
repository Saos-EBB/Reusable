/*
Ein gemeinsamer rAF-Loop, jede Canvas zeichnet nur, solange sie im Bild ist

Wozu:      Eine lange Seite mit mehreren animierten Canvas-Elementen soll nicht für jede einen eigenen
           `requestAnimationFrame`-Loop führen und nichts zeichnen, was niemand sieht. Alle melden sich an
           einer Stelle an; ein einziger Loop ruft nur die sichtbaren auf.
Ablauf:    1. `watch(element, tick)` trägt die Zeichenfunktion ein.
           2. Ein IntersectionObserver pro Element pflegt dessen `visible`-Flag.
           3. Der Loop misst `dt` einmal pro Frame, deckelt es und ruft `tick(t, dt)` der sichtbaren Einträge.
           4. `watch` gibt eine Funktion zum Abmelden zurück.
Herkunft:  eigenes Projekt (privat): src/util.ts
Braucht:   nichts (Browser)
Starten:   npx tsc --target es2022 --module es2022 gemeinsamer-raf-loop-nur-sichtbar.ts
           Dann eine HTML-Datei daneben mit: <script type="module" src="gemeinsamer-raf-loop-nur-sichtbar.js?demo"></script>
           und über einen lokalen Webserver öffnen (python3 -m http.server). Die Demo baut drei Canvas untereinander
           und läuft nur mit dem Parameter ?demo; beim bloßen Import (`import { watch } from ...`) passiert nichts.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): nur die sichtbare Canvas zählt Frames,
           nach dem Scrollen die andere, nach dem Abmelden keine; keine Konsolenfehler
*/

export type Tick = (time: number, dt: number) => void; // beides in Sekunden

interface Entry { visible: boolean; tick: Tick }

const entries = new Set<Entry>();
let last = 0;
let rafId = 0;

// Animationen, die nur schmücken, bei dieser Einstellung ganz weglassen oder auf ein Standbild kürzen.
// Einmal beim Laden gelesen; wer auf Änderungen reagieren will, hört auf das change-Ereignis der MediaQuery.
export const REDUCE_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function frame(now: number): void {
  // Im Hintergrund-Tab pausiert rAF. Beim Zurückkommen wäre dt mehrere Sekunden groß und jede
  // Simulation, die mit dt rechnet, würde einen Riesensprung machen. 50 ms entspricht 20 fps.
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  for (const entry of entries) if (entry.visible) entry.tick(now / 1000, dt);
  rafId = requestAnimationFrame(frame);
}

/** Meldet eine Zeichenfunktion an. Rückgabe: Funktion zum Abmelden. */
export function watch(element: Element, tick: Tick): () => void {
  // visible beginnt mit false: der Observer meldet den wahren Zustand sofort nach dem Anmelden,
  // bis dahin wird höchstens ein Frame ausgelassen statt einer unsichtbar gezeichnet.
  const entry: Entry = { visible: false, tick };
  const observer = new IntersectionObserver((records) => {
    // Bei schnellem Scrollen können mehrere Meldungen auf einmal kommen; die letzte gilt.
    entry.visible = records[records.length - 1].isIntersecting;
  });
  observer.observe(element);
  entries.add(entry);
  if (entries.size === 1) {
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  }
  return () => {
    observer.disconnect();
    entries.delete(entry);
    // Ohne Einträge den Loop anhalten, sonst läuft er leer weiter und hält das Gerät wach.
    if (entries.size === 0) cancelAnimationFrame(rafId);
  };
}

// ---------------------------------------------------------------- Demo
// Drei Canvas mit je einer Bildschirmhöhe Abstand. Jede zählt ihre Frames; es zählt nur die sichtbare.
// Läuft NUR, wenn das Modul mit ?demo geladen wird (<script type="module" src="....js?demo">). Wer `watch`
// nur importiert, bekommt keine fremden Canvas in die Seite.
if (typeof document !== "undefined" && new URL(import.meta.url).searchParams.has("demo")) {
  const counters: number[] = [];
  const stops: (() => void)[] = [];
  for (let i = 0; i < 3; i++) {
    const canvas = document.createElement("canvas");
    canvas.width = 300;
    canvas.height = 150;
    canvas.style.cssText = "display:block;margin:0 auto 100vh;background:#111";
    document.body.append(canvas);
    const ctx = canvas.getContext("2d")!;
    counters[i] = 0;
    let angle = 0;
    stops[i] = watch(canvas, (_time, dt) => {
      counters[i]++;
      angle += dt * (REDUCE_MOTION ? 0 : 2); // mit dt rechnen, damit 60 Hz und 144 Hz gleich schnell drehen
      ctx.clearRect(0, 0, 300, 150);
      ctx.fillStyle = "#9fd8ff";
      ctx.fillRect(150 + Math.cos(angle) * 60 - 10, 75 + Math.sin(angle) * 40 - 10, 20, 20);
      ctx.fillText(`Canvas ${i}: ${counters[i]} Frames`, 8, 16);
    });
  }
  Object.assign(window, { rafDemo: { counters, stops } });
}

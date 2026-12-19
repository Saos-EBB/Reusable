/*
Phone-Mockup aus CSS-3D-Platten mit Per-Frame-Disziplin (erst lesen, dann schreiben; setVar-Cache; rAF nur sichtbar)

Wozu:      Ein Handy neben dem Text, das echte HTML-Inhalte zeigt (Skelett-Zeilen, Bilder, Text), sich zum
           Zeiger neigt und eine Farbwelle über den Bildschirm laufen lässt. Ohne WebGL: ein paar flache
           Platten mit translateZ ergeben die Tiefe des Gehäuses. Weil jedes Frame viele Elemente
           anfasst, zählt die Reihenfolge: sonst rechnet der Browser Styles pro Element neu.
Ablauf:    1. Bühne mit perspective; das Gehäuse (`.rig`) mit transform-style: preserve-3d; vier
              Platten bei translateZ(-16/-12/-8/-4 px) als Seitenkante, Tasten bei -8 px, die Front oben.
           2. Neigung: Zeigerposition relativ zur Bühne (-1..1), weich nachgeführt (7 % je Frame), dazu ein
              Stoß (`kick`), der abklingt. Ergebnis: ein transform auf `.rig`.
           3. Farbwelle: Elemente mit [data-w] bekommen --c (Farbe nach Ort und Zeit aus einer Palette) und
              --a (Deckkraft). Alle getBoundingClientRect() VOR dem ersten Schreiben im Frame: ein Lesen
              nach einem Schreiben erzwingt eine Style-Neuberechnung, in der Schleife also eine je Element.
           4. Die Welle ist langsam: jedes Element wird nur jedes dritte Frame gemessen (Scheiben), außer
              während der Lichtring durchläuft.
           5. `setVar` merkt sich je Element den zuletzt geschriebenen Wert (WeakMap). Gleiche Werte (nach
              dem Runden die meisten) kosten dann keine Style-Arbeit.
           6. Eine Variable, die alle Kinder erben (--wave für das Leuchten), nur alle 12 Frames und grob
              gerundet schreiben: jede Änderung stylt das ganze Handy neu.
           7. Der rAF läuft nur, solange die Bühne sichtbar ist (IntersectionObserver).
Herkunft:  eigenes Projekt (privat): src/projects/scroll-phone.ts (phoneStage, runPhone), src/projects/scroll-phone.css
Braucht:   nichts (Browser)
Starten:   npx tsc --target es2022 --module es2022 phone-mockup-css-3d.ts
           HTML daneben mit <script type="module" src="phone-mockup-css-3d.js"></script>, im Browser öffnen.
           Klick auf das Handy: Lichtring und Stoß.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless): Handy geneigt mit sichtbarer
           Seitenkante, Klick zeigt den Lichtring; rund 9 statt bis zu 20 Style-Schreibungen je Frame dank Cache
           und Scheiben; nach dem Wegscrollen steht die Schleife; keine Konsolenfehler
*/

export const PHONE_CSS = `
.stage { position: relative; height: 100vh; overflow: hidden; perspective: 1400px; perspective-origin: 50% 40%; --wave: #6a5cff; }
.rig { position: absolute; left: 50%; top: 50%; height: min(80%, 34rem); aspect-ratio: 270 / 556; translate: -50% -50%; transform-style: preserve-3d; will-change: transform; }
.slab, .phone { position: absolute; inset: 0; border-radius: 16% / 7.8%; }
.slab { background: linear-gradient(160deg, #2a2632, #121016 60%); border: 1px solid #39333f; }
.btn { position: absolute; right: -3px; width: 4px; border-radius: 2px; background: #3a3442; transform: translateZ(-8px); }
.phone { padding: 3.5%; background: linear-gradient(150deg, #3d3746, #17141b 40%, #0d0b10); box-shadow: inset 0 0 0 1px #ffffff1a; }
.screen { position: relative; height: 100%; border-radius: 13% / 6.3%; overflow: hidden; background: #0a090d; padding: 18% 8% 0;
  box-shadow: 0 0 40px -6px color-mix(in srgb, var(--wave) 70%, transparent); display: flex; flex-direction: column; gap: 4%; }
.screen [data-w] { border-radius: 6px; background: color-mix(in srgb, var(--c, #444) var(--a, 30%), #16131c); }
`;

/** Gehäuse aus Platten, `inner` ist der Bildschirminhalt. */
export function phoneMarkup(inner: string) {
  return `<div class="stage"><div class="rig" aria-hidden="true">
    ${[16, 12, 8, 4].map((z) => `<span class="slab" style="transform: translateZ(-${z}px)"></span>`).join("")}
    <span class="btn" style="top:22%;height:8%"></span><span class="btn" style="top:33%;height:12%"></span>
    <div class="phone"><div class="screen">${inner}</div></div></div></div>`;
}

const RIPPLE_MS = 650;
const SLICES = 3;

export function runPhone(stage: HTMLElement, palette: [number, number, number][]) {
  const rig = stage.querySelector<HTMLElement>(".rig")!;
  const screen = stage.querySelector<HTMLElement>(".screen")!;
  const waved = [...screen.querySelectorAll<HTMLElement>("[data-w]")];
  const loop = [...palette, palette[0]!]; // geschlossene Schleife: die Welle springt nie
  const color = (t: number) => {
    t = (((t % 1) + 1) % 1) * (loop.length - 1);
    const i = Math.floor(t), f = t - i, a = loop[i]!, b = loop[i + 1]!;
    return a.map((v, k) => Math.round(v + (b[k]! - v) * f));
  };
  const rgb = (c: number[]) => `rgb(${c[0]} ${c[1]} ${c[2]})`;

  // Schreib-Cache: unveränderte Werte gar nicht erst setzen.
  const written = new WeakMap<Element, Record<string, string>>();
  let writes = 0;
  const setVar = (el: HTMLElement, name: string, value: string) => {
    let vars = written.get(el);
    if (!vars) written.set(el, (vars = {}));
    if (vars[name] === value) return;
    vars[name] = value;
    el.style.setProperty(name, value);
    writes++;
  };

  let mx = 0, my = 0, tx = 0, ty = 0, push = 0, kick = 0, rippleAt = -1e9, n = 0, raf = 0, frames = 0;
  addEventListener("pointermove", (e) => {
    const r = stage.getBoundingClientRect();
    if (!r.width) return;
    mx = Math.max(-1, Math.min(1, (e.clientX - r.left) / r.width - 0.5));
    my = Math.max(-1, Math.min(1, (e.clientY - r.top) / r.height - 0.5));
  });

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    frames++;
    const t = now / 1000;
    // ---- 1. nur lesen
    const sr = screen.getBoundingClientRect();
    const ring = (now - rippleAt) / RIPPLE_MS;
    const slice = ring < 1.6 ? -1 : n % SLICES;
    n++;
    const rects = waved.map((el, i) => (slice < 0 || i % SLICES === slice ? el.getBoundingClientRect() : null));
    // ---- 2. nur schreiben
    kick += (push - kick) * 0.12;
    push *= 0.85;
    tx += (mx * 0.6 - tx) * 0.07;
    ty += (my * 0.6 - ty) * 0.07;
    rig.style.transform = `rotateX(${10 - ty * 12 + kick * 0.6}deg) rotateY(${-22 + tx * 22}deg) rotateZ(3deg)`;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (!r || !r.width || r.bottom < sr.top || r.top > sr.bottom) continue;
      const y = (r.top + r.height / 2 - sr.top) / sr.height, x = (r.left + r.width / 2 - sr.left) / sr.width;
      const c = color(y * 0.55 + x * 0.18 - t * 0.09);
      const lit = ring < 1.6 ? Math.exp(-((y - ring + 0.2) ** 2) / 0.012) : 0; // der Lichtring
      const a = Math.min(100, 26 + 22 * (0.5 + 0.5 * Math.sin(y * 9 - t * 3 + x * 2)) + lit * 52);
      setVar(waved[i]!, "--c", rgb(lit > 0.2 ? c.map((v) => v + (255 - v) * lit * 0.5) : c));
      setVar(waved[i]!, "--a", `${a.toFixed(0)}%`);
    }
    if (n % 12 === 0) setVar(stage, "--wave", rgb(color(0.365 - t * 0.09).map((v) => Math.round(v / 4) * 4)));
  };

  new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(raf);
    raf = entry?.isIntersecting ? requestAnimationFrame(frame) : 0;
  }).observe(stage);

  return {
    ripple: () => { rippleAt = performance.now(); },
    kick: (deg: number) => { push = deg; },
    stats: () => ({ frames, writes, running: raf !== 0 }),
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  const style = document.createElement("style");
  style.textContent = PHONE_CSS;
  document.head.append(style);
  document.body.style.cssText = "margin:0;background:#0f0d14";
  const rows = [12, 4, 4, 4, 20, 4, 4, 14, 4, 4].map((h, i) => `<div data-w style="height:${h}%;width:${i % 3 === 2 ? 70 : 100}%"></div>`).join("");
  document.body.innerHTML = phoneMarkup(rows) + `<div style="height:120vh"></div>`;
  const stage = document.querySelector<HTMLElement>(".stage")!;
  const phone = runPhone(stage, [[106, 92, 255], [255, 92, 170], [255, 190, 90]]);
  stage.addEventListener("click", () => { phone.ripple(); phone.kick(10); });
  Object.assign(window, { phoneDemo: phone });
}

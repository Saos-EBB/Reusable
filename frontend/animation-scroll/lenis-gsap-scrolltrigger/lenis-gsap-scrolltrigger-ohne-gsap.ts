/*
 * Lenis ohne GSAP: eigene rAF-Schleife, die im Leerlauf schläft, mit wake() und Startup-Gate
 *
 * Wozu:      Eine Seite will weiches Scrollen, braucht aber kein ScrollTrigger. Dann gibt es keinen
 *            GSAP-Ticker, und die übliche Endlosschleife `raf(t) { lenis.raf(t); requestAnimationFrame(raf) }`
 *            weckt den Browser 60-mal pro Sekunde, auch wenn niemand scrollt. Diese Schleife läuft nur,
 *            solange gescrollt wird, und ein paar Frames nach.
 * Ablauf:    1. `createIdleLoop`: tick() ruft lenis.raf(time); solange lenis.isScrolling === "smooth"
 *               ist, zählt der Leerlauf-Zähler nicht hoch. Nach `idleFrames` ruhigen Frames hält sie an.
 *            2. `wake()` bei jeder Eingabe: Lenis meldet sie als "virtual-scroll" (Rad, Touch), dazu
 *               scrollTo-Aufrufe von Links. Vor dem Neustart lenis.raf(performance.now()) aufrufen:
 *               Lenis rechnet mit der Zeit seit seinem letzten Frame, sonst nähme es die ganze Pause
 *               als einen einzigen Schritt.
 *            3. Startup-Gate wie in der GSAP-Fassung: gestoppt anlegen, nach window.load UND Intro
 *               einen Frame warten, dann lenis.start().
 *            Die Fassung mit GSAP ScrollTrigger: lenis-gsap-scrolltrigger.ts
 * Herkunft:  myWebLib: webLab/web-kit/src/smooth.ts (createIdleLoop, useLenisTicker)
 * Braucht:   lenis 1.3.x (geprüft mit 1.3.26), TypeScript 6.
 * Starten:   npm i lenis
 *            npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck lenis-gsap-scrolltrigger-ohne-gsap.ts
 *            HTML mit <script type="importmap">{"imports":{"lenis":"/node_modules/lenis/dist/lenis.mjs"}}</script>
 *            und <script type="module" src="lenis-gsap-scrolltrigger-ohne-gsap.js"></script>, über python3 -m http.server.
 *            Die Demo baut eine lange Seite und zählt die Frames der Schleife oben links.
 * Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless, lenis 1.3.26): vor dem Gate
 *            scrollt das Rad nicht, danach schon; nach dem Scrollen schläft die Schleife (Frame-Zähler bleibt
 *            stehen) und wacht beim nächsten Rad wieder auf; keine Konsolenfehler.
 */
import Lenis from "lenis";

export function createIdleLoop(lenis: Lenis, idleFrames = 6) {
  let loop = 0, idle = 0, frames = 0;
  const tick = (time: number) => {
    lenis.raf(time);
    frames++;
    idle = lenis.isScrolling === "smooth" ? 0 : idle + 1;
    loop = idle < idleFrames ? requestAnimationFrame(tick) : 0;
  };
  return {
    get frames() { return frames; },
    get running() { return loop !== 0; },
    wake() {
      idle = 0;
      if (loop) return;
      lenis.raf(performance.now()); // Zeitbasis auffrischen
      loop = requestAnimationFrame(tick);
    },
  };
}

/** Startet Lenis nach window.load UND `ready`, einen Frame später. */
export function startWhenReady(lenis: Lenis, ready: Promise<unknown>): Promise<void> {
  lenis.stop();
  const loaded = document.readyState === "complete"
    ? Promise.resolve()
    : new Promise<void>((r) => window.addEventListener("load", () => r(), { once: true }));
  return Promise.all([loaded, ready]).then(() => new Promise<void>((r) => requestAnimationFrame(() => { lenis.start(); r(); })));
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;font:18px system-ui";
  document.body.innerHTML = `<div id="hud" style="position:fixed;top:8px;left:8px;background:#fff;padding:4px 8px"></div>`
    + Array.from({ length: 12 }, (_, i) => `<section style="height:60vh;padding:2rem;background:hsl(${i * 30} 50% 88%)">Abschnitt ${i + 1}</section>`).join("");
  // autoRaf ist aus (Standard): die Schleife gehört uns.
  const lenis = new Lenis();
  const loop = createIdleLoop(lenis);
  lenis.on("virtual-scroll", loop.wake);
  const hud = document.getElementById("hud")!;
  setInterval(() => { hud.textContent = `Frames: ${loop.frames}, Schleife ${loop.running ? "läuft" : "schläft"}`; }, 100);
  const intro = new Promise<void>((r) => setTimeout(r, 300));
  startWhenReady(lenis, intro).then(() => document.documentElement.classList.add("is-ready"));
  Object.assign(window, { idleDemo: { lenis, loop } });
}

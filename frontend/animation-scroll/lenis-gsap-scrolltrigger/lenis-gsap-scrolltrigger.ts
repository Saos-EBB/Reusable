/*
 * Smooth Scroll (Lenis) mit GSAP ScrollTrigger verdrahten; angepinnte, scroll-gekoppelte Szene
 *
 * Wozu:      Lenis glättet das Scrollen in einer eigenen Animation, ScrollTrigger liest die
 *            Scroll-Position und treibt damit Timelines. Laufen beide in getrennten
 *            requestAnimationFrame-Schleifen, sieht ScrollTrigger die Position immer einen
 *            Hauch zu früh oder zu spät: Angepinnte Elemente zittern. Die Lösung ist ein
 *            gemeinsamer Takt und eine gemeinsame Scroll-Quelle.
 * Ablauf:    1. Lenis anlegen. Es übernimmt Mausrad und Touch und setzt die Scroll-Position selbst.
 *            2. Bei jedem Lenis-"scroll" ScrollTrigger.update aufrufen (eine Scroll-Quelle).
 *            3. Lenis NICHT in einem eigenen rAF laufen lassen, sondern im GSAP-Ticker (ein Takt).
 *            4. gsap.ticker.lagSmoothing(0) abschalten.
 *            5. Szene: eine pausierte Timeline, die ein ScrollTrigger mit `pin` und `scrub`
 *               an die Scroll-Position hängt. Zurückscrollen spielt sie rückwärts.
 *            6. Overlays halten die Seite dahinter mit lenis.stop() an und geben sie mit start() frei.
 *            7. Startup-Gate: Lenis startet gestoppt. Erst wenn window.load UND die Intro-Animation
 *               fertig sind: ScrollTrigger.refresh(), ein Frame Pause, dann lenis.start(). Sonst misst
 *               ScrollTrigger auf dem Handy gepinnte Bereiche, bevor Bilder und Schriften das Layout
 *               festgelegt haben, und die Pins sitzen falsch.
 *            Ohne GSAP (nur Lenis, Schleife schläft im Leerlauf): lenis-gsap-scrolltrigger-ohne-gsap.ts
 * Herkunft:  eigenes Projekt (privat): src/main.ts, src/scroll/transition.ts, src/projects/carousel.ts,
 *            src/projects/project-sheet.ts; Gate und Variante ohne GSAP: myWebLib: webLab/web-kit/src/smooth.ts
 * Braucht:   gsap 3.15.1 (ScrollTrigger), lenis 1.3.27, TypeScript 6.
 * Starten:   npm i gsap lenis
 *            npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck lenis-gsap-scrolltrigger.ts
 *            python3 -m http.server 8080  und http://localhost:8080/lenis-gsap-scrolltrigger.html öffnen
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium). Startup-Gate am
 *            2026-12-02 (gsap 3.x und lenis 1.3.26 aus node_modules): vor load + Intro bewegt das Mausrad
 *            nichts, danach scrollt die Seite und die Szene pinnt und baut die Karten auf; keine Konsolenfehler.
 */
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);

// ── 1-4: Verdrahtung ────────────────────────────────────────────────────────

// allowNestedScroll: Ein scrollbarer Kasten in der Seite (hier das Overlay) bekommt das
// Mausrad, solange er sich in die Richtung noch bewegen kann. Ohne die Option würde Lenis
// jedes Rad-Ereignis für die Seite beanspruchen und der Kasten ließe sich nicht scrollen.
const lenis = new Lenis({ allowNestedScroll: true });

// Eine Scroll-Quelle: ScrollTrigger rechnet genau dann neu, wenn Lenis die Position bewegt hat.
lenis.on("scroll", ScrollTrigger.update);

// Ein Takt: Der GSAP-Ticker ruft Lenis auf. Er zählt in Sekunden, Lenis erwartet Millisekunden.
// Keine zweite Schleife der Art `function raf(t) { lenis.raf(t); requestAnimationFrame(raf); }` daneben.
gsap.ticker.add((time) => lenis.raf(time * 1000));

// GSAP "verschluckt" normalerweise Zeit nach einem Ruckler (Tab im Hintergrund, langer Frame),
// damit Animationen nicht springen. Bei scroll-gekoppelten Szenen ist das falsch: Die Position
// kommt vom Scroll, nicht von der Uhr, und die Korrektur ließe die Szene hinter dem Scroll herhinken.
gsap.ticker.lagSmoothing(0);

// ── 5: angepinnte Szene ─────────────────────────────────────────────────────

// Scroll-Strecke je Timeline-Einheit. In einer gescrubbten Timeline sind `duration`-Werte
// keine Sekunden, sondern Gewichte: Wie viel vom Scroll-Weg bekommt dieser Schritt.
const SCROLL_PER_UNIT = 500;

function initScene(scene: HTMLElement) {
  const cards = gsap.utils.toArray<HTMLElement>(".card", scene);

  // paused: Die Timeline läuft nie von selbst, ScrollTrigger setzt ihren Fortschritt.
  const timeline = gsap.timeline({ paused: true });
  timeline.from(cards, {
    y: 160,
    opacity: 0,
    duration: 1,   // eine Einheit je Karte
    stagger: 1,    // nacheinander, nicht gleichzeitig
    ease: "none",  // Easing würde gegen die Hand des Nutzers arbeiten; die Glättung macht `scrub`
  });
  // Halten: ein leerer Tween als Pause, damit das fertige Bild kurz steht, bevor der Pin löst.
  // Er deckt auch den scrub-Nachlauf ab; ohne ihn springt das letzte Stück beim Lösen.
  timeline.to({}, { duration: 0.6 });

  ScrollTrigger.create({
    trigger: scene,
    start: "top top", // Oberkante der Szene erreicht die Oberkante des Fensters
    // Länge des Pins aus der Timeline abgeleitet: Kommt ein Schritt dazu, wächst die Strecke mit.
    end: () => `+=${timeline.duration() * SCROLL_PER_UNIT}`,
    pin: true,
    // Zahl statt true: Die Timeline läuft der Scroll-Position 0,4 s weich hinterher.
    scrub: 0.4,
    animation: timeline,
    invalidateOnRefresh: true, // nach resize Start-/Endwerte neu berechnen
  });
}

// Wer keine Bewegung will, bekommt keine Szene: Die Karten stehen laut CSS im Endzustand,
// die Seite scrollt normal durch.
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const sceneElement = document.querySelector<HTMLElement>(".scene");
if (sceneElement && !reducedMotion) initScene(sceneElement);

// ── 6: Overlay hält die Seite an ────────────────────────────────────────────

const overlay = document.getElementById("overlay");
function setOverlay(open: boolean) {
  if (!overlay) return;
  overlay.hidden = !open;
  // stop() friert die Seite ein (Mausrad, Touch, Tasten), das Overlay selbst scrollt weiter.
  // `overflow: hidden` auf <body> allein reicht nicht, weil Lenis die Position per JS setzt.
  if (open) lenis.stop();
  else lenis.start();
}
document.getElementById("openOverlay")?.addEventListener("click", () => setOverlay(true));
document.getElementById("closeOverlay")?.addEventListener("click", () => setOverlay(false));

// ── 7: Startup-Gate ─────────────────────────────────────────────────────────

/** Startet Lenis genau einmal, nach window.load UND `ready` (z. B. Ende der Intro-Animation). */
export function startWhenReady(ready: Promise<unknown>): Promise<void> {
  lenis.stop(); // bis dahin keine Rad- oder Touch-Bewegung
  const loaded = document.readyState === "complete"
    ? Promise.resolve()
    : new Promise<void>((r) => window.addEventListener("load", () => r(), { once: true }));
  return Promise.all([loaded, ready]).then(() => {
    ScrollTrigger.refresh(); // jetzt mit fertigem Layout messen
    // Ein Frame Zeit, damit ScrollTrigger seine Pins gesetzt hat, bevor Lenis Scroll-Ereignisse liefert.
    return new Promise<void>((r) => requestAnimationFrame(() => { lenis.start(); r(); }));
  });
}

// Hier steht eine kurze Pause für die Intro-Animation (Ladebildschirm o. Ä.).
const intro = new Promise<void>((r) => setTimeout(r, 600));
startWhenReady(intro).then(() => document.documentElement.classList.add("is-ready"));

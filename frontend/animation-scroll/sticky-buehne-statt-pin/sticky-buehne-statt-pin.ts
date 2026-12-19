/*
 * Sticky-Bühne statt Pin: Scroll-Fortschritt durch die Spur treibt die Szene
 *
 * Wozu:      Die Bühne klebt per CSS (siehe sticky-buehne-statt-pin.css). Das Script muss
 *            nur noch wissen, wie weit die Spur durchgescrollt ist, und diesen Wert an die
 *            Szene geben. Dazu zwei Feinheiten aus dem Original: Kurz vor dem Ende scrollt
 *            die Seite den Rest von selbst, und teure Teile der Szene werden erst geladen,
 *            wenn die Sektion in die Nähe kommt.
 * Ablauf:    1. Lage und Länge der Spur messen (bei resize neu).
 *            2. Bei scroll, einmal pro Frame: progress = gescrollte Strecke / (Spurhöhe - Fensterhöhe).
 *            3. progress als CSS-Variable auf die Bühne schreiben; das CSS macht daraus die Szene.
 *            4. Überschreitet der Fortschritt beim Abwärtsscrollen 80 %, scrollt das Script den
 *               Rest selbst, etwa im Tempo des Nutzers. Jede Eingabe bricht das ab.
 *            5. Zurückscrollen unter 80 % macht den Selbstlauf wieder scharf. Weil die Szene
 *               eine reine Funktion von progress ist, setzt Zurückscrollen sie von selbst zurück.
 * Herkunft:  eigenes Projekt (privat): src/contact/skull/contact-skull.ts
 * Braucht:   nichts zur Laufzeit. Im Original liefern gsap/lenis Fortschritt und Tempo und
 *            three.js die Szene; hier reichen scroll-Ereignis und eine CSS-Variable.
 * Starten:   npx tsc --target es2022 --module es2022 sticky-buehne-statt-pin.ts
 *            dann sticky-buehne-statt-pin.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium).
 */

const AUTO_AT = 0.8;        // ab diesem Fortschritt läuft der Rest von selbst
// Knapp vor dem Ende landen, nicht bei 1: Ganz am Ende der Spur beginnt die Bühne schon
// hinauszufahren, und die fertige Szene stünde nicht mehr voll im Bild.
const LAND_AT = 0.97;
const MIN_SPEED = 700;      // px/s Untergrenze, damit es nach sehr langsamem Scrollen nicht kriecht
const MAX_DURATION = 1200;  // ms Obergrenze aus demselben Grund

function initStickyStage(track: HTMLElement, onProgress: (progress: number) => void) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) { onProgress(1); return; } // keine Spur (siehe CSS), gleich der Endzustand

  let trackTop = 0;
  let distance = 1; // Scroll-Strecke, über die die Bühne klebt
  const measure = () => {
    const rect = track.getBoundingClientRect();
    trackTop = rect.top + window.scrollY;
    distance = Math.max(rect.height - window.innerHeight, 1);
    update();
  };

  let lastY = window.scrollY;
  let lastTime = performance.now();
  let speed = 0;            // px/s, geglättet
  let autoArmed = true;
  let autoFrame = 0;        // rAF-Id des Selbstlaufs, 0 = läuft nicht

  const progressAt = (y: number) => Math.min(Math.max((y - trackTop) / distance, 0), 1);

  const update = () => {
    const now = performance.now();
    const y = window.scrollY;
    const dt = now - lastTime;
    const goingDown = y > lastY;
    // Tempo nur aus echten Nutzer-Bewegungen lernen, nicht aus dem eigenen Selbstlauf.
    if (dt > 0 && !autoFrame) speed = speed * 0.7 + (Math.abs(y - lastY) / dt) * 1000 * 0.3;
    lastY = y;
    lastTime = now;

    const progress = progressAt(y);
    onProgress(progress);

    if (progress < AUTO_AT) autoArmed = true; // wieder scharf, sobald man darüber zurück ist
    if (autoArmed && goingDown && progress > AUTO_AT && progress < LAND_AT) {
      autoArmed = false;
      finishByItself(y);
    }
  };

  // Den Rest der Strecke linear im bisherigen Tempo scrollen.
  function finishByItself(fromY: number) {
    const targetY = trackTop + distance * LAND_AT;
    const duration = Math.min(Math.max(((targetY - fromY) / Math.max(speed, MIN_SPEED)) * 1000, 150), MAX_DURATION);
    const startedAt = performance.now();
    const step = (now: number) => {
      const t = Math.min((now - startedAt) / duration, 1);
      window.scrollTo(0, fromY + (targetY - fromY) * t);
      autoFrame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    autoFrame = requestAnimationFrame(step);
  }

  // Der Nutzer hat immer Vorrang: Rad, Finger oder Taste beenden den Selbstlauf sofort.
  // Ohne das kämpft die Seite gegen jemanden, der gerade zurückscrollen will.
  const cancelAuto = () => {
    if (autoFrame) cancelAnimationFrame(autoFrame);
    autoFrame = 0;
  };
  for (const type of ["wheel", "touchstart", "keydown"] as const) {
    window.addEventListener(type, cancelAuto, { passive: true });
  }

  // Einmal pro Frame, nicht pro scroll-Ereignis.
  let queued = false;
  window.addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; update(); });
  }, { passive: true });
  window.addEventListener("resize", measure);
  measure();
}

// Teures erst laden, wenn die Sektion näher als zwei Bildschirmhöhen ist. Im Original steht
// hier `import("./skull-scene")` für three.js samt 3D-Modell; `load` wird genau einmal gerufen.
function loadWhenNear(element: HTMLElement, load: () => void) {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    load();
  }, { rootMargin: "200% 0px" });
  observer.observe(element);
}

const stickyTrack = document.querySelector<HTMLElement>(".track");
const stickyStage = stickyTrack?.querySelector<HTMLElement>(".stage");
if (stickyTrack && stickyStage) {
  const readout = stickyStage.querySelector<HTMLElement>(".readout");
  initStickyStage(stickyTrack, (progress) => {
    stickyStage.style.setProperty("--progress", progress.toFixed(4));
    if (readout) readout.textContent = `${Math.round(progress * 100)} %`;
  });
  loadWhenNear(stickyTrack, () => { stickyStage.dataset.sceneLoaded = "true"; });
}

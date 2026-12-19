/*
 * `prefers-reduced-motion` in JavaScript: laufend beobachten, Bewegung nur auf Anfrage
 *
 * Wozu:      Eine Canvas-Animation (rAF-Schleife) soll die Systemeinstellung respektieren,
 *            ohne kaputt zu wirken. Die Einstellung verbietet Bewegung OHNE ANLASS, nicht
 *            Bewegung überhaupt: Drückt jemand selbst auf „Drehen", ist das der Anlass.
 * Ablauf:    1. Einstellung über matchMedia lesen UND auf `change` hören (wer sie bei offener
 *               Seite umlegt, bekäme sonst bis zum Neuladen das alte Verhalten).
 *            2. Ein Standbild zeichnen, damit auch ohne Bewegung etwas zu sehen ist.
 *            3. start() läuft nur, wenn: nicht pausiert, sichtbar, und (nicht reduziert ODER
 *               vom Nutzer angefordert).
 *            4. Der Knopf setzt `requested` und startet bzw. pausiert.
 *            5. Ein IntersectionObserver hält die Schleife an, solange das Canvas nicht im Bild ist.
 *            6. Test-Schalter: Trägt <html> die Klasse `force-motion`, gilt die Einstellung als aus.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/WireGrid.tsx; eigenes Projekt (privat)/frontend/eigenes Projekt (privat): src/main.ts
 * Braucht:   nichts zur Laufzeit; geprüft mit tsc 6.0.2.
 * Starten:   npx tsc --target es2022 --module es2022 reduced-motion-im-griff.ts
 *            dann reduced-motion-im-griff.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium, emulateMedia).
 */

// Test-Schalter. Die Klasse setzt ein Mini-Script im <head> (bei `?motion`); mit Bundler
// zusätzlich in der Entwicklung immer: `if (import.meta.env.DEV || params.has("motion")) …`.
// Eine JS-Abfrage allein würde nur die JS-Animationen freischalten; die CSS-Media-Query
// bliebe aktiv. Deshalb hängt beides an derselben Klasse (siehe CSS-Datei).
const forceMotion = document.documentElement.classList.contains("force-motion");

function initSpinningCanvas(canvas: HTMLCanvasElement, button: HTMLButtonElement, status: HTMLElement | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = motionQuery.matches && !forceMotion;
  let requested = false; // der Nutzer hat ausdrücklich um Bewegung gebeten
  let paused = false;    // der Nutzer hat ausdrücklich angehalten
  let visible = true;
  let frameId = 0;       // 0 = Schleife läuft nicht
  let angle = 0.6;

  function draw() {
    const { width, height } = canvas;
    ctx!.clearRect(0, 0, width, height);
    ctx!.save();
    ctx!.translate(width / 2, height / 2);
    ctx!.rotate(angle);
    ctx!.strokeStyle = "#b9a5ff";
    ctx!.lineWidth = 3;
    ctx!.strokeRect(-70, -70, 140, 140);
    ctx!.restore();
  }

  function report() {
    const running = frameId !== 0;
    canvas.dataset.running = String(running);
    button.textContent = running ? "Anhalten" : "Drehen";
    button.setAttribute("aria-pressed", String(running));
    if (status) status.textContent = running ? "läuft" : reduced && !requested ? "Standbild (Bewegung reduziert)" : "angehalten";
  }

  function frame() {
    angle += 0.01;
    draw();
    frameId = requestAnimationFrame(frame);
  }

  function start() {
    // Alle Bedingungen an EINER Stelle. Jeder Auslöser (Knopf, Einstellung, Sichtbarkeit)
    // ruft einfach start() und muss die anderen Gründe nicht kennen.
    if (frameId || paused || !visible || (reduced && !requested)) return;
    frameId = requestAnimationFrame(frame);
    report();
  }

  function stop() {
    if (frameId) cancelAnimationFrame(frameId);
    frameId = 0;
    report();
  }

  // Fortlaufend, nicht einmalig.
  motionQuery.addEventListener("change", (event) => {
    reduced = event.matches && !forceMotion;
    if (reduced && !requested) stop(); // neu gewünscht: Ruhe, außer es wurde ausdrücklich gestartet
    else start();
  });

  button.addEventListener("click", () => {
    if (frameId) {
      paused = true;
      stop();
    } else {
      // Ohne `requested` wäre der Knopf genau auf den Rechnern tot, auf denen die
      // Einstellung gesetzt ist: start() würde wegen `reduced` sofort wieder aussteigen.
      paused = false;
      requested = true;
      start();
    }
  });

  // Nicht rechnen, was niemand sieht. Hat nichts mit der Einstellung zu tun, gehört aber
  // in dieselbe start()-Bedingung, sonst startet das eine, was das andere gestoppt hat.
  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    if (visible) start();
    else stop();
  }).observe(canvas);

  draw(); // Standbild
  report();
  start();
}

const sceneCanvas = document.querySelector<HTMLCanvasElement>("#scene");
const toggleButton = document.querySelector<HTMLButtonElement>("#toggle");
if (sceneCanvas && toggleButton) initSpinningCanvas(sceneCanvas, toggleButton, document.getElementById("state"));

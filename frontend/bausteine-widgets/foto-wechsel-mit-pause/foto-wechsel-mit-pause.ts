/*
 * Foto-Wechsel im Seitenkopf: blendet von selbst weiter, pausiert bei Hover, Fokus und Hintergrund-Tab
 *
 * Wozu:      Ein paar Fotos im Kopf einer Seite, die sich im Rahmen überblenden, dazu Punkte zum
 *            Weiterschalten. Ein Autowechsel darf nicht stören: Wer mit der Maus darauf zeigt oder per
 *            Tastatur auf einem Punkt steht, will das aktuelle Bild sehen; im Hintergrund-Tab muss
 *            nichts laufen; wer "Bewegung reduzieren" eingestellt hat, bekommt keinen Autowechsel.
 * Ablauf:    1. Alle Bilder liegen übereinander im selben Grid-Feld, sichtbar ist das mit .on
 *               (Überblendung per CSS opacity). Ohne JS bleibt das erste sichtbar, die Punkte versteckt.
 *            2. show(n): Klasse .on und aria-hidden umsetzen, Punkt per aria-pressed markieren, das
 *               gezeigte Bild auf loading="eager" (lazy-Bilder im unsichtbaren Stapel laden sonst nie).
 *            3. Das zweite Bild gleich vorladen, damit die erste Überblendung nicht ins Leere läuft.
 *            4. Pause bei pointerenter/-leave und focusin/-out am Rahmen; document.hidden im Takt prüfen.
 *            5. prefers-reduced-motion: Punkte funktionieren, kein Autowechsel.
 * Herkunft:  myWebLib: skeletons/s2-product/web/src/hero.ts (+ style.css .hero-frame, .hero-dots)
 * Braucht:   nichts. Gehört zu foto-wechsel-mit-pause.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable foto-wechsel-mit-pause.ts,
 *            dann foto-wechsel-mit-pause.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium, Takt auf 300 ms
 *            gesetzt): wechselt von selbst, steht bei Hover und bei Fokus auf einem Punkt still, steht
 *            bei document.hidden still; Punkt-Klick springt; mit reducedMotion kein Autowechsel.
 */

export function photoRotator(frame: HTMLElement, every = 5000): void {
  const imgs = [...frame.querySelectorAll<HTMLImageElement>("img")];
  const dots = [...frame.querySelectorAll<HTMLButtonElement>("[data-slide]")];
  if (imgs.length < 2) return;
  frame.querySelector<HTMLElement>(".photo-dots")!.hidden = false;
  let cur = 0;
  let paused = false;

  const show = (n: number) => {
    cur = (n + imgs.length) % imgs.length;
    imgs.forEach((im, i) => {
      im.classList.toggle("on", i === cur);
      im.setAttribute("aria-hidden", String(i !== cur)); // nur das sichtbare Bild vorlesen
      if (i === cur) im.loading = "eager";
    });
    dots.forEach((d, i) => d.setAttribute("aria-pressed", String(i === cur)));
  };
  dots.forEach((d) => d.addEventListener("click", () => show(Number(d.dataset.slide))));

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  imgs[1].loading = "eager";
  frame.addEventListener("pointerenter", () => { paused = true; });
  frame.addEventListener("pointerleave", () => { paused = false; });
  frame.addEventListener("focusin", () => { paused = true; });
  frame.addEventListener("focusout", () => { paused = false; });
  // setInterval läuft im Hintergrund-Tab gedrosselt weiter; document.hidden hält das Bild trotzdem an,
  // damit man beim Zurückkommen nicht mitten in einem Wechsel landet.
  setInterval(() => {
    if (!paused && !document.hidden) show(cur + 1);
  }, every);
}

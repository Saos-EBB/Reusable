/*
 * Bildbetrachter (Lightbox) mit <dialog>: Pfeiltasten, Wischen, Fokus zurück
 *
 * Wozu:      Eine Galerie soll Bilder groß zeigen, ohne Bibliothek. <dialog> mit showModal() bringt das
 *            Schwierige schon mit: Fokusfalle, Escape schließt, die Seite dahinter ist inert, ::backdrop.
 *            Übrig bleiben Blättern, Wischen und der Fokus zurück auf das Vorschaubild.
 * Ablauf:    1. createLightbox() hängt einmal ein <dialog> mit figure, img, figcaption und drei Knöpfen an.
 *            2. open(items, i) merkt sich das fokussierte Element, zeigt Bild i und ruft showModal().
 *            3. Pfeil links/rechts und die Knöpfe blättern, am Ende geht es vorn weiter (Modulo).
 *            4. Wischen: mehr als 50 px und deutlich mehr waagerecht als senkrecht.
 *            5. Klick auf die dunkle Fläche (target === dialog) schließt, Escape schließt von selbst.
 *            6. Das "close"-Ereignis gibt den Fokus an das Element vom Öffnen zurück.
 * Herkunft:  myWebLib: webLab/web-kit/src/lightbox.ts
 * Braucht:   nichts. Gehört zu lightbox-dialog.css und lightbox-dialog.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom lightbox-dialog.ts,
 *            dann lightbox-dialog.html über einen lokalen Server öffnen (python3 -m http.server).
 * Geprüft:   ja, am 2026-12-02: tsc --strict, dann mit Playwright (headless Chromium): Öffnen per
 *            Klick, Pfeiltasten mit Umlauf, Wischen per Touch-Ereignis, Escape, Klick daneben,
 *            Fokus danach wieder auf dem Vorschaubild.
 */

export interface LightboxItem {
  src: string;
  alt: string;
  caption?: string;
}

export interface Lightbox {
  /** Öffnet den Betrachter bei Bild `i`. */
  open(items: LightboxItem[], i?: number): void;
  close(): void;
}

/** Beschriftungen kommen von der Seite (Sprache). */
export function createLightbox(labels = { close: "Schließen", prev: "Zurück", next: "Weiter" }): Lightbox {
  const dlg = document.createElement("dialog");
  dlg.className = "lightbox";
  dlg.innerHTML = `<figure><img alt=""><figcaption></figcaption></figure>
    <button type="button" class="lb-prev">‹</button>
    <button type="button" class="lb-next">›</button>
    <button type="button" class="lb-close">×</button>`;
  document.body.append(dlg);

  const img = dlg.querySelector("img")!;
  const cap = dlg.querySelector("figcaption")!;
  const prev = dlg.querySelector<HTMLButtonElement>(".lb-prev")!;
  const next = dlg.querySelector<HTMLButtonElement>(".lb-next")!;
  const close = dlg.querySelector<HTMLButtonElement>(".lb-close")!;
  // Die Zeichen ‹ › × sind nur Optik; der Screenreader liest das Label.
  prev.setAttribute("aria-label", labels.prev);
  next.setAttribute("aria-label", labels.next);
  close.setAttribute("aria-label", labels.close);

  let items: LightboxItem[] = [];
  let at = 0;
  let origin: HTMLElement | null = null;

  const show = (i: number) => {
    if (!items.length) return;
    at = (i + items.length) % items.length; // -1 wird zum letzten Bild
    const it = items[at];
    img.src = it.src;
    img.alt = it.alt;
    cap.textContent = it.caption ?? it.alt;
    // Bei nur einem Bild gibt es nichts zu blättern.
    prev.hidden = next.hidden = items.length < 2;
  };

  prev.addEventListener("click", () => show(at - 1));
  next.addEventListener("click", () => show(at + 1));
  close.addEventListener("click", () => dlg.close());

  // Klick auf die dunkle Fläche: Das Ziel ist dann der Dialog selbst, nicht Bild oder Knopf.
  // Funktioniert nur, wenn der Dialog den ganzen Bildschirm füllt (siehe CSS).
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close();
  });

  // Escape muss man nicht selbst behandeln, showModal() schließt damit von allein.
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); show(at - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); show(at + 1); }
  });

  // Wischen am Handy: überwiegend waagerecht (Faktor 1.5), sonst war es ein Scrollversuch.
  let x0 = 0;
  let y0 = 0;
  dlg.addEventListener("touchstart", (e) => {
    x0 = e.touches[0].clientX;
    y0 = e.touches[0].clientY;
  }, { passive: true });
  dlg.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - x0;
    const dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(at + (dx < 0 ? 1 : -1));
  }, { passive: true });

  // Gilt für jeden Weg zu (Knopf, Escape, Klick daneben). preventScroll: Die Seite springt nicht.
  dlg.addEventListener("close", () => origin?.focus({ preventScroll: true }));

  return {
    open(list, i = 0) {
      items = list;
      origin = document.activeElement as HTMLElement | null;
      show(i);
      dlg.showModal();
    },
    close: () => dlg.close(),
  };
}

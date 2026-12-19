/*
 * Text exakt auf Breite einpassen (Überschrift füllt die Zeile, egal welche Schrift und welcher Text)
 *
 * Wozu:      Eine große einzeilige Überschrift soll genau so breit sein wie ihr Container, bei jeder
 *            Fensterbreite und jeder Schrift. vw-Einheiten treffen das nur ungefähr (Glyphenbreiten
 *            unterscheiden sich je Schrift), CSS kann es nicht. Also messen: Bei Schriftgröße 100 px ist
 *            der Text X px breit → für die Zielbreite W braucht er 100 · W / X px. Text skaliert linear.
 * Ablauf:    1. fitBlocksToWidth(els): erst ALLE Blöcke auf Probegröße und width: max-content setzen,
 *               dann ALLE messen, dann alle zurücksetzen und die Größe schreiben. Abwechselnd schreiben
 *               und lesen würde pro Block ein eigenes Layout erzwingen (Layout-Thrashing).
 *            2. max-content: Ein Block-Element ist sonst so breit wie sein Container, scrollWidth würde
 *               nur die Containerbreite melden statt der Textbreite.
 *            3. Optional eine Höchstgröße als Anteil der Viewport-Höhe: Auf sehr breiten Bildschirmen
 *               würde eine volle Zeile sonst den halben Bildschirm füllen.
 *            4. widestText(): Bei wechselnden Texten (Schreibmaschine, Rotation) auf den breitesten
 *               einpassen, gemessen nach GERENDERTER Breite, nicht nach Zeichenzahl. Bei Schriften mit
 *               ungleichen Glyphen ist ein kürzerer Text oft breiter.
 *            5. Neu einpassen bei resize und wenn die Webfont geladen ist (document.fonts.ready).
 * Herkunft:  eigenes Projekt (privat): pages/lessAdhd/main.ts (fitToWidth, fitBlocksToWidth, widestHeroName)
 * Braucht:   nichts. Gehört zu text-auf-breite-einpassen.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom text-auf-breite-einpassen.ts,
 *            dann text-auf-breite-einpassen.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium) bei 1200 und 500 px
 *            Breite: alle drei Überschriften sind auf ±2 px so breit wie ihr Inhaltsbereich, die mit
 *            Höhengrenze bleibt darunter; widestText() wählt bei "iiiiiiiiiiii" vs. "WMWM" den
 *            kürzeren, aber breiteren Text.
 */

const PROBE = 100;

/** Passt mehrere einzeilige Blöcke auf die Breite ihres Inhaltsbereichs an. Ein Layout für alle. */
export function fitBlocksToWidth(els: HTMLElement[], maxHeightFrac = Infinity): void {
  // Lesen: Zielbreiten (Padding abziehen). display: none liefert 0 → überspringen.
  const blocks = els.flatMap((el) => {
    const style = getComputedStyle(el);
    const paddingX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const target = el.clientWidth - paddingX;
    return target > 0 ? [{ el, style, paddingX, target }] : [];
  });
  // Schreiben: alle auf Probegröße, so breit wie der Text.
  for (const { el } of blocks) {
    el.style.width = "max-content";
    el.style.whiteSpace = "nowrap";
    el.style.fontSize = `${PROBE}px`;
  }
  // Lesen: ein erzwungenes Layout für alle zusammen.
  const measured = blocks.map((b) => ({ ...b, natural: b.el.scrollWidth - b.paddingX || 1 }));
  // Schreiben: zurücksetzen und Endgröße setzen.
  for (const { el, style, target, natural } of measured) {
    el.style.width = "";
    const paddingY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    // Höhengrenze gilt für line-height 1: Schriftgröße + Padding = Blockhöhe.
    const maxFont = Math.max(0, innerHeight * maxHeightFrac - paddingY);
    el.style.fontSize = `${Math.min((target / natural) * PROBE, maxFont)}px`;
  }
}

/** Welcher Text braucht auf `el` (mit dessen Schrift) die meiste Breite? Stellt Text und Größe wieder her. */
export function widestText(el: HTMLElement, texts: string[]): string {
  const prevSize = el.style.fontSize;
  const prevWidth = el.style.width;
  const prevText = el.textContent;
  el.style.fontSize = `${PROBE}px`;
  el.style.width = "max-content"; // sonst meldet ein Block-Element nur die Containerbreite
  let widest = texts[0] ?? "";
  let best = 0;
  for (const t of texts) {
    el.textContent = t;
    if (el.scrollWidth > best) { best = el.scrollWidth; widest = t; }
  }
  el.textContent = prevText;
  el.style.fontSize = prevSize;
  el.style.width = prevWidth;
  return widest;
}

/** Einpassen jetzt, bei Größenänderung (einmal pro Frame) und sobald die Webfonts da sind. */
export function keepFitted(els: HTMLElement[], maxHeightFrac?: number): void {
  const run = () => fitBlocksToWidth(els, maxHeightFrac);
  let raf = 0;
  addEventListener("resize", () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(run);
  });
  // Mit der Ersatzschrift gemessen wäre die Größe falsch, sobald die echte Schrift einspringt.
  void document.fonts.ready.then(run);
  run();
}

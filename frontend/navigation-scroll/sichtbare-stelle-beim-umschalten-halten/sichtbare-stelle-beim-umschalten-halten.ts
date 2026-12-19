/*
 * Sichtbare Stelle beim Umschalten halten (Inhalt wird länger oder kürzer, der Leser bleibt, wo er war)
 *
 * Wozu:      Ein Schalter blendet in allen Abschnitten zusätzliche Inhalte ein ("Details zeigen",
 *            "Technik-Ansicht"). Alles oberhalb der aktuellen Stelle wird länger, und der Abschnitt,
 *            den man gerade liest, rutscht aus dem Bild. Hier wird die Stelle gehalten: Der Abschnitt
 *            in der Bildschirmmitte steht nach dem Umschalten genau dort, wo er vorher stand.
 * Ablauf:    1. Anker suchen: das Element, das die Bildschirmmitte enthält, sonst das nächstgelegene.
 *            2. Seine Lage auf dem Bildschirm VOR dem Umschalten: Layout-Oberkante (offsetTop-Kette)
 *               minus scrollY. offsetTop statt getBoundingClientRect, weil ein Element, das gerade per
 *               transform hereingleitet (Einblende-Effekt), sonst falsch gemessen wird.
 *            3. Umschalten (eine Klasse am Container: ein Layout, kein Neuzeichnen der Abschnitte).
 *            4. Dieselbe Messung danach; die Differenz per scrollBy({ behavior: "instant" }) ausgleichen.
 *            5. Danach alles neu vermessen lassen, was an Scroll-Positionen hängt (bei GSAP:
 *               ScrollTrigger.refresh()), erst nachdem der neue Zustand gezeichnet ist.
 *            6. Der Container braucht `overflow-anchor: none`, sonst korrigiert der Browser selbst
 *               (Scroll Anchoring) und die Seite springt doppelt.
 * Herkunft:  eigenes Projekt (privat): pages/me/xray.ts
 * Braucht:   nichts; GSAP ScrollTrigger nur, wenn die Seite es nutzt (als afterChange übergeben).
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable sichtbare-stelle-beim-umschalten-halten.ts,
 *            dann sichtbare-stelle-beim-umschalten-halten.html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): mitten in der Seite
 *            ein- und ausgeschaltet, der Abschnitt in der Mitte steht danach auf weniger als 1 px
 *            an derselben Stelle (ohne die Korrektur: mehrere hundert px verschoben); afterChange
 *            läuft einmal pro Umschalten.
 */

/** Das Element, das die Bildschirmmitte enthält, sonst das nächstgelegene. */
function centerItem(items: Iterable<HTMLElement>): HTMLElement | null {
  const mid = innerHeight / 2;
  let best: HTMLElement | null = null;
  let bestDist = Infinity;
  for (const el of items) {
    const r = el.getBoundingClientRect();
    const dist = r.top > mid ? r.top - mid : r.bottom < mid ? mid - r.bottom : 0;
    if (dist < bestDist) { best = el; bestDist = dist; }
  }
  return best;
}

/** Oberkante in der Seite aus dem Layout; transforms (Einblenden, Parallaxe) zählen nicht mit. */
function layoutTop(el: HTMLElement): number {
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
  return y;
}

export interface KeepPlaceOptions {
  /** Kandidaten für den Anker, z. B. alle Abschnitte im Container. */
  items: () => Iterable<HTMLElement>;
  /** Die eigentliche Änderung (Klasse setzen, Inhalt ein-/ausblenden). Muss synchron sein. */
  change: () => void;
  /** Nach dem Zeichnen: z. B. () => ScrollTrigger.refresh(). */
  afterChange?: () => void;
}

/** Führt `change` aus und hält dabei das Element in der Bildschirmmitte an seiner Stelle. */
export function changeKeepingPlace({ items, change, afterChange }: KeepPlaceOptions): void {
  const anchor = centerItem(items());
  const before = anchor ? layoutTop(anchor) - scrollY : 0;
  change();
  if (anchor) {
    // layoutTop liest das Layout: Der Browser rechnet hier einmal synchron neu (gewollt, genau einmal).
    const shift = layoutTop(anchor) - scrollY - before;
    // "instant": Ein globales `scroll-behavior: smooth` würde sonst sichtbar nachgleiten.
    if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: "instant" });
  }
  // rAF + setTimeout: erst nach dem nächsten Zeichnen, dann sind alle Höhen endgültig.
  if (afterChange) requestAnimationFrame(() => setTimeout(afterChange, 0));
}

// ── Beispiel: Schalter, der in einem Container zusätzliche Inhalte einblendet ─────────────
export function initDetailSwitch(container: HTMLElement, button: HTMLButtonElement, afterChange?: () => void): void {
  button.addEventListener("click", () => {
    const on = !container.classList.contains("is-detailed");
    changeKeepingPlace({
      items: () => container.querySelectorAll<HTMLElement>(":scope > section"),
      change: () => {
        container.classList.toggle("is-detailed", on);
        button.setAttribute("aria-pressed", String(on));
      },
      afterChange,
    });
  });
}

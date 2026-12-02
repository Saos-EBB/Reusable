/*
 * Detailpanel unter der aktuellen Grid-Zeile (wie bei Bildersuchen: Klick auf eine Karte, Details
 * öffnen sich unter ihrer Zeile, über die ganze Breite)
 *
 * Wozu:      Ein responsives Kartenraster (1, 2 oder 4 Spalten je nach Breite). Die Details einer Karte
 *            sollen direkt unter ihrer Zeile erscheinen, nicht ganz unten und nicht als Overlay. Das
 *            Panel muss dafür im DOM hinter der LETZTEN Karte dieser Zeile stehen und die ganze Zeile
 *            einnehmen (grid-column: 1 / -1). Welche Karte die letzte ist, hängt von der Spaltenzahl ab,
 *            und die kennt nur das Layout.
 * Ablauf:    1. Spaltenzahl messen: Wie viele Karten haben dieselbe Oberkante wie die erste?
 *               Ein ResizeObserver am Raster misst bei jeder Breitenänderung neu.
 *            2. Index des Panels = letzte Karte der Zeile der gewählten Karte:
 *               min(i + (cols − 1 − i % cols), n − 1).
 *            3. Das Panel wird dorthin verschoben (after()), nicht neu erzeugt; die Karte bekommt
 *               aria-expanded und aria-controls.
 *            4. Ändert sich die Spaltenzahl bei offenem Panel, rutscht es mit.
 * Herkunft:  YourBrand concept-page: src/app/whitelabel/page.tsx (Feature-Raster mit DetailPanel)
 * Braucht:   nichts. Gehört zu detailpanel-unter-grid-zeile.html.
 * Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom,dom.iterable detailpanel-unter-grid-zeile.ts,
 *            dann die .html über einen lokalen Server öffnen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict; mit Playwright (headless Chromium): bei 1100 px (4 Spalten)
 *            steht das Panel nach Klick auf Karte 2 hinter Karte 4 und über voller Breite, in der letzten,
 *            kürzeren Zeile hinter der letzten Karte; Fenster auf 700 px (2 Spalten) → Panel rutscht
 *            hinter Karte 2; zweiter Klick schließt; aria-expanded stimmt.
 *
 * React-Fassung (Original): Spaltenzahl als State aus demselben ResizeObserver, beim Rendern
 *   features.flatMap((f, i) => [<Card …/>, i === panelAfterIdx && <div className="col-span-full"><Panel/></div>])
 * Alternative Messung: getComputedStyle(grid).gridTemplateColumns.split(" ").length (liefert die
 * aufgelösten Spurbreiten, also auch bei repeat(auto-fill, …) die echte Anzahl).
 */

export function initGridDetails(grid: HTMLElement, render: (card: HTMLElement) => string): void {
  const cards = () => [...grid.querySelectorAll<HTMLElement>("[data-card]")];
  const panel = document.createElement("div");
  panel.className = "grid-panel";
  panel.id = `${grid.id || "grid"}-panel`;
  panel.setAttribute("role", "region");
  panel.hidden = true;

  let cols = 1;
  let selected: HTMLElement | null = null;

  const measure = () => {
    const all = cards();
    if (all.length < 2) return (cols = 1);
    const top = all[0].getBoundingClientRect().top;
    let n = 1;
    // < 2 px Toleranz: Subpixel-Rundung bei krummen Breiten
    while (n < all.length && Math.abs(all[n].getBoundingClientRect().top - top) < 2) n++;
    return (cols = n);
  };

  const placePanel = () => {
    if (!selected) return;
    const all = cards();
    const i = all.indexOf(selected);
    const after = Math.min(i + (cols - 1 - (i % cols)), all.length - 1);
    if (panel.previousElementSibling !== all[after]) all[after].after(panel);
  };

  const close = () => {
    selected?.setAttribute("aria-expanded", "false");
    selected = null;
    panel.hidden = true;
  };

  grid.addEventListener("click", (e) => {
    const card = (e.target as Element).closest<HTMLElement>("[data-card]");
    if (!card || !grid.contains(card)) return;
    if (card === selected) return close();
    selected?.setAttribute("aria-expanded", "false");
    selected = card;
    card.setAttribute("aria-expanded", "true");
    card.setAttribute("aria-controls", panel.id);
    panel.innerHTML = render(card);
    panel.setAttribute("aria-label", card.textContent?.trim() ?? "Details");
    panel.hidden = false;
    // Das Panel stört die Messung nicht: Es steht immer HINTER einer vollen Zeile, die erste Zeile
    // bleibt also Karten-only.
    measure();
    placePanel();
  });

  // Breite ändert sich → Spaltenzahl neu → offenes Panel wandert mit.
  new ResizeObserver(() => {
    const before = cols;
    measure();
    if (cols !== before) placePanel();
  }).observe(grid);
  measure();
}

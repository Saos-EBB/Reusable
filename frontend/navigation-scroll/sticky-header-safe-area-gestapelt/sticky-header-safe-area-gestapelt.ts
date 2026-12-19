/*
 * Klebender Header + klebende Filterleiste: Header-Höhe messen statt raten, Pills als Filter
 *
 * Wozu:      Die Filterleiste klebt direkt unter dem Header, ihr `top` muss also dessen Höhe sein.
 *            Das CSS kennt die Höhe als Variable je Breakpoint. Verlässlich ist das nur, solange
 *            niemand die Schrift vergrößert oder ein Link umbricht. Darum misst dieses Skript die
 *            echte Höhe und schreibt sie als CSS-Variable; das CSS nimmt sie, wenn sie da ist.
 * Ablauf:    1. ResizeObserver am Header: bei jeder Größenänderung `--header-total` am <html> setzen.
 *            2. `.filter-bar { top: var(--header-total, <Rechnung>) }` greift automatisch.
 *            3. Pills: ein Klick-Handler am Container, `aria-pressed` wandert, Karten ohne passende
 *               Kategorie bekommen `hidden`.
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/layout.tsx, frontend/app/(app)/shop/ShopView.tsx
 *            (dort stehen die Höhen fest im Klassennamen; das Messen ist die Ergänzung dieses Beispiels)
 * Braucht:   nichts. Geprüft mit TypeScript 6. Gehört zu sticky-header-safe-area-gestapelt.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 sticky-header-safe-area-gestapelt.ts
 *            dann `python3 -m http.server` und http://localhost:8000/sticky-header-safe-area-gestapelt.html
 * Geprüft:   ja, am 2026-11-15 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium):
 *            bei 390x844 ist der Header 2 Zeilen hoch (ca. 117 px), bei 1280x800 eine (ca. 73 px);
 *            nach 1200 px Scrollen steht der Header bei y = 0 und die Filterleiste bündig darunter;
 *            größere Schrift im Header schiebt die Filterleiste mit; Pill „Schals“ lässt 4 Karten übrig;
 *            keine Konsolenfehler.
 */

/** Hält `--header-total` gleich der gemessenen Header-Höhe. Gibt eine Funktion zum Abbauen zurück. */
export function syncHeaderHeight(header: HTMLElement): () => void {
  const write = (): void => {
    // offsetHeight enthält Innenabstand und Rahmen, also auch die Safe-Area im padding-top.
    document.documentElement.style.setProperty('--header-total', `${header.offsetHeight}px`);
  };
  // ResizeObserver statt window.resize: erfasst auch Schriftwechsel, nachgeladene Webfonts und Umbrüche,
  // bei denen sich das Fenster gar nicht ändert.
  const observer = new ResizeObserver(write);
  observer.observe(header);
  write();
  return () => observer.disconnect();
}

/** Pills filtern Karten. Ein Listener am Container reicht für alle Pills (auch später eingefügte). */
export function initCategoryPills(pills: HTMLElement, cards: Iterable<HTMLElement>): void {
  pills.addEventListener('click', (event) => {
    const pill = (event.target as HTMLElement).closest<HTMLElement>('[data-filter]');
    if (!pill) return;
    const wanted = pill.dataset.filter ?? '';
    for (const other of pills.querySelectorAll('[data-filter]')) {
      // aria-pressed ist zugleich der Zustand fürs CSS: kein zweites Klassen-Flag, das abweichen kann.
      other.setAttribute('aria-pressed', String(other === pill));
    }
    for (const card of cards) card.hidden = wanted !== '' && card.dataset.category !== wanted;
  });
}

const header = document.querySelector<HTMLElement>('.shop-header');
if (header) syncHeaderHeight(header);

const pills = document.querySelector<HTMLElement>('.pills');
if (pills) initCategoryPills(pills, document.querySelectorAll<HTMLElement>('.card'));

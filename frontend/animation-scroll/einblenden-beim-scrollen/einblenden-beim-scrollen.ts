/*
 * Einblenden beim Scrollen mit IntersectionObserver (TypeScript, mit Aufräumfunktion)
 *
 * Wozu:      Typisierte, wiederverwendbare Fassung: beobachtet alle Marker-Elemente unter
 *            einer Wurzel und gibt eine Funktion zum Abbauen zurück. Die braucht man, sobald
 *            die Wurzel wieder verschwinden kann (SPA-Seitenwechsel, React-Effect).
 * Ablauf:    1. revealOnScroll(root) legt einen Observer an und beobachtet root's `.reveal`-Elemente.
 *            2. Beim ersten Sichtbarwerden: Klasse `is-visible` setzen, Element abmelden.
 *            3. Die zurückgegebene Funktion trennt den Observer (disconnect).
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/useReveal.ts; eigenes Projekt (privat): src/ui.ts
 * Braucht:   nichts zur Laufzeit; geprüft mit tsc 6.0.2.
 * Starten:   npx tsc --target es2022 --module es2022 --outDir build einblenden-beim-scrollen.ts
 *            (--outDir, weil im Ordner schon eine handgeschriebene .js gleichen Namens liegt),
 *            dann build/einblenden-beim-scrollen.js statt der .js in die HTML-Seite einbinden.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium): gebaute
 *            Datei anstelle der .js in einblenden-beim-scrollen.html geladen, gleiches Verhalten.
 *
 * Als React-Hook ist es derselbe Code in einem Effect:
 *   useEffect(() => (ref.current ? revealOnScroll(ref.current) : undefined), [ref]);
 * Die Rückgabe von revealOnScroll ist genau die Cleanup-Funktion, die useEffect erwartet.
 */

interface RevealOptions {
  selector?: string;
  visibleClass?: string;
  threshold?: number;
  rootMargin?: string;
}

function revealOnScroll(
  root: ParentNode = document,
  {
    selector = ".reveal",
    visibleClass = "is-visible",
    threshold = 0.12,
    rootMargin = "0px 0px -8% 0px", // erst auslösen, wenn das Element ein Stück im Bild ist
  }: RevealOptions = {},
): () => void {
  const elements = root.querySelectorAll<HTMLElement>(selector);

  // Sehr alte Browser ohne IntersectionObserver: lieber alles zeigen als alles verstecken.
  if (!("IntersectionObserver" in window)) {
    elements.forEach((el) => el.classList.add(visibleClass));
    return () => {};
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue; // feuert auch direkt nach observe()
        entry.target.classList.add(visibleClass);
        observer.unobserve(entry.target); // einmalig; die Klasse wird nie wieder entfernt
      }
    },
    { threshold, rootMargin },
  );

  elements.forEach((el) => observer.observe(el));
  return () => observer.disconnect();
}

revealOnScroll();

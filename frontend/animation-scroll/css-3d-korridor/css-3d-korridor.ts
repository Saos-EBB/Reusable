/*
 * Ein-Punkt-Perspektive nur mit CSS-3D: Fluchtpunkt beim Scrollen mitführen
 *
 * Wozu:      Der Korridor (css-3d-korridor.css) ist so hoch wie seine ganze Sektion und
 *            scrollt mit der Seite. `perspective-origin: 50% 50%` läge dann in der Mitte der
 *            ganzen Sektion, nicht in der Mitte des Bildschirms: Decke und Boden sähen fast
 *            überall falsch gekippt aus. Wie in einem echten Gang muss der Fluchtpunkt auf
 *            Augenhöhe liegen, also in der Mitte des gerade sichtbaren Ausschnitts.
 * Ablauf:    1. Lage und Höhe der Sektion einmal messen (und bei resize neu).
 *            2. Bei jedem Scroll-Ereignis nur rechnen: Wo liegt die Bildschirmmitte,
 *               ausgedrückt in Prozent der Sektionshöhe?
 *            3. Diesen Wert als perspective-origin schreiben.
 * Herkunft:  eigenes Projekt (privat): src/about/elevator.ts (trackElevatorPerspective)
 * Braucht:   nichts zur Laufzeit. Im Original liefern lenis das Scroll-Ereignis und
 *            GSAP ScrollTrigger das "refresh"; hier reichen scroll und resize des Fensters.
 * Starten:   npx tsc --target es2022 --module es2022 css-3d-korridor.ts
 *            dann css-3d-korridor.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium).
 */

function trackCorridorPerspective(section: HTMLElement): () => void {
  const corridor = section.querySelector<HTMLElement>(".corridor");
  if (!corridor) return () => {};

  // Gemessen wird nur hier, nicht pro Frame: getBoundingClientRect() erzwingt Layout.
  // Lage im Dokument (rect.top + scrollY) hängt nicht von der Scroll-Position ab,
  // also lässt sich daraus später ohne neue Messung rechnen.
  let sectionTop = 0;
  let sectionHeight = 1;
  const measure = () => {
    const rect = section.getBoundingClientRect();
    sectionTop = rect.top + window.scrollY;
    sectionHeight = rect.height || 1; // nie durch 0 teilen
    update();
  };

  const update = () => {
    const topInViewport = sectionTop - window.scrollY;
    // Bildschirmmitte relativ zur Sektion, in Prozent ihrer Höhe.
    // Werte unter 0 oder über 100 sind erlaubt: Dann liegt der Fluchtpunkt außerhalb,
    // was genau stimmt, solange die Sektion erst herein- oder schon hinausscrollt.
    const originY = ((window.innerHeight / 2 - topInViewport) / sectionHeight) * 100;
    corridor.style.perspectiveOrigin = `50% ${originY}%`;
  };

  // passive: der Handler ruft nie preventDefault(), der Browser muss nicht auf ihn warten.
  window.addEventListener("scroll", update, { passive: true });
  window.addEventListener("resize", measure);
  measure();

  // Fallstrick aus dem Original: Wird die Sektion per JS angepinnt (ScrollTrigger pin),
  // steht sie ab dem Pin-Start still; dann darf hier nicht weiter mit
  // `sectionTop - scrollY` gerechnet werden, sondern mit der festen Pin-Position.

  return () => {
    window.removeEventListener("scroll", update);
    window.removeEventListener("resize", measure);
  };
}

const corridorSection = document.querySelector<HTMLElement>(".corridor-section");
if (corridorSection) trackCorridorPerspective(corridorSection);

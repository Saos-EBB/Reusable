/*
 * Liste auf einem „Rad": Einträge kippen beim Scrollen über die Bildschirmkante weg
 *
 * Wozu:      Ein günstiger 3D-Effekt für lange Listen: Der Eintrag in der Bildschirmmitte
 *            liegt flach, darüber kippt er nach hinten weg, darunter rollt er von hinten
 *            herauf. Kostet pro Eintrag nur ein transform und eine opacity.
 * Ablauf:    1. Bei scroll/resize EINEN Frame anfordern (nicht pro Ereignis rechnen).
 *            2. Im Frame je Eintrag: Abstand seiner Mitte zur Bildschirmmitte, normiert auf
 *               -1 (oberer Rand) bis +1 (unterer Rand).
 *            3. Innerhalb einer flachen Zone um die Mitte bleibt der Eintrag unverändert;
 *               außerhalb wachsen Kippwinkel, Tiefe und Durchsichtigkeit.
 *            4. Steht die Seite still, läuft nichts.
 * Herkunft:  eigenes Projekt (privat): src/projects/project-wheel.ts
 * Braucht:   nichts zur Laufzeit. (Im Original glättet lenis das Scrollen; der Effekt hängt
 *            aber am normalen scroll-Ereignis des Fensters und braucht lenis nicht.)
 * Starten:   npx tsc --target es2022 --module es2022 scroll-rad-liste.ts
 *            dann scroll-rad-liste.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium).
 */

const MAX_TILT = 38;    // Grad am Bildschirmrand
const DEPTH = 90;       // px nach hinten am Bildschirmrand
// Anteil der halben Bildschirmhöhe um die Mitte, in dem ein Eintrag flach bleibt.
// Ohne diese Zone wäre nur exakt ein Punkt flach und der gerade gelesene Eintrag
// würde bei jeder kleinen Scroll-Bewegung wackeln.
const FLAT_ZONE = 0.25;

function initWheelList(root: HTMLElement): () => void {
  // Reduzierte Bewegung: gar nichts anfassen, die Liste bleibt flach.
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};

  const items = Array.from(root.querySelectorAll<HTMLElement>(".wheel-item"));
  if (items.length === 0) return () => {};

  let queued = false;

  const update = () => {
    queued = false;
    const half = window.innerHeight / 2;

    // Erst alles lesen, dann alles schreiben. Abwechselnd lesen und schreiben würde den
    // Browser zwingen, das Layout pro Eintrag neu zu berechnen ("layout thrashing").
    // Unser eigenes transform dreht und schiebt den Eintrag um seine eigene Mitte, die
    // Mitte des gemessenen Rechtecks bleibt also dort, wo das Layout sie hingestellt hat.
    const centers = items.map((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });

    items.forEach((el, i) => {
      // -1 am oberen Rand, 0 in der Mitte, +1 am unteren Rand; begrenzt, damit weit
      // entfernte Einträge nicht beliebig weiterkippen.
      const d = Math.max(-1.6, Math.min(1.6, (centers[i]! - half) / half));
      // 0 in der flachen Zone, 1 am Bildschirmrand, bis 1.4 knapp außerhalb.
      const amount = Math.min(Math.max(0, Math.abs(d) - FLAT_ZONE) / (1 - FLAT_ZONE), 1.4);
      // Vorzeichen: oben (d < 0) kippt die Oberkante nach hinten, unten die Unterkante.
      const tilt = -Math.sign(d) * amount * MAX_TILT;
      // perspective() als Teil des transform: Jeder Eintrag hat seinen eigenen Fluchtpunkt
      // in seiner Mitte. Ein `perspective` am Elternteil ergäbe einen gemeinsamen Fluchtpunkt
      // und die Einträge würden zusätzlich seitlich verzerrt.
      el.style.transform = `perspective(900px) translateZ(${-amount * DEPTH}px) rotateX(${tilt}deg)`;
      // Erst ein Stück außerhalb der flachen Zone ausblenden, sonst wirkt alles blass.
      el.style.opacity = String(Math.max(0, 1 - Math.max(0, amount - 0.35) * 0.9));
    });
  };

  // scroll feuert öfter als der Bildschirm zeichnet. Das Flag sorgt dafür, dass pro Frame
  // höchstens einmal gerechnet wird, und es läuft keine Dauerschleife, wenn nichts passiert.
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  };

  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue, { passive: true });
  update(); // Anfangszustand, bevor zum ersten Mal gescrollt wird

  return () => {
    window.removeEventListener("scroll", queue);
    window.removeEventListener("resize", queue);
    for (const el of items) { el.style.transform = ""; el.style.opacity = ""; }
  };
}

const wheelRoot = document.querySelector<HTMLElement>(".wheel");
if (wheelRoot) initWheelList(wheelRoot);

/*
 * Header und Footer am Handy: folgen der Scroll-Richtung, mit Hysterese gegen Flackern
 *
 * Wozu:      Auf dem Handy gibt es kein Hover, mit dem man eine versteckte Leiste hervorholen könnte.
 *            Darum folgen Kopf- und Fußleiste der Scroll-Richtung: runter = weg (Platz für Inhalt),
 *            hoch = wieder da. Die Richtung kippt erst nach 12 px Weg in dieselbe Richtung, sonst
 *            lässt jeder wackelnde Finger die Leisten flackern. Ganz oben ist der Header immer da,
 *            ganz unten der Footer.
 * Ablauf:    1. Einmal beim Laden entscheiden, ob die Seite „mobil“ ist; dann Klasse `lite` ans <html>.
 *            2. Bei jedem Scroll-Ereignis: dy = neue Position minus letzte Position.
 *            3. `travel` summiert dy, solange das Vorzeichen gleich bleibt; bei Richtungswechsel
 *               beginnt die Summe mit dem neuen dy von vorn.
 *            4. Erst wenn |travel| >= FLIP_PX ist, wird die Richtung übernommen (`up`).
 *            5. Header sichtbar: ganz oben ODER Richtung hoch.
 *               Footer sichtbar: ganz unten ODER (Richtung hoch UND nicht ganz oben).
 *            6. Das Ergebnis landet nur als Klasse `is-visible` an den Leisten; die Bewegung macht das CSS.
 * Herkunft:  eigenes Projekt (privat): src/scroll/edge-nav.ts (initDirectionalNav), src/style.css
 * Braucht:   nichts. Geprüft mit Node 22, TypeScript 6. Das Original hängt am Scroll-Ereignis der
 *            Smooth-Scroll-Bibliothek lenis (lenis.scroll / lenis.limit); hier reicht window.scrollY.
 *            Gehört zu rand-leisten-mobil-mit-hysterese.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 rand-leisten-mobil-mit-hysterese.ts
 *            (erzeugt die .js neben der HTML-Datei), dann `python3 -m http.server` und
 *            http://localhost:8000/rand-leisten-mobil-mit-hysterese.html schmal öffnen.
 *            Nur die Rechenlogik mit Assertions: node rand-leisten-mobil-mit-hysterese.ts
 * Geprüft:   ja, am 2026-11-15 mit `node rand-leisten-mobil-mit-hysterese.ts`, `tsc --strict` und,
 *            übersetzt, mit Playwright 1.63 (headless Chromium). 390x844: oben nur Header; 300 px
 *            runter: beide weg; 6 px hoch: bleiben weg; weitere 20 px hoch: beide da; Seitenende:
 *            nur Footer; Seitenanfang: nur Header. 1280x800: beide Leisten bleiben stehen.
 *            Keine Konsolenfehler.
 */

/** So viel Weg in EINE Richtung, bis die Richtung als gewechselt gilt. Kleiner = nervöser, größer = träge. */
const FLIP_PX = 12;
/** Innerhalb dieses Abstands vom Seitenanfang bzw. -ende gilt „ganz oben“ bzw. „ganz unten“. */
const EDGE_PX = 60;

export interface BarVisibility {
  header: boolean;
  footer: boolean;
}

/**
 * Die reine Entscheidung, ohne DOM. So lässt sie sich ohne Browser prüfen und an jede Scroll-Quelle
 * hängen (window, ein scrollender Container, eine Smooth-Scroll-Bibliothek).
 *
 * @param startY Scroll-Position beim Start. Wichtig nach einem Reload mitten in der Seite: mit 0
 *               gestartet sähe der erste Aufruf einen riesigen Sprung nach unten.
 */
export function createDirectionTracker(startY: number): (y: number, limit: number) => BarVisibility {
  let lastY = startY;
  let travel = 0; // Weg in der aktuellen Richtung, mit Vorzeichen (+ = runter)
  let up = true; // Start: Leisten sind da

  return (rawY, limit) => {
    // iOS federt über den Rand hinaus (Gummiband): scrollY wird kurz negativ oder größer als limit.
    // Ohne Klemmen zählt das Zurückfedern am Seitenende als „hochgescrollt“ und der Header springt herein.
    const y = Math.min(Math.max(rawY, 0), Math.max(limit, 0));
    const dy = y - lastY;
    lastY = y;

    if (dy !== 0) {
      // Gleiches Vorzeichen: weiter aufsummieren. Anderes Vorzeichen (oder travel noch 0): neu beginnen.
      // Dadurch braucht es FLIP_PX am Stück; drei Pixel hoch und zwei runter ergeben nie einen Wechsel.
      travel = Math.sign(dy) === Math.sign(travel) ? travel + dy : dy;
      if (Math.abs(travel) >= FLIP_PX) up = travel < 0;
    }

    const atTop = y <= EDGE_PX;
    const atBottom = limit - y <= EDGE_PX;
    return {
      header: atTop || up,
      // `!atTop`: ganz oben (Startbild) soll der Footer nicht über dem Inhalt liegen. Wer ihn dort
      // auch will, lässt die Bedingung weg. Auf sehr kurzen Seiten greift ohnehin `atBottom`.
      footer: atBottom || (up && !atTop),
    };
  };
}

/** Verdrahtung mit der Seite. Gibt eine Funktion zum Abbauen zurück (z. B. für SPA-Seitenwechsel). */
export function initDirectionalBars(header: HTMLElement, footer: HTMLElement): () => void {
  const track = createDirectionTracker(window.scrollY);

  function render(): void {
    // Jedes Mal neu ausrechnen: die Seitenhöhe ändert sich (Bilder laden nach), und am Handy ändert
    // sich innerHeight, wenn die Adressleiste des Browsers ein- oder ausfährt.
    const limit = document.documentElement.scrollHeight - window.innerHeight;
    const state = track(window.scrollY, limit);
    // Nur Klassen schalten. toggle mit gleichem Wert ändert nichts am DOM, kostet also pro Ereignis fast nichts.
    header.classList.toggle('is-visible', state.header);
    footer.classList.toggle('is-visible', state.footer);
  }

  // passive: der Handler ruft nie preventDefault auf; so muss der Browser vor dem Scrollen nicht auf ihn warten.
  window.addEventListener('scroll', render, { passive: true });
  window.addEventListener('resize', render);
  render(); // Anfangszustand, bevor das erste Mal gescrollt wird

  return () => {
    window.removeEventListener('scroll', render);
    window.removeEventListener('resize', render);
  };
}

/**
 * „Mobil“ heißt hier: kein Hover möglich oder schmales Fenster. Einmal beim Laden entschieden, wie im
 * Original: wer das Fenster später zieht, behält die Variante. Soll es mitgehen, auf das
 * `change`-Ereignis von matchMedia hören und initDirectionalBars auf- bzw. abbauen.
 */
function isLitePage(): boolean {
  return window.matchMedia('(hover: none), (max-width: 820px)').matches;
}

if (typeof document !== 'undefined') {
  const header = document.querySelector<HTMLElement>('[data-bar="top"]');
  const footer = document.querySelector<HTMLElement>('[data-bar="bottom"]');
  if (header && footer && isLitePage()) {
    // Erst die Klassen setzen, dann `lite`: sonst wäre der Header für einen Frame versteckt und glitte herein.
    initDirectionalBars(header, footer);
    document.documentElement.classList.add('lite');
  }
} else {
  // ---------- Demo ohne Browser: node rand-leisten-mobil-mit-hysterese.ts ----------
  const assert = (ok: boolean, what: string): void => {
    if (!ok) throw new Error('Fehlgeschlagen: ' + what);
  };
  const LIMIT = 2000;
  const track = createDirectionTracker(0);

  let s = track(0, LIMIT);
  assert(s.header && !s.footer, 'ganz oben: Header da, Footer nicht');

  s = track(300, LIMIT);
  assert(!s.header && !s.footer, 'runtergescrollt: beide weg');

  // Wackeln: 5 hoch, 3 runter, 5 hoch. Nie 12 px am Stück, also kein Wechsel.
  for (const y of [295, 298, 293]) s = track(y, LIMIT);
  assert(!s.header && !s.footer, 'Wackeln unter der Schwelle ändert nichts');

  // Der letzte Wackler (298 -> 293) zählt schon als 5 px hoch. Weiter in dieselbe Richtung, in kleinen Schritten:
  s = track(289, LIMIT);
  assert(!s.header, '9 px hoch reichen noch nicht');
  s = track(286, LIMIT);
  assert(s.header && s.footer, '12 px hoch am Stück, auch in mehreren Schritten: beide da');

  s = track(LIMIT, LIMIT);
  assert(!s.header && s.footer, 'Seitenende: Footer bleibt trotz Richtung runter');

  // Gummiband am Seitenende: über das Limit hinaus und zurück darf nicht als „hoch“ zählen.
  track(LIMIT + 80, LIMIT);
  s = track(LIMIT, LIMIT);
  assert(!s.header, 'Zurückfedern am Ende holt den Header nicht');

  s = track(0, LIMIT);
  assert(s.header && !s.footer, 'wieder ganz oben');

  // Reload mitten in der Seite: mit der echten Startposition gibt es keinen Phantom-Sprung.
  s = createDirectionTracker(900)(900, LIMIT);
  assert(s.header && s.footer, 'Start mitten in der Seite: beide da');

  // Seite kürzer als das Fenster: nichts zu scrollen, beide sichtbar.
  s = createDirectionTracker(0)(0, -100);
  assert(s.header && s.footer, 'kurze Seite: beide da');

  console.log('Alle Prüfungen bestanden.');
}

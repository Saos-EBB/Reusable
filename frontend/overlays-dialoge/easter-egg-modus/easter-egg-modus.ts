/*
 * Versteckter Modus: Klickfolge aufs Logo, Rätsel-Overlay mit Schreibmaschinen-Zitat, eigener Zustand (Vanilla)
 *
 * Wozu:      Ein Easter Egg: wer das Logo sechsmal schnell anklickt, bekommt ein schwarzes Overlay,
 *            in dem sich ein Filmzitat tippt. Der Filmtitel ist das Lösungswort und schaltet einen
 *            Modus frei (eigenes Farbschema, zusätzlicher Menüpunkt), der sich im Browser merkt.
 * Ablauf:    1. onClickSequence(): Klicks zählen; nach 3 s ohne Klick beginnt die Zählung neu.
 *               Alternative: onHold(), Element eine Zeit lang gedrückt halten.
 *            2. Zeremonie: Logo bebt 600 ms, dann öffnet das Overlay.
 *            3. Overlay: zufälliges Rätsel wählen, ein Zitat Zeichen für Zeichen tippen (40 ms).
 *            4. Enter prüft die Eingabe (klein geschrieben, ohne Leerzeichen). Falsch: Feld wackelt
 *               450 ms, nächstes Zitat. Die Zitate kommen in gemischter Reihenfolge ohne Wiederholung.
 *            5. Richtig: Modus in localStorage merken und Klasse `secret-mode` an <html> setzen.
 * Herkunft:  YourBrand: frontend/components/nav/HiddenShortcut.tsx, frontend/components/HiddenEntryOverlay.tsx,
 *            frontend/lib/store/hiddenStore.ts, frontend/hooks/useHiddenZone.ts;
 *            b2b-cv: lib/easter/useEasterEgg.ts (Zeremonie); eigenes Projekt (privat): JavaScript/Header.js (Halten-Geste, Z. 15-41)
 * Braucht:   nichts. Geprüft mit TypeScript 6. Gehört zu easter-egg-modus.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 easter-egg-modus.ts
 *            dann `python3 -m http.server` und http://localhost:8000/easter-egg-modus.html
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): fünf Klicks öffnen nichts, sechs schnelle Klicks öffnen das Overlay,
 *            drei Klicks + Pause + drei Klicks nicht; das Zitat tippt sich vollständig; falsche Eingabe
 *            wackelt, leert das Feld, gibt den Fokus zurück und zeigt ein anderes Zitat; das Lösungswort
 *            (auch mit Großbuchstaben und Leerzeichen) schaltet den Modus frei, er überlebt ein Neuladen
 *            und lässt sich verlassen; Halten öffnet, kurzes Antippen nicht; Esc schließt; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Das Lösungswort steht im ausgelieferten Code. Das ist Spielerei, KEIN Schutz. Was wirklich
 *    geheim sein soll, prüft der Server.
 *  - Jeder Timer braucht sein Gegenstück: der Tipp-Timer muss beim Schließen und vor dem nächsten Zitat
 *    gestoppt werden, sonst tippen zwei Zitate durcheinander.
 *  - Die Halten-Geste muss abbrechen, wenn der Finger das Element verlässt oder das System die Geste
 *    übernimmt (`pointerleave`, `pointercancel`), sonst löst ein Scrollen über das Logo aus.
 *  - localStorage kann werfen (privater Modus): dann gilt der Modus nur bis zum Neuladen.
 */

const CLICKS_NEEDED = 6;
const CLICK_WINDOW_MS = 3000;
const HOLD_MS = 2000;
const BREAK_MS = 600;
const TYPE_MS = 40;
const SHAKE_MS = 450; // = Dauer der CSS-Animation .is-wrong
const STORAGE_KEY = 'secret-mode';

interface Puzzle {
  /** Klein geschrieben, ohne Leerzeichen: so wird auch die Eingabe verglichen. */
  answer: string;
  quotes: string[];
}

const PUZZLES: Puzzle[] = [
  { answer: 'casablanca', quotes: ["Here's looking at you, kid.", "We'll always have Paris.", 'Round up the usual suspects.'] },
  { answer: 'jaws', quotes: ["You're gonna need a bigger boat.", "That's some bad hat, Harry.", 'This shark, swallow you whole.'] },
];

// ---------- Auslöser ----------

/** Ruft `fn`, wenn `needed` Klicks mit höchstens `windowMs` Abstand aufeinander folgen. */
export function onClickSequence(element: HTMLElement, needed: number, windowMs: number, fn: () => void): void {
  let count = 0;
  let resetTimer = 0;
  element.addEventListener('click', () => {
    window.clearTimeout(resetTimer);
    count += 1;
    if (count >= needed) {
      count = 0;
      fn();
    } else {
      // Der Timer startet mit JEDEM Klick neu: es zählt der Abstand zwischen zwei Klicks, nicht die Gesamtzeit.
      resetTimer = window.setTimeout(() => {
        count = 0;
      }, windowMs);
    }
  });
}

/** Ruft `fn`, wenn das Element `ms` lang gedrückt bleibt. Pointer-Events decken Maus und Finger ab. */
export function onHold(element: HTMLElement, ms: number, fn: () => void): void {
  let timer = 0;
  const cancel = (): void => {
    window.clearTimeout(timer);
    timer = 0;
  };
  element.addEventListener('pointerdown', () => {
    if (timer) return; // zweiter Finger: läuft schon
    timer = window.setTimeout(() => {
      timer = 0;
      fn();
    }, ms);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) element.addEventListener(type, cancel);
}

// ---------- Zustand des Modus ----------

function readUnlocked(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setUnlocked(unlocked: boolean): void {
  try {
    if (unlocked) localStorage.setItem(STORAGE_KEY, '1');
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nicht speicherbar: gilt dann nur für diese Seite
  }
  // Eine Klasse an <html> reicht: das CSS tauscht Farben und zeigt `.secret-only`.
  document.documentElement.classList.toggle('secret-mode', unlocked);
}

// ---------- Hilfen ----------

const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Indizes 0..length-1 in zufälliger Reihenfolge (Fisher-Yates: jede Reihenfolge gleich wahrscheinlich). */
function shuffledIndices(length: number): number[] {
  const indices = Array.from({ length }, (_, index) => index);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

// ---------- Overlay ----------

export function initSecretOverlay(overlay: HTMLElement, onSolved: () => void): { open: () => void; close: () => void } {
  const textElement = overlay.querySelector<HTMLElement>('.secret-text')!;
  const caret = overlay.querySelector<HTMLElement>('.secret-caret')!;
  const input = overlay.querySelector<HTMLInputElement>('.secret-input')!;

  let puzzle = PUZZLES[0];
  let remaining: number[] = []; // noch nicht gezeigte Zitate; pop() nimmt das nächste
  let typeTimer = 0;
  let shakeTimer = 0;
  let opener: HTMLElement | null = null;

  const typeQuote = (quote: string): void => {
    window.clearTimeout(typeTimer);
    let position = 0;
    const step = (): void => {
      textElement.textContent = quote.slice(0, position);
      caret.hidden = position >= quote.length; // Cursor nur, solange getippt wird
      if (position < quote.length) {
        position += 1;
        typeTimer = window.setTimeout(step, TYPE_MS);
      }
    };
    step();
  };

  const nextQuote = (): void => {
    // Erst wenn alle Zitate dran waren, wird neu gemischt. So wiederholt sich keines zu früh.
    if (remaining.length === 0) remaining = shuffledIndices(puzzle.quotes.length);
    typeQuote(puzzle.quotes[remaining.pop()!]);
  };

  const close = (): void => {
    if (overlay.hidden) return;
    window.clearTimeout(typeTimer);
    window.clearTimeout(shakeTimer);
    input.classList.remove('is-wrong');
    overlay.hidden = true;
    opener?.focus();
  };

  const open = (): void => {
    if (!overlay.hidden) return;
    opener = document.activeElement as HTMLElement | null;
    puzzle = PUZZLES[Math.floor(Math.random() * PUZZLES.length)]; // ein Rätsel pro Öffnen
    remaining = [];
    input.value = '';
    overlay.hidden = false;
    nextQuote();
    input.focus();
  };

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const normalized = input.value.toLowerCase().replace(/\s+/g, '');
    input.value = '';

    if (normalized === puzzle.answer) {
      close();
      onSolved();
      return;
    }

    // Klasse entfernen, Layout lesen, Klasse setzen: nur so startet die Animation bei der zweiten
    // falschen Eingabe in Folge noch einmal von vorn.
    input.classList.remove('is-wrong');
    void input.offsetWidth;
    input.classList.add('is-wrong');
    window.clearTimeout(shakeTimer);
    shakeTimer = window.setTimeout(() => {
      input.classList.remove('is-wrong');
      input.focus();
    }, SHAKE_MS);
    nextQuote();
  });

  overlay.querySelector('.secret-close')!.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });

  return { open, close };
}

// ---------- Demo: alles verdrahten ----------

setUnlocked(readUnlocked()); // gemerkten Modus beim Laden anwenden

const logo = document.querySelector<HTMLElement>('#logo')!;
const overlay = initSecretOverlay(document.querySelector<HTMLElement>('.secret-overlay')!, () => setUnlocked(true));

/** Zeremonie: erst bebt das Logo, dann kommt das Overlay. async/await statt verschachtelter Timeouts. */
async function enter(): Promise<void> {
  logo.classList.add('is-breaking');
  await wait(BREAK_MS);
  logo.classList.remove('is-breaking');
  overlay.open();
}

onClickSequence(logo, CLICKS_NEEDED, CLICK_WINDOW_MS, () => void enter());
onHold(document.querySelector<HTMLElement>('#hold')!, HOLD_MS, () => void enter());
document.querySelector('#lock')!.addEventListener('click', () => setUnlocked(false));

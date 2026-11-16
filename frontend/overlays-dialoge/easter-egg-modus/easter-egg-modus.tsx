/*
 * Versteckter Modus in React: Klickfolge aufs Logo, Rätsel-Overlay, kleiner persistierter Store
 *
 * Wozu:      Dasselbe Easter Egg wie in der .ts, als React-Komponenten. Logo und Overlay liegen an
 *            verschiedenen Stellen im Baum (Navigation bzw. Layout) und teilen sich den Zustand über
 *            einen winzigen Store außerhalb von React.
 * Ablauf:    1. Store: `{ unlocked, overlayOpen }`, gelesen mit `useSyncExternalStore`. Nur `unlocked`
 *               wird in localStorage gemerkt.
 *            2. <SecretLogo>: zählt Klicks in einem Ref; nach 3 s Pause beginnt die Zählung neu.
 *               Beim sechsten Klick öffnet es das Overlay.
 *            3. <SecretOverlay>: wird nur gerendert, solange es offen ist. Jedes Öffnen mountet es neu
 *               und wählt damit ein neues Rätsel.
 *            4. Schreibmaschine: ein Zustand `typed` (Anzahl Zeichen) und ein Effekt, der ihn alle 40 ms
 *               um eins erhöht, bis das Zitat fertig ist.
 *            5. Falsche Eingabe: Wackel-Klasse für 450 ms, nächstes Zitat. Richtig: `unlock()`.
 *            6. <SecretModeClass>: setzt die Klasse `secret-mode` an <html>.
 * Herkunft:  YourBrand: frontend/components/nav/HiddenShortcut.tsx, frontend/components/HiddenEntryOverlay.tsx,
 *            frontend/lib/store/hiddenStore.ts (dort zustand mit `persist`), frontend/hooks/useHiddenZone.ts
 * Braucht:   react 19 (geprüft mit 19.x); Klassen aus easter-egg-modus.css. Kein zustand nötig.
 * Starten:   In ein React-Projekt legen:
 *              <SecretModeClass /> <SecretLogo>Marke</SecretLogo> … <SecretOverlay />
 *              const { unlocked } = useSecretStore();   // z. B. für einen zusätzlichen Menüpunkt
 *            In Next.js gehört 'use client' in die erste Zeile.
 * Geprüft:   ja, am 2026-11-16: `tsc --noEmit --strict`, mit esbuild gebündelt und mit Playwright 1.63
 *            (headless Chromium, 390x844 und 1280x800) in <StrictMode> geladen: sechs Klicks öffnen das
 *            Overlay, fünf nicht; Zitat tippt sich vollständig; falsche Eingabe wackelt und wechselt das
 *            Zitat, der Fokus kommt zurück; das Lösungswort schaltet frei (Klasse an <html>, Menüpunkt
 *            da), auch nach Neuladen; lock() nimmt es zurück; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Das Lösungswort steht im Client-Code. Spielerei, kein Schutz.
 *  - Der Klickzähler gehört in ein Ref, nicht in den State oder Store: er ändert nichts an der Anzeige,
 *    und mit State liest der Handler bei schnellen Klicks einen veralteten Wert.
 *  - Jeder Timer wird im Aufräumen seines Effekts gelöscht. Sonst setzt ein Timeout State an einer
 *    Komponente, die es nicht mehr gibt, oder zwei Tipp-Timer laufen gleichzeitig.
 *  - Zufall nicht direkt beim Rendern würfeln, sondern in der Startfunktion von useState: die läuft
 *    nur beim Mounten, das Rätsel bleibt über alle Renders dasselbe.
 *  - Server-Rendering: localStorage gibt es dort nicht. `useSyncExternalStore` bekommt deshalb einen
 *    dritten Parameter (Zustand auf dem Server = gesperrt); React gleicht nach dem Hydrieren selbst an.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';

const CLICKS_NEEDED = 6;
const CLICK_WINDOW_MS = 3000;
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

// ---------- Store: ein Objekt, eine Liste von Zuhörern ----------

interface SecretState {
  unlocked: boolean;
  overlayOpen: boolean;
}

const SERVER_STATE: SecretState = { unlocked: false, overlayOpen: false };

function readUnlocked(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false; // auf dem Server oder bei gesperrtem Storage
  }
}

let state: SecretState = { unlocked: readUnlocked(), overlayOpen: false };
const listeners = new Set<() => void>();

function setState(patch: Partial<SecretState>): void {
  // Immer ein NEUES Objekt: useSyncExternalStore vergleicht per Identität.
  state = { ...state, ...patch };
  if (patch.unlocked !== undefined) {
    try {
      if (patch.unlocked) localStorage.setItem(STORAGE_KEY, '1');
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // nicht speicherbar: gilt bis zum Neuladen
    }
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSecretStore(): SecretState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER_STATE,
  );
}

export const openOverlay = (): void => setState({ overlayOpen: true });
export const closeOverlay = (): void => setState({ overlayOpen: false });
export const unlock = (): void => setState({ unlocked: true, overlayOpen: false });
export const lock = (): void => setState({ unlocked: false });

// ---------- Auslöser ----------

export function SecretLogo({ children }: { children: ReactNode }) {
  const count = useRef(0);
  const resetTimer = useRef(0);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  function handleClick() {
    window.clearTimeout(resetTimer.current);
    count.current += 1;
    if (count.current >= CLICKS_NEEDED) {
      count.current = 0;
      openOverlay();
    } else {
      // Startet mit jedem Klick neu: es zählt der Abstand zwischen zwei Klicks.
      resetTimer.current = window.setTimeout(() => {
        count.current = 0;
      }, CLICK_WINDOW_MS);
    }
  }

  return (
    <button type="button" className="logo" onClick={handleClick}>
      {children}
    </button>
  );
}

/** Setzt die Klasse an <html>; das CSS tauscht daraufhin die Farbvariablen. Rendert nichts. */
export function SecretModeClass() {
  const { unlocked } = useSecretStore();
  useEffect(() => {
    document.documentElement.classList.toggle('secret-mode', unlocked);
  }, [unlocked]);
  return null;
}

// ---------- Overlay ----------

/** Indizes 0..length-1 in zufälliger Reihenfolge (Fisher-Yates). */
function shuffledIndices(length: number): number[] {
  const indices = Array.from({ length }, (_, index) => index);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}

export function SecretOverlay() {
  const { overlayOpen } = useSecretStore();
  // Eigene innere Komponente: beim Schließen wird sie entfernt, beim Öffnen neu gemountet.
  // Damit beginnen Rätsel, Tippstand und Eingabe jedes Mal von vorn, ohne etwas zurückzusetzen.
  return overlayOpen ? <SecretScreen /> : null;
}

function SecretScreen() {
  const [puzzle] = useState(() => PUZZLES[Math.floor(Math.random() * PUZZLES.length)]);
  // Reihenfolge der Zitate und die Stelle darin. Erst wenn alle dran waren, wird neu gemischt.
  const [order, setOrder] = useState(() => shuffledIndices(puzzle.quotes.length));
  const [cursor, setCursor] = useState(0);
  const [typed, setTyped] = useState(0);
  const [value, setValue] = useState('');
  const [wrong, setWrong] = useState(0); // Anzahl falscher Eingaben
  const [shaking, setShaking] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const quote = puzzle.quotes[order[cursor]];

  // Schreibmaschine: ein Timeout pro Zeichen. Ändert sich `typed`, läuft der Effekt für das nächste.
  useEffect(() => {
    if (typed >= quote.length) return;
    const timer = window.setTimeout(() => setTyped((position) => position + 1), TYPE_MS);
    return () => window.clearTimeout(timer);
  }, [typed, quote]);

  // Wackeln: nach der Animation die Klasse wegnehmen und den Fokus sicherstellen.
  // `wrong` steht mit in den Abhängigkeiten: eine weitere falsche Eingabe startet die 450 ms neu.
  useEffect(() => {
    if (!shaking) return;
    const timer = window.setTimeout(() => {
      setShaking(false);
      input.current?.focus();
    }, SHAKE_MS);
    return () => window.clearTimeout(timer);
  }, [shaking, wrong]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') closeOverlay();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function nextQuote() {
    if (cursor + 1 < order.length) {
      setCursor(cursor + 1);
    } else {
      setOrder(shuffledIndices(puzzle.quotes.length));
      setCursor(0);
    }
    setTyped(0);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    const normalized = value.toLowerCase().replace(/\s+/g, '');
    setValue('');
    if (normalized === puzzle.answer) {
      unlock();
      return;
    }
    setWrong((attempts) => attempts + 1);
    setShaking(true);
    nextQuote();
  }

  return (
    <div className="secret-overlay" role="dialog" aria-modal="true" aria-label="Versteckter Eingang">
      <button type="button" className="secret-close" aria-label="Schließen" onClick={closeOverlay}>
        ✕
      </button>
      <p className="secret-quote">
        <span className="secret-text">{quote.slice(0, typed)}</span>
        {typed < quote.length && (
          <span className="secret-caret" aria-hidden="true">
            |
          </span>
        )}
      </p>
      <input
        ref={input}
        // key: jede falsche Eingabe erzeugt ein neues <input>. Nur so beginnt die CSS-Animation auch
        // bei zwei Fehlern kurz hintereinander von vorn. autoFocus gibt dem neuen Feld sofort den Fokus.
        key={wrong}
        className={shaking ? 'secret-input is-wrong' : 'secret-input'}
        type="text"
        autoComplete="off"
        aria-label="Lösungswort"
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
      />
    </div>
  );
}

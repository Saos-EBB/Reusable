/*
 * Schreibmaschinen-Effekt: Liste von Namen tippen, halten, löschen, nächster
 *
 * Wozu:      Eine Überschrift wechselt durch mehrere Texte (Name, Spitznamen), als würde sie jemand
 *            tippen und wieder löschen. Ohne Bibliothek, mit Stop-Funktion und ohne dass das Layout springt.
 * Ablauf:    1. Schriftgröße einmal so wählen, dass der LÄNGSTE Eintrag in die Zeile passt (fitToLongest).
 *            2. Tippen: alle typeMs ein Zeichen mehr, bis der Eintrag vollständig ist.
 *            3. Halten (holdMs), dann rückwärts löschen (deleteMs je Zeichen).
 *            4. Kurze Pause (pauseMs), Index weiterschalten (modulo Listenlänge), wieder bei 2.
 *            5. Die zurückgegebene Funktion stoppt die Schleife und löscht den offenen Timer.
 * Herkunft:  eigenes Projekt (privat): src/hero/name-typewriter.ts, src/hero/hero-names.ts
 * Braucht:   nichts. Geprüft mit Node 22 (führt .ts direkt aus) und TypeScript 6.
 * Starten:   node schreibmaschine-namen-rotation.ts          (Demo ohne Browser, prüft die Zeichenfolge)
 *            Im Browser: npx tsc --target es2022 --module es2022 schreibmaschine-namen-rotation.ts,
 *            dann <script type="module" src="schreibmaschine-namen-rotation.js"></script> und
 *            <h1 data-typewriter>Erster Name</h1> im HTML.
 * Geprüft:   ja, am 2026-11-15 mit `node schreibmaschine-namen-rotation.ts` und `tsc --noEmit --strict --target es2022
 *            --module es2022`;
 *            zusätzlich übersetzt und mit Playwright 1.63 (headless Chromium) geladen: Text wechselt,
 *            Schriftgröße bleibt fest, mit prefers-reduced-motion bleibt der erste Name stehen.
 */

// Der erste Eintrag ist der echte Name. Er steht auch fest im HTML: Wer kein JavaScript hat oder
// Bewegung reduziert haben will, sieht genau ihn. Suchmaschinen ebenso.
export const NAMES = ['Erika Musterfrau', 'Eri', 'emuster', 'oder einfach … E.'];

export interface TypewriterTimings {
  typeMs: number;   // Abstand zwischen zwei getippten Zeichen
  deleteMs: number; // Abstand beim Löschen (wirkt natürlicher, wenn schneller als Tippen)
  holdMs: number;   // so lange bleibt der fertige Text stehen
  pauseMs: number;  // Pause mit leerer Zeile vor dem nächsten Eintrag
}

export const DEFAULT_TIMINGS: TypewriterTimings = { typeMs: 90, deleteMs: 45, holdMs: 1800, pauseMs: 400 };

// Nur textContent wird gebraucht; ein HTMLElement passt, ein Testobjekt auch.
interface TextTarget {
  textContent: string | null;
}

/**
 * @param onTextChange  Haken für alles, was dem Text folgen muss. Im Original wurde der Text
 *                      zusätzlich auf eine Canvas-Textur gezeichnet; die musste bei jedem Zeichen neu.
 * @returns Stop-Funktion. Wichtig bei Seitenwechsel in einer Single-Page-App, sonst schreibt der
 *          Timer weiter in ein Element, das es nicht mehr gibt.
 */
export function startTypewriter(
  el: TextTarget,
  names: readonly string[],
  timings: TypewriterTimings = DEFAULT_TIMINGS,
  onTextChange: (text: string) => void = () => {},
): () => void {
  // Leere Liste: einfach den vorhandenen Text rotieren lassen statt mit undefined abzustürzen.
  const list = names.length > 0 ? names : [el.textContent ?? ''];
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function setText(text: string): void {
    el.textContent = text;
    onTextChange(text);
  }

  // Nach Zeichen (Codepoints) schneiden, nicht nach UTF-16-Einheiten: slice() auf dem String würde
  // ein Emoji in der Mitte teilen und kurz ein Ersatzzeichen zeigen.
  const chars = (): string[] => Array.from(list[index]!);

  function typeNext(count: number): void {
    if (stopped) return;
    const all = chars();
    setText(all.slice(0, count).join(''));
    if (count < all.length) timer = setTimeout(() => typeNext(count + 1), timings.typeMs);
    else timer = setTimeout(() => deleteNext(all.length - 1), timings.holdMs);
  }

  function deleteNext(count: number): void {
    if (stopped) return;
    setText(chars().slice(0, count).join(''));
    if (count > 0) {
      timer = setTimeout(() => deleteNext(count - 1), timings.deleteMs);
    } else {
      index = (index + 1) % list.length;
      timer = setTimeout(() => typeNext(1), timings.pauseMs);
    }
  }

  // Das Element kommt mit dem ersten Namen im HTML an. Erst leeren und ihn dann neu tippen,
  // sonst springt die Anzeige von „voller Name“ direkt auf „ein Buchstabe“.
  setText('');
  typeNext(1);

  return () => {
    stopped = true; // schützt vor einem Schritt, der gerade schon in der Warteschlange hing
    clearTimeout(timer);
  };
}

/**
 * Setzt die Schriftgröße einmal so, dass der längste Eintrag in die Breite passt.
 * Ohne das hätte man zwei schlechte Möglichkeiten: Größe pro Eintrag anpassen (Text „atmet“ bei jedem
 * Wechsel) oder lange Einträge umbrechen lassen (alles darunter springt um eine Zeile).
 */
export function fitToLongest(el: HTMLElement, names: readonly string[], maxPx: number, minPx = 12): void {
  const original = el.textContent;
  // Gemessen wird die Breite, nicht die Zeichenzahl: „WWW“ ist breiter als „iiii“.
  el.style.whiteSpace = 'nowrap';
  let widest = '';
  let widestPx = 0;
  el.style.fontSize = `${maxPx}px`;
  for (const name of names) {
    el.textContent = name;
    if (el.scrollWidth > widestPx) {
      widestPx = el.scrollWidth;
      widest = name;
    }
  }
  el.textContent = widest;
  let size = maxPx;
  while (size > minPx && el.scrollWidth > el.clientWidth) {
    size -= 1;
    el.style.fontSize = `${size}px`;
  }
  el.textContent = original;
}

// ---------- Verdrahtung im Browser / Demo in Node ----------

if (typeof document !== 'undefined') {
  const heading = document.querySelector<HTMLElement>('[data-typewriter]');
  if (heading) {
    // Das Element muss display: block (oder inline-block) mit begrenzter Breite haben, sonst gibt es
    // nichts, woran scrollWidth > clientWidth gemessen werden könnte.
    fitToLongest(heading, NAMES, 96);
    // Vorlesehilfen sollen nicht jeden Buchstaben ansagen: fester Name als Label.
    heading.setAttribute('aria-label', NAMES[0]!);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) startTypewriter(heading, NAMES);
  }
} else {
  // Eigene Mini-Prüfungen statt node:assert: so übersetzt tsc die Datei für den Browser, ohne
  // dass @types/node installiert sein muss.
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const assert = {
    ok: (value: unknown, message = 'ok'): void => void (value || fail(message)),
    equal: (a: unknown, b: unknown, message = ''): void => void (a === b || fail(`${message} ${String(a)} !== ${String(b)}`)),
    deepEqual: (a: unknown, b: unknown, message = ''): void => assert.equal(JSON.stringify(a), JSON.stringify(b), message),
    match: (text: string, pattern: RegExp, message = ''): void => void (pattern.test(text) || fail(`${message} ${text}`)),
  };
  const seen: string[] = [];
  const target: TextTarget = { textContent: 'Ab' };
  const stop = startTypewriter(target, ['Ab', 'x😀'], { typeMs: 2, deleteMs: 2, holdMs: 4, pauseMs: 2 }, (t) => seen.push(t));

  await new Promise((r) => setTimeout(r, 120));
  stop();
  const afterStop = seen.length;
  await new Promise((r) => setTimeout(r, 30));

  assert.deepEqual(seen.slice(0, 10), ['', 'A', 'Ab', 'A', '', 'x', 'x😀', 'x', '', 'A']);
  assert.ok(!seen.some((t) => /[\ud800-\udbff]$/.test(t)), 'kein halbes Emoji');
  assert.equal(seen.length, afterStop, 'nach stop() kommt nichts mehr');

  const fallback: TextTarget = { textContent: 'Z' };
  const texts: string[] = [];
  startTypewriter(fallback, [], { typeMs: 1, deleteMs: 1, holdMs: 1, pauseMs: 1 }, (t) => texts.push(t))();
  assert.deepEqual(texts, ['', 'Z'], 'leere Liste nimmt den vorhandenen Text');
  console.log('ok: Reihenfolge, Emoji, Stop, leere Liste');
}

/*
 * Seite neu laden, ohne dass man es sieht (Abdeckung vor und nach dem Reload)
 *
 * Wozu:      Manche Umschaltungen (Sprache, Layout-Modus) sind nur mit einem Reload sauber, weil die
 *            Seite beim Start vieles einmal ausmisst. Ein nackter Reload blitzt aber weiß. Hier legt
 *            sich vorher eine Fläche in der Seitenfarbe über alles, der Reload passiert darunter, und
 *            die neue Seite startet abgedeckt und zieht die Fläche weg. Wirkt wie ein Wechsel an Ort und Stelle.
 * Ablauf:    1. softReload(): Seitenfarbe ermitteln und in sessionStorage merken (das ist das Flag).
 *            2. Abdeckung einblenden (Web Animations API), danach `location.reload()`.
 *            3. Neue Seite, beim Laden dieses Moduls: Flag lesen und sofort löschen. War es gesetzt,
 *               gleich eine volle Abdeckung einhängen.
 *            4. Nach `load` und zwei Frames die Abdeckung wegziehen und entfernen.
 * Herkunft:  eigenes Projekt (privat): src/i18n/soft-reload.ts
 * Braucht:   nichts. Geprüft mit TypeScript 6.
 * Starten:   npx tsc --target es2022 --module es2022 neuladen-hinter-vorhang.ts
 *            Eine Seite daneben legen, die nur das Skript lädt (`?demo` schaltet die Demo am Dateiende ein):
 *              <!doctype html><meta charset="utf-8"><body>
 *              <script type="module" src="neuladen-hinter-vorhang.js?demo"></script>
 *            dann `python3 -m http.server` und die Seite öffnen.
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): Klick deckt ab und lädt neu; die neue Seite zeigt die andere Sprache,
 *            hat direkt nach dem Laden die Abdeckung und entfernt sie danach; mit „reduced motion“ wird
 *            ohne Animation neu geladen; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - sessionStorage, nicht localStorage: das Flag gilt nur für diesen Tab und diesen einen Reload.
 *    Es wird beim Lesen sofort gelöscht, sonst startet auch ein späterer normaler Reload abgedeckt.
 *  - Die Abdeckung hängt an <html>, nicht an <body>: läuft das Skript im <head>, gibt es <body> noch nicht.
 *  - Module laden verzögert. Zeichnet der Browser die neue Seite vor dem Modul, blitzt sie kurz auf.
 *    Bei schweren Seiten den Empfänger-Teil (Schritt 3) als kleines klassisches Skript in den <head> setzen.
 *  - `pointer-events: none`: bleibt die Abdeckung durch einen Fehler hängen, ist die Seite trotzdem bedienbar.
 */

const KEY = 'soft-reload-cover';
const COVER_MS = 400;
const UNCOVER_MS = 350;

// Wischen von oben nach unten: clip-path schneidet die Abdeckung erst ganz weg, dann gar nicht mehr.
const CLOSED = 'inset(0 0 100% 0)';
const OPEN = 'inset(0 0 0 0)';

const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

function createCover(color: string): HTMLElement {
  const cover = document.createElement('div');
  cover.setAttribute('aria-hidden', 'true');
  // Größter z-index, den Browser kennen (32 Bit): die Abdeckung liegt über allem, auch über Dialogen.
  cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  // Farbe getrennt setzen: sie kommt aus dem Storage und soll kein weiteres CSS einschleusen können.
  cover.style.backgroundColor = color;
  document.documentElement.append(cover);
  return cover;
}

/** Die sichtbare Hintergrundfarbe: body, sonst html, sonst weiß. */
function pageColor(): string {
  for (const element of [document.body, document.documentElement]) {
    const color = getComputedStyle(element).backgroundColor;
    if (color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') return color;
  }
  return '#ffffff';
}

export function softReload(): void {
  const color = pageColor();
  try {
    sessionStorage.setItem(KEY, color);
  } catch {
    // Storage gesperrt (privater Modus): dann wartet drüben keine Abdeckung, der Reload klappt trotzdem.
  }
  if (reducedMotion()) return location.reload();

  const wipe = createCover(color).animate({ clipPath: [CLOSED, OPEN] }, { duration: COVER_MS, easing: 'ease-in', fill: 'both' });
  // Erst neu laden, wenn alles zugedeckt ist.
  void wipe.finished.then(() => location.reload());
}

// ---------- Die andere Seite: abgedeckt starten, dann aufdecken ----------

let coverColor: string | null = null;
try {
  coverColor = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
} catch {
  // nichts abzudecken
}

/** true direkt nach einem softReload(): die Seite kann überspringen, was nur beim ersten Besuch läuft (Intro). */
export const softReloaded = coverColor !== null;

if (coverColor) {
  const cover = createCover(coverColor);
  const uncover = (): void => {
    // Zwei Frames warten: im ersten steht das Layout, im zweiten ist es gezeichnet.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (reducedMotion()) return cover.remove();
        const wipe = cover.animate({ clipPath: [OPEN, CLOSED] }, { duration: UNCOVER_MS, easing: 'ease-out', fill: 'both' });
        void wipe.finished.then(() => cover.remove());
      }),
    );
  };
  // `load` statt DOMContentLoaded: Schriften und Bilder sollen stehen, bevor der Vorhang aufgeht.
  if (document.readyState === 'complete') uncover();
  else addEventListener('load', uncover, { once: true });
}

// ---------- Demo: Sprachwechsel, der neu lädt (nur mit ?demo an der Skript-URL) ----------

if (new URL(import.meta.url).searchParams.has('demo')) {
  const lang = localStorage.getItem('demo-lang') === 'en' ? 'en' : 'de';
  document.body.style.cssText = 'margin:0;padding:2rem;background:#1d2733;color:#fff;font:18px system-ui';

  const heading = document.createElement('h1');
  heading.textContent = lang === 'de' ? 'Hallo' : 'Hello';
  const button = document.createElement('button');
  button.id = 'switch';
  button.textContent = lang === 'de' ? 'English' : 'Deutsch';
  button.addEventListener('click', () => {
    localStorage.setItem('demo-lang', lang === 'de' ? 'en' : 'de');
    softReload();
  });
  document.body.append(heading, button);
}

/*
 * Klappmenü am Handy über `data-open` und reines CSS (Vanilla-TS)
 *
 * Wozu:      Das Skript hält nur einen Wahrheitswert „offen“ und spiegelt ihn an zwei Stellen: als Attribut
 *            `data-open` an der <nav> (darauf reagiert das CSS) und als `aria-expanded` am Burger (das
 *            sagen Screenreader an). Keine Klassen-Akrobatik, keine Höhenberechnung.
 * Ablauf:    1. Klick auf den Burger kehrt den Zustand um.
 *            2. `setOpen()` setzt bzw. ENTFERNT `data-open` und schreibt `aria-expanded`.
 *            3. Geschlossen wird außerdem bei: Klick auf einen Link, Escape, Wechsel der Adresse,
 *               Verbreitern des Fensters über die Handy-Grenze.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/SiteChrome.tsx (dort mit React-State)
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu burger-menue-data-attribut.html
 * Starten:   npx tsc --target es2022 burger-menue-data-attribut.ts
 *            erzeugt burger-menue-data-attribut.js, das die HTML-Datei einbindet. Dann die HTML öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

const nav = document.querySelector<HTMLElement>('#site-nav')
const burger = document.querySelector<HTMLButtonElement>('.burger')

if (nav && burger) {
  const isOpen = (): boolean => nav.hasAttribute('data-open')

  const setOpen = (open: boolean): void => {
    // toggleAttribute entfernt das Attribut bei `false`. `nav.dataset.open = 'false'` wäre falsch:
    // Der CSS-Selektor `[data-open]` fragt nur, ob es das Attribut gibt, nicht nach seinem Wert.
    nav.toggleAttribute('data-open', open)
    // aria-expanded dagegen braucht immer einen Wert, "true" oder "false".
    burger.setAttribute('aria-expanded', String(open))
  }

  burger.addEventListener('click', () => setOpen(!isOpen()))

  // Ein Klick auf einen Link führt irgendwohin; das Menü darf danach nicht offen über der Seite hängen.
  nav.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('a')) setOpen(false)
  })

  // Vor/Zurück im Browser und Sprungmarken ändern die Adresse ohne Klick im Menü.
  window.addEventListener('popstate', () => setOpen(false))
  window.addEventListener('hashchange', () => setOpen(false))

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      setOpen(false)
      burger.focus() // Fokus zurück an den Auslöser, sonst steht er auf einem versteckten Link
    }
  })

  // Wird das Fenster breit, verschwindet der Burger. Bliebe `data-open` stehen, wäre das Menü beim
  // nächsten Verkleinern ungefragt offen und `aria-expanded` passte nicht zum Bild.
  // Die Grenze muss zur Media Query im CSS passen.
  window.matchMedia('(min-width: 768px)').addEventListener('change', (event) => {
    if (event.matches) setOpen(false)
  })
}

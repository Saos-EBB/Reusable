/*
 * Header beim Scrollen aus- und einblenden (Vanilla-TS)
 *
 * Wozu:      Statische Website ohne Build und ohne Vorlagen-System: Der Header wird per Skript in jede
 *            Seite gesetzt und verschwindet beim Runterscrollen, damit mehr Platz zum Lesen bleibt.
 * Ablauf:    1. Header-Element bauen und mit `document.body.prepend()` an den Anfang setzen.
 *            2. Den Link markieren, dessen Dateiname zur aktuellen Adresse passt.
 *            3. Bei jedem Scroll-Ereignis die Position mit der zuletzt gemerkten vergleichen:
 *               größer = nach unten = verstecken, kleiner = nach oben = zeigen.
 *            4. Sonderfälle: fast ganz oben immer zeigen; Bewegungen unter einer Schwelle ignorieren.
 * Herkunft:  eigenes Projekt (privat): JavaScript/Header.js (dort JavaScript, ohne Schwelle und ohne Fokus-Regel);
 *            auch eigenes Projekt (privat)/frontend/saos-me: JavaScript/Header.js
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu header-ausblenden-beim-scrollen.html
 * Starten:   npx tsc --target es2022 header-ausblenden-beim-scrollen.ts
 *            erzeugt header-ausblenden-beim-scrollen.js, das die HTML-Datei einbindet. Dann die HTML öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

// Alles in einer Funktion, die sofort läuft: Ein klassisches Skript teilt seine Variablen sonst mit
// allen anderen Skripten der Seite.
;(() => {
  // --- 1. Header einfügen ---------------------------------------------------------------------------
  const header = document.createElement('header')
  header.id = 'site-header'
  // Fester Text aus dem eigenen Code. Niemals Nutzereingaben oder Daten aus dem Netz per innerHTML
  // einsetzen, das wäre eine Einladung für eingeschleustes Skript.
  header.innerHTML = `
    <a href="./index.html" class="logo">Beispiel</a>
    <nav aria-label="Hauptnavigation">
      <a href="./about.html" class="hide-mobile">Über mich</a>
      <a href="./header-ausblenden-beim-scrollen.html" class="hide-mobile">Scroll-Demo</a>
      <a href="./contact.html">Kontakt</a>
    </nav>`
  // prepend statt append: Der Header steht dann auch in der Tab-Reihenfolge vor dem Inhalt.
  document.body.prepend(header)

  // --- 2. Aktiven Link markieren --------------------------------------------------------------------
  // Letzter Teil des Pfads; leer bei ".../" und dann ist die Startseite gemeint.
  const currentFile = location.pathname.split('/').pop() || 'index.html'
  header.querySelectorAll<HTMLAnchorElement>('nav a').forEach((link) => {
    // getAttribute liefert den Text aus dem Markup ("./about.html"); `link.href` wäre die volle Adresse.
    if (link.getAttribute('href')?.replace('./', '') === currentFile) {
      link.setAttribute('aria-current', 'page') // sagt es Screenreadern UND dient dem CSS als Haken
    }
  })

  // --- 3./4. Aus- und einblenden --------------------------------------------------------------------
  const ALWAYS_SHOW_ABOVE = 10 // px: ganz oben gibt es keinen Grund, den Header zu verstecken
  const MIN_DELTA = 8 // px: kleinere Bewegungen zählen nicht (Zittern am Trackpad, Gummiband am Handy)

  let lastScrollY = window.scrollY

  // Die Richtung kommt aus dem Vergleich zweier Scrollpositionen, nicht aus Wheel-Ereignissen:
  // So zählen auch Tastatur, Touch, Scrollbar und Sprünge per Skript.
  window.addEventListener(
    'scroll',
    () => {
      const y = window.scrollY

      if (y < ALWAYS_SHOW_ABOVE) {
        header.classList.remove('is-hidden')
        lastScrollY = y
        return
      }
      // Unter der Schwelle: nichts tun und `lastScrollY` NICHT nachziehen. So summieren sich viele
      // kleine Schritte in dieselbe Richtung und lösen irgendwann doch aus.
      if (Math.abs(y - lastScrollY) < MIN_DELTA) return

      // Nur eine Klasse umschalten; die Bewegung selbst ist eine CSS-Transition.
      header.classList.toggle('is-hidden', y > lastScrollY)
      lastScrollY = y
    },
    // passive: Der Handler ruft nie preventDefault() auf. Der Browser muss dann nicht auf ihn
    // warten, bevor er scrollt.
    { passive: true },
  )
})()

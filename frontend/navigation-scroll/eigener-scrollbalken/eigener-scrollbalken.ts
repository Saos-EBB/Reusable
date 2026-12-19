/*
 * Eigener Scroll-Fortschrittsbalken statt nativer Scrollbar (Vanilla-TS)
 *
 * Wozu:      Ein eigener Balken soll die native Scrollbar optisch ersetzen, ohne das Scrollen selbst
 *            anzufassen. Die Regel dafür: Der Balken LIEST die Scrollposition. Geschrieben wird nur in
 *            einem einzigen Fall, nämlich während der Nutzer den Daumen zieht.
 * Ablauf:    1. `render()`: Fortschritt = scrollY / (Seitenhöhe - Fensterhöhe), Daumen per `translateY`
 *               auf Fortschritt × (Spurhöhe - Daumenhöhe) schieben.
 *            2. `render()` hängt am vorhandenen `scroll`-Ereignis. Keine eigene Animationsschleife.
 *            3. Gibt es nichts zu scrollen, wird der Balken versteckt.
 *            4. Ziehen: `pointerdown` am Daumen startet, `pointermove`/`pointerup` am FENSTER führen fort
 *               und beenden. `seek()` rechnet die Zeigerposition in eine Scrollposition um.
 * Herkunft:  eigenes Projekt (privat): src/scroll/progress.ts (dort mit Lenis als Scroll-Quelle),
 *            src/aggressive/page-scrollbar.ts (ohne Lenis, für beliebige scrollende Elemente)
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu eigener-scrollbalken.html
 * Starten:   npx tsc --target es2022 eigener-scrollbalken.ts
 *            erzeugt eigener-scrollbalken.js, das die HTML-Datei einbindet. Dann die HTML öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

function initScrollbar(track: HTMLElement, thumb: HTMLElement): void {
  /** Größte mögliche Scrollposition. 0 heißt: Die Seite passt ganz ins Fenster. */
  const scrollLimit = (): number => document.documentElement.scrollHeight - window.innerHeight

  function render(): void {
    const limit = scrollLimit()
    // `<= 1` statt `=== 0`: Bei gebrochenen Pixelhöhen (Zoom) bleibt oft ein Rest von unter 1 px.
    // Die Prüfung verhindert zugleich die Division durch 0 weiter unten.
    track.hidden = limit <= 1
    if (track.hidden) return
    const travel = track.clientHeight - thumb.offsetHeight
    const progress = Math.min(1, Math.max(0, window.scrollY / limit)) // Gummiband-Effekt (iOS) abfangen
    thumb.style.transform = `translateY(${progress * travel}px)`
  }

  // Die einzige Quelle ist das Scroll-Ereignis des Browsers. `passive` verspricht, dass der Handler
  // das Scrollen nicht aufhält. Eine requestAnimationFrame-Schleife wäre Verschwendung: Ohne
  // Scroll-Ereignis hat sich nichts geändert.
  window.addEventListener('scroll', render, { passive: true })
  window.addEventListener('resize', render, { passive: true })
  // Die Seitenhöhe ändert sich auch ohne Scroll und ohne Resize (Bilder laden nach, Inhalt klappt auf).
  new ResizeObserver(render).observe(document.body)
  // Sofort einmal zeichnen. Kommt die Scroll-Quelle aus einer Bibliothek (im Original Lenis), vorher
  // deren Maße synchron aktualisieren: Dort galt „Limit 0 → Fortschritt 1“, und der Daumen sprang
  // beim Laden kurz ans untere Ende.
  render()

  function seek(clientY: number): void {
    const rect = track.getBoundingClientRect()
    const usable = Math.max(1, rect.height - thumb.offsetHeight)
    // Halbe Daumenhöhe abziehen: Der Zeiger soll die MITTE des Daumens führen, nicht seine Oberkante.
    const y = clientY - rect.top - thumb.offsetHeight / 2
    const progress = Math.min(1, Math.max(0, y / usable))
    // 'instant': Bei `scroll-behavior: smooth` im CSS würde jede Zeigerbewegung eine neue weiche
    // Fahrt starten und der Daumen hinge dem Zeiger hinterher.
    window.scrollTo({ top: progress * scrollLimit(), behavior: 'instant' })
  }

  let dragging = false
  thumb.addEventListener('pointerdown', (event) => {
    event.preventDefault() // keine Textmarkierung beim Ziehen
    dragging = true
    seek(event.clientY)
  })
  // Am Fenster, nicht am Daumen: Der Daumen ist schmal, der Zeiger verlässt ihn beim Ziehen sofort.
  // (`thumb.setPointerCapture(event.pointerId)` leistet dasselbe, war im Original aber mit
  // simulierten Zeigern in Tests nicht verlässlich.)
  window.addEventListener('pointermove', (event) => {
    if (dragging) seek(event.clientY)
  })
  const stop = (): void => {
    dragging = false
  }
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop) // z. B. wenn das System die Geste übernimmt
}

const track = document.querySelector<HTMLElement>('.scrollbar')
const thumb = document.querySelector<HTMLElement>('.scrollbar-thumb')
if (track && thumb) initScrollbar(track, thumb)

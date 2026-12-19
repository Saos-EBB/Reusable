/*
 * Stabile Viewport-Höhe am Handy: 100vh-Sonde und Resize-Filter (Vanilla-TS)
 *
 * Wozu:      Am Handy fährt die Adressleiste beim Scrollen ein und aus. Dabei ändert sich
 *            `window.innerHeight` und es feuert `resize`, mitten im Scrollen. Wer Scroll-Strecken aus
 *            `innerHeight` berechnet, bekommt wechselnde Werte; wer bei jedem `resize` neu aufbaut
 *            (Canvas, Messungen), ruckelt bei jedem Wischen.
 * Ablauf:    1. `viewportHeight()` misst ein unsichtbares Element mit `height: 100vh`. `100vh` ist am
 *               Handy die GROSSE Höhe (Leiste eingefahren) und ändert sich beim Ein-/Ausfahren nicht.
 *            2. `makeHeightOnlyResizeFilter()` liefert eine Funktion, die im Resize-Handler sagt:
 *               „Touch-Gerät und nur die Höhe hat sich geändert“ = Adressleiste, kein echtes Resize.
 *            3. Der Resize-Handler bricht in diesem Fall ab und spart den teuren Neuaufbau.
 * Herkunft:  eigenes Projekt (privat): src/viewport.ts; auch eigenes Projekt (privat)/frontend/eigenes Projekt (privat): src/viewport.ts
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. CSS-Seite: mobile-viewport-hoehe.css
 * Starten:   npx tsc --target es2022 mobile-viewport-hoehe.ts
 *            und die erzeugte mobile-viewport-hoehe.js per <script> in eine Seite einbinden, die auch
 *            mobile-viewport-hoehe.css lädt. In der Konsole erscheint bei jedem echten Resize eine Zeile.
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium in einer Testseite: mit
 *            Touch-Emulation löst eine reine Höhenänderung keinen Neuaufbau aus, eine Breitenänderung
 *            schon; ohne Touch lösen beide aus; die Sonde liefert die Fensterhöhe. Das Ein- und
 *            Ausfahren einer echten Adressleiste lässt sich so nicht nachstellen und wurde nicht geprüft.
 */

let probe: HTMLElement | null = null

/**
 * Die Höhe, gegen die auch der Browser `vh` rechnet. Alles, was mit Scroll-Positionen zusammenpassen
 * muss (Länge einer angehefteten Szene, Start/Ende einer Scroll-Animation), nimmt diesen Wert und
 * nicht `window.innerHeight`.
 */
function viewportHeight(): number {
  if (!probe) {
    probe = document.createElement('div')
    // fixed: aus dem Fluss genommen, verschiebt nichts. width 0 + hidden: unsichtbar, nicht klickbar.
    probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100vh;visibility:hidden;pointer-events:none'
    document.body.appendChild(probe)
  }
  // 0 kommt vor, wenn die Seite gerade nicht dargestellt wird (z. B. in einem versteckten iframe).
  return probe.offsetHeight || window.innerHeight
}

/**
 * Liefert eine Funktion für den Resize-Handler: `true`, wenn sich seit dem letzten Aufruf nur die Höhe
 * geändert hat UND das Gerät per Finger bedient wird.
 */
function makeHeightOnlyResizeFilter(): () => boolean {
  let lastWidth = window.innerWidth
  // Nur auf Touch-Geräten filtern. Am Desktop ist „nur die Höhe geändert“ ein echtes Resize
  // (Fenster niedriger gezogen, Entwicklerwerkzeuge unten aufgeklappt) und muss durchgehen.
  const isTouch = window.matchMedia('(pointer: coarse)').matches
  return () => {
    const heightOnly = isTouch && window.innerWidth === lastWidth
    // Breite merken: Drehen des Geräts ändert sie und wird damit korrekt als echtes Resize erkannt.
    lastWidth = window.innerWidth
    return heightOnly
  }
}

// --- Benutzung -----------------------------------------------------------------------------------------
const isHeightOnlyResize = makeHeightOnlyResizeFilter()

function rebuild(): void {
  // Hier stünde die teure Arbeit: Canvas neu anlegen, Texte vermessen, Scroll-Strecken neu rechnen.
  console.info(`Neuaufbau für ${window.innerWidth} × ${viewportHeight()} px`)
}

window.addEventListener('resize', () => {
  // Der Filter muss bei JEDEM Resize genau einmal gefragt werden, sonst stimmt seine gemerkte Breite nicht.
  if (isHeightOnlyResize()) return
  rebuild()
})

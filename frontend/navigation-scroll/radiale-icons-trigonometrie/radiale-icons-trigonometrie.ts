/*
 * Icons auf einem Kreisbogen um einen Button anordnen (cos/sin)
 *
 * Wozu:      N Elemente gleichmäßig auf einem Kreisbogen um einen Mittelpunkt verteilen, z. B. Social-Icons
 *            um einen Knopf in der Ecke. Die Rechnung ist drei Zeilen Trigonometrie; die Fallstricke
 *            liegen daneben (Nenner n-1, Richtung der y-Achse, Ecke statt Mittelpunkt).
 * Ablauf:    1. Winkel des i-ten Elements: `start + i/(n-1) · (ende - start)`.
 *            2. Versatz vom Mittelpunkt: `radius · cos(winkel)` nach rechts, `radius · sin(winkel)` nach unten.
 *            3. Der Radius hängt an der kürzeren Fensterseite, damit der Fächer auf jedem Gerät passt.
 *            4. Das Skript schreibt den Versatz als `--dx`/`--dy` an jedes Icon; bei Resize neu rechnen.
 * Herkunft:  eigenes Projekt (privat): JavaScript/SocialButton.js (`getSocialCirclePositions`, Resize-Handler);
 *            als reine Funktion: eigenes Projekt (privat): src/raygun/raygun-geometry.ts
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu radiale-icons-trigonometrie.html
 * Starten:   Browser: npx tsc --target es2022 radiale-icons-trigonometrie.ts
 *                     erzeugt radiale-icons-trigonometrie.js, das die HTML-Datei einbindet.
 *            Nur die Geometrie prüfen (ohne Browser): node radiale-icons-trigonometrie.ts
 * Geprüft:   ja, am 2026-11-15 mit `node radiale-icons-trigonometrie.ts` (Selbsttest der Geometrie),
 *            tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

interface Offset {
  dx: number
  dy: number
}

/**
 * Reine Geometrie: Zahlen rein, Zahlen raus, kein DOM. Deshalb ohne Browser prüfbar (siehe selfTest).
 * Winkel im Bogenmaß. Am Bildschirm zeigt die y-Achse nach UNTEN: Winkel 0 ist rechts, π/2 ist unten,
 * -π/2 ist oben. Positive Winkel laufen also im Uhrzeigersinn, anders als im Mathebuch.
 */
function arcOffsets(count: number, radius: number, startAngle: number, endAngle: number): Offset[] {
  const offsets: Offset[] = []
  for (let i = 0; i < count; i++) {
    // n-1 im Nenner, damit das erste Element genau auf dem Start- und das letzte genau auf dem Endwinkel
    // sitzt (n Elemente haben n-1 Zwischenräume). Bei genau einem Element wäre das 0/0 = NaN und das
    // Icon verschwände; es kommt dann in die Mitte des Bogens.
    const t = count === 1 ? 0.5 : i / (count - 1)
    const angle = startAngle + t * (endAngle - startAngle)
    offsets.push({ dx: radius * Math.cos(angle), dy: radius * Math.sin(angle) })
  }
  return offsets
}
// Für einen VOLLEN Kreis (0 bis 2π) dagegen durch n teilen, nicht durch n-1: Sonst landen das erste
// und das letzte Element auf demselben Punkt.

/** Radius relativ zur kürzeren Seite: passt im Hoch- wie im Querformat. */
function arcRadius(viewportWidth: number, viewportHeight: number): number {
  return Math.min(viewportWidth, viewportHeight) * 0.25
}

function initRadialMenu(): void {
  const toggle = document.querySelector<HTMLButtonElement>('.radial-toggle')
  const list = document.querySelector<HTMLElement>('.radial')
  if (!toggle || !list) return
  const icons = Array.from(list.querySelectorAll<HTMLElement>('a'))

  function layout(): void {
    // Knopf sitzt oben links, der Fächer öffnet sich von „rechts“ (0) bis „unten“ (π/2).
    const offsets = arcOffsets(icons.length, arcRadius(window.innerWidth, window.innerHeight), 0, Math.PI / 2)
    icons.forEach((icon, i) => {
      // Der Versatz gilt von Mittelpunkt zu Mittelpunkt. Dass das Icon mit seiner MITTE auf dem Knopf
      // startet (halbe Icon-Größe abgezogen), erledigt das CSS.
      icon.style.setProperty('--dx', `${offsets[i]!.dx}px`)
      icon.style.setProperty('--dy', `${offsets[i]!.dy}px`)
    })
  }

  toggle.addEventListener('click', () => {
    const open = !list.hasAttribute('data-open')
    if (open) layout()
    list.toggleAttribute('data-open', open)
    toggle.setAttribute('aria-expanded', String(open))
  })

  // Der Radius hängt am Fenster. Ohne Neuberechnung stünde ein offener Fächer nach dem Drehen des
  // Handys teilweise außerhalb des Bildes.
  window.addEventListener('resize', () => {
    if (list.hasAttribute('data-open')) layout()
  })
}

function selfTest(): void {
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9
  const check = (ok: boolean, message: string): void => {
    if (!ok) throw new Error(`Selbsttest fehlgeschlagen: ${message}`)
  }

  const five = arcOffsets(5, 100, 0, Math.PI / 2)
  check(five.length === 5, 'Anzahl')
  check(near(five[0]!.dx, 100) && near(five[0]!.dy, 0), 'erstes Element genau rechts')
  check(near(five[4]!.dx, 0) && near(five[4]!.dy, 100), 'letztes Element genau unten')
  check(near(five[2]!.dx, five[2]!.dy), 'mittleres Element auf der Diagonale (45°)')
  check(five.every((o) => near(Math.hypot(o.dx, o.dy), 100)), 'alle im Abstand des Radius')

  const one = arcOffsets(1, 100, 0, Math.PI / 2)
  check(Number.isFinite(one[0]!.dx) && near(one[0]!.dx, one[0]!.dy), 'ein Element: kein NaN, Mitte des Bogens')
  check(arcOffsets(0, 100, 0, 1).length === 0, 'kein Element: leere Liste')

  const up = arcOffsets(2, 50, -Math.PI / 2, 0)
  check(near(up[0]!.dy, -50), 'negativer Winkel zeigt nach oben')

  check(arcRadius(1200, 800) === 200 && arcRadius(400, 900) === 100, 'Radius an der kürzeren Seite')
  console.log('ok: Geometrie des Kreisbogens')
}

// Dieselbe Datei läuft an zwei Orten: im Browser als Menü, in Node als Selbsttest der Rechnung.
if (typeof document === 'undefined') selfTest()
else initRadialMenu()

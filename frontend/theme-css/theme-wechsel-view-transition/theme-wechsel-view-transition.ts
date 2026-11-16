/*
  Theme-Wechsel als animierte Enthüllung: View Transitions API mit clip-path-Keyframes

  Wozu:      Beim Umschalten soll das neue Theme nicht hart umspringen, sondern sich wie eine Welle über
             die Seite schieben. Die View Transitions API macht dafür ein Standbild der alten Seite und legt
             die neue darüber; man animiert nur noch, welcher Teil der neuen sichtbar ist. Die Seite selbst
             wird nicht doppelt gerendert und braucht keine Sonderbehandlung.
  Ablauf:    1. Keyframes erzeugen: eine Liste von clip-path: polygon(…), die von „nichts sichtbar“ bis
                „alles sichtbar“ läuft. Jede Keyframe hat gleich viele Punkte.
             2. document.startViewTransition(apply): Browser fotografiert die Seite, ruft apply() auf
                (setzt data-theme), fotografiert wieder.
             3. Sobald transition.ready erfüllt ist, existiert das Pseudo-Element
                ::view-transition-new(root); darauf läuft die clip-path-Animation.
             4. Das CSS schaltet die Standard-Überblendung ab (theme-wechsel-view-transition.css).
             5. Ohne die API oder bei „Bewegung reduzieren“: direkt umschalten.
  Herkunft:  kev.dev: src/theme/spill.ts, src/theme/theme.ts, src/theme/theme.css
             (dort ist die Form eine verlaufende Flüssigkeit mit Rinnsalen; hier eine einfache Wellenfront)
  Braucht:   nichts. View Transitions: Chromium ab 111, Safari ab 18, Firefox ab 144; sonst greift Schritt 5.
  Starten:   npx tsc --target es2022 --module es2022 theme-wechsel-view-transition.ts
             dann in einer Seite mit dem Stylesheet und <button class="theme-toggle">Theme</button>:
             <script defer src="theme-wechsel-view-transition.js"></script>
  Geprüft:   ja, am 2026-11-16: tsc --strict, dann mit Playwright (headless Chromium): Klick, Animation in
             der Mitte angehalten, Bildschirmfoto: links neue Farbe, rechts alte; nach dem Ende ist
             data-theme gewechselt und keine Animation übrig; mit reduzierter Bewegung sofortiger Wechsel;
             keine Konsolenfehler

  Fallstricke:
  - Der Browser kann zwischen zwei polygon() nur überblenden, wenn beide GLEICH VIELE Punkte haben. Sonst
    springt die Form von Keyframe zu Keyframe. Darum hat hier auch die erste Keyframe (noch nichts zu
    sehen) alle Punkte, nur eben links außerhalb.
  - polygon() in Prozent, nicht path() in Pixeln: Chrome zeichnet Pixel-Pfade auf dem View-Transition-Bild
    bei gebrochener Bildschirm-Skalierung (Windows 125 %, viele Handys) im falschen Maßstab.
  - Das Pseudo-Element gibt es erst nach transition.ready. Vorher animieren trifft nichts.
  - Ein zweiter Klick während der Vorbereitung bricht die erste Transition ab; deren ready-Promise wird
    dann abgelehnt. Ohne den leeren zweiten Handler steht ein „Uncaught (in promise)“ in der Konsole.
*/

type Theme = 'light' | 'dark'

const FRAMES = 24   // Keyframes; mehr = weichere Welle, längerer String
const SAMPLES = 16  // Punkte entlang der Wellenfront, in JEDER Keyframe gleich
const DURATION = 900

// Eine Wellenfront, die von links nach rechts über die Seite läuft. Sichtbar ist alles links davon.
// Zufällige Phase pro Aufruf, damit nicht jeder Wechsel gleich aussieht.
function revealFrames(): string[] {
  const amplitude = 6 // Prozent der Breite
  const phase = Math.random() * Math.PI * 2

  const frame = (t: number): string => {
    // Start und Ende liegen um die Wellenhöhe außerhalb: bei t=0 ist sicher nichts, bei t=1 sicher alles
    // sichtbar, auch an den Wellenbergen.
    const front = -amplitude + (100 + 2 * amplitude) * t
    const points = ['0% 0%'] // linke obere Ecke: fester Anker der sichtbaren Fläche
    for (let i = 0; i <= SAMPLES; i++) {
      const y = (i / SAMPLES) * 100
      // t in der Phase lässt die Welle beim Laufen „schwappen“
      const x = front + amplitude * Math.sin((y / 100) * Math.PI * 3 + phase + t * 4)
      points.push(`${x.toFixed(2)}% ${y.toFixed(2)}%`)
    }
    points.push('0% 100%')
    return `polygon(${points.join(',')})`
  }

  return Array.from({ length: FRAMES + 1 }, (_, i) => frame(i / FRAMES))
}

// `apply` schaltet das Theme wirklich um (DOM ändern). Die Funktion hier entscheidet nur, WIE.
function switchWithReveal(apply: () => void): void {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
  // typeof-Prüfung statt „if (!document.startViewTransition)“: die TS-Typen kennen die Methode als immer
  // vorhanden, ältere Browser haben sie trotzdem nicht.
  if (reducedMotion || typeof document.startViewTransition !== 'function') {
    apply()
    return
  }

  const clipPath = revealFrames()
  const transition = document.startViewTransition(apply)

  transition.ready.then(
    () => {
      // Animiert wird über das Wurzelelement mit pseudoElement; ein eigenes Element gibt es dafür nicht.
      // easing 'linear', weil der Verlauf schon in den Keyframes steckt. fill 'both' hält die letzte
      // Keyframe, bis die Transition abgeräumt ist (sonst blitzt am Ende kurz der ungeclippte Zustand).
      const reveal = document.documentElement.animate(
        { clipPath },
        { duration: DURATION, easing: 'linear', fill: 'both', pseudoElement: '::view-transition-new(root)' },
      )
      // Die Transition endet, wenn alle Animationen auf ihren Pseudo-Elementen fertig sind. Danach die
      // gehaltene Animation freigeben, sonst sammelt sich pro Wechsel eine an.
      void transition.finished.then(() => reveal.cancel())
    },
    () => {}, // abgebrochen (zweiter Klick, Tab im Hintergrund): apply() ist trotzdem gelaufen
  )
}

// ---------- Umschalter ----------

const root = document.documentElement

function currentTheme(): Theme {
  return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

function initThemeToggle(): void {
  const button = document.querySelector<HTMLButtonElement>('.theme-toggle')
  if (!button) return

  const show = (): void => button.setAttribute('aria-pressed', String(currentTheme() === 'dark'))
  show()

  button.addEventListener('click', () => {
    const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark'
    // Alles, was zum neuen Zustand gehört, in apply(): der Browser fotografiert direkt danach, und was
    // erst später gesetzt wird, fehlt im neuen Bild.
    switchWithReveal(() => {
      root.setAttribute('data-theme', next)
      show()
    })
  })
}

initThemeToggle()

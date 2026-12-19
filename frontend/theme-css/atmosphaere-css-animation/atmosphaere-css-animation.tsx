/*
 * Stimmungsbild nur mit CSS: die Bühne als React-Komponente
 *
 * Wozu:      Dieselbe Bühne wie in atmosphaere-css-animation.html, aber als Komponente: die Schichten stehen an
 *            einer Stelle, der Inhalt kommt von außen, und die Einblend-Reihenfolge ergibt sich aus einer Zahl.
 * Ablauf:    1. <Atmosphere> rendert Wandbild, zwei Nebelschichten und Abdunkelung, darüber die Kinder.
 *            2. <Appear at={sekunden}> hüllt ein Element in .atmo-in und setzt animationDelay als Inline-Style.
 *            3. Alle Bewegung steckt im Stylesheet; die Komponente hat weder State noch Effekte.
 * Herkunft:  eigenes Projekt (privat): frontend/components/Landing.tsx, frontend/app/globals.css
 * Braucht:   react 19; Klassen aus atmosphaere-css-animation.css
 * Starten:   in ein React-Projekt legen, atmosphaere-css-animation.css einbinden, <AtmosphereDemo /> rendern
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict und als esbuild-Bundle in headless Chromium (react-dom 19):
 *            Elemente erscheinen in der Reihenfolge ihrer Verzögerung, keine Konsolenfehler
 */
import type { CSSProperties, ElementType, ReactNode } from 'react'

// Die Verzögerung als Inline-Style: sie ist ein Wert pro Element, keine Eigenschaft einer Klasse.
// Eine Klasse je Stufe (.delay-1, .delay-2, …) wäre starr und müsste für jede neue Stufe ergänzt werden.
const delay = (seconds: number): CSSProperties => ({ animationDelay: `${seconds}s` })

export function Appear({ at, as: Tag = 'div', className = '', children }: {
  at: number
  as?: ElementType
  className?: string
  children: ReactNode
}) {
  return <Tag className={`atmo-in ${className}`} style={delay(at)}>{children}</Tag>
}

export function Atmosphere({ intro = true, children }: { intro?: boolean; children: ReactNode }) {
  return (
    <div className="atmo">
      {/* Dekoration ohne Bedeutung: aria-hidden. Hinterer Nebel (b) vor dem vorderen (a), danach die Abdunkelung. */}
      {/* `intro` nur auf der Startseite: bei jedem Seitenwechsel neu zu zoomen wirkt schnell aufdringlich. */}
      <div className={`atmo-wall ${intro ? 'intro' : ''}`} aria-hidden />
      <div className="atmo-fog atmo-fog-b" aria-hidden />
      <div className="atmo-fog atmo-fog-a" aria-hidden />
      <div className="atmo-scrim" aria-hidden />
      <main className="atmo-content">{children}</main>
    </div>
  )
}

// Listen staffeln: Grundverzögerung + Index * Schritt, statt jede Zahl von Hand zu vergeben
const LINKS = ['Zum Shop', 'Anfrage stellen']

export function AtmosphereDemo() {
  return (
    <Atmosphere>
      <Appear at={0.6} as="p" className="atmo-eyebrow">Handgemacht bei Nacht</Appear>
      <Appear at={1.2} as="h1" className="atmo-title">Mondgarn</Appear>
      <Appear at={1.8} as="p" className="atmo-tagline">Einzelstücke, die nach Nebel und Wolle riechen.</Appear>
      <div className="atmo-actions">
        {LINKS.map((label, i) => (
          <Appear key={label} at={2.4 + i * 0.3} as="span">
            <a className={`atmo-button ${i > 0 ? 'atmo-button--ghost' : ''}`} href="#mehr">{label}</a>
          </Appear>
        ))}
      </div>
    </Atmosphere>
  )
}

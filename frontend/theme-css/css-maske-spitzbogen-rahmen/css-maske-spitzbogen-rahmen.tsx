/*
 * Fotos mit CSS-Maske zuschneiden (Spitzbogen) und Bilderrahmen als Overlay: React-Komponenten
 *
 * Wozu:      Jedes Stück in einer Liste soll einen von fünf gezeichneten Rahmen bekommen, und zwar immer denselben:
 *            in der Übersicht, auf der Detailseite, nach dem Neuladen. Ohne Datenbankspalte und ohne Zufall.
 * Ablauf:    1. frameIndex(id) bildet die ID über einen kleinen Hash auf 0..4 ab: gleiche ID, gleicher Rahmen.
 *            2. framesFor(ids) macht dasselbe für eine Liste, verhindert aber zweimal denselben Rahmen direkt hintereinander.
 *            3. <Framed frame={n}> legt die Fotofläche prozentual eingerückt in die Box und das Rahmenbild darüber.
 *            4. <Arch> schneidet seinen Inhalt mit der CSS-Maske .arch zum Spitzbogen.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/Frame.tsx, frontend/app/globals.css
 * Braucht:   react 19; Klassen aus css-maske-spitzbogen-rahmen.css
 * Starten:   in ein React-Projekt legen, css-maske-spitzbogen-rahmen.css einbinden, <FrameDemo /> rendern
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict und als esbuild-Bundle in headless Chromium (react-dom 19):
 *            frameIndex stabil und im Bereich, framesFor ohne gleiche Nachbarn, Rahmen liegt über dem Foto, keine Konsolenfehler
 */
import type { ReactNode } from 'react'

// Beispielrahmen als Inline-SVG (712 x 1000, Öffnung in der Mitte durch fill-rule evenodd).
// Im Projekt ist das eine Liste von Bildpfaden: ['/frames/frame-1.webp', …]
const frameSvg = (color: string, ornament: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 712 1000'>` +
      `<path fill='${color}' fill-rule='evenodd' d='M40 40h632v920H40z M135 134v732h442V134z'/>${ornament}</svg>`,
  )}`

export const FRAMES = [
  frameSvg('#b8c0cc', `<circle cx='88' cy='88' r='26' fill='#5d6673'/>`),
  frameSvg('#c9d2dd', `<path d='M356 60l40 40-40 40-40-40z' fill='#5d6673'/>`),
  frameSvg('#aab4c2', `<rect x='70' y='480' width='36' height='40' fill='#5d6673'/>`),
  frameSvg('#d3d9e2', `<path d='M356 940l40-40-40-40-40 40z' fill='#5d6673'/>`),
  frameSvg('#bfc7d1', `<circle cx='624' cy='88' r='26' fill='#5d6673'/>`),
] as const

// Aus der ID wird eine Zahl: Zeichen für Zeichen h = h * 31 + Code. `>>> 0` hält den Wert als
// vorzeichenlose 32-Bit-Zahl; ohne das würde er bei langen IDs (UUID) über die sicheren Ganzzahlen
// hinauswachsen und ungenau werden. Kein Zufall und kein Zähler: das Ergebnis hängt nur von der ID ab,
// ist also auf Server und Client gleich (kein Hydration-Mismatch) und bleibt nach dem Neuladen.
// Achtung: ändert sich die Länge von FRAMES, bekommen fast alle Stücke einen anderen Rahmen.
export function frameIndex(id: string): number {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % FRAMES.length
}

// Für eine Liste: wie frameIndex, aber nie zweimal derselbe direkt hintereinander (bei fünf Rahmen
// trifft das sonst etwa jedes fünfte Paar). Der Preis: ein so verschobenes Stück hat in der Liste einen
// anderen Rahmen als frameIndex(id) auf der Detailseite. Wem das wichtig ist, der gibt den Listenwert
// an die Detailseite weiter oder verzichtet auf die Verschiebung.
export function framesFor(ids: string[]): number[] {
  const out: number[] = []
  for (const id of ids) {
    let f = frameIndex(id)
    if (out.length > 0 && out[out.length - 1] === f) f = (f + 1) % FRAMES.length
    out.push(f)
  }
  return out
}

export function Framed({ frame, children }: { frame: number; children: ReactNode }) {
  return (
    <div className="frame">
      <div className="frame__photo">{children}</div>
      {/* Dekoration: leeres alt und aria-hidden. Das Modulo fängt einen Index ab, der aus einer älteren, längeren Liste stammt. */}
      <img className="frame__overlay" src={FRAMES[frame % FRAMES.length]} alt="" aria-hidden draggable={false} />
    </div>
  )
}

export function Arch({ children }: { children: ReactNode }) {
  return <div className="arch">{children}</div>
}

// Kleine Beispielseite
const ITEMS = [
  { id: 'a3f1c2d4', title: 'Mütze', tone: 'b' },
  { id: '9be07a11', title: 'Schal', tone: 'c' },
  { id: '5d2c88f0', title: 'Tuch', tone: 'a' },
  { id: 'c41e9b37', title: 'Decke', tone: 'b' },
]

export function FrameDemo() {
  // einmal für die ganze Liste rechnen, nicht frameIndex() je Karte: nur so greift die Nachbar-Regel
  const frames = framesFor(ITEMS.map((item) => item.id))
  return (
    <main className="gallery">
      <figure>
        <Arch><div className="photo photo--a" role="img" aria-label="Rotes Tuch" /></Arch>
        <figcaption>Spitzbogen</figcaption>
      </figure>
      {ITEMS.map((item, i) => (
        <figure key={item.id}>
          <a className="card" href={`#${item.id}`}>
            <Framed frame={frames[i]}>
              <div className={`photo photo--${item.tone}`} role="img" aria-label={item.title} />
            </Framed>
          </a>
          <figcaption>{item.title} (Rahmen {frames[i] + 1})</figcaption>
        </figure>
      ))}
    </main>
  )
}

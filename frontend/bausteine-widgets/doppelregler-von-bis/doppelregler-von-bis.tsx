/*
 * Doppelregler von–bis ohne Bibliothek (React): Pointer Events, Tastatur, ARIA
 *
 * Wozu:      Ein Bereich wie "Alter 25–40" oder "Preis 20–80 €" mit zwei Griffen auf einer Spur.
 *            <input type="range"> kann nur einen Wert; zwei übereinandergelegte Range-Inputs sind
 *            schwer zu stylen und zu bedienen. Hier ein eigener Regler, der trotzdem mit Maus, Finger,
 *            Tastatur und Screenreader funktioniert.
 * Ablauf:    1. Jeder Griff ist ein role="slider" mit tabIndex 0, aria-label, aria-valuenow und
 *               aria-valuemin/-max. Nach dem ARIA-Muster "Multi-Thumb Slider" begrenzen sich die Griffe
 *               gegenseitig: Der untere hat als Maximum den Wert des oberen und umgekehrt.
 *            2. Ziehen: pointerdown am Griff → setPointerCapture. Alle weiteren pointermove-Ereignisse
 *               kommen am Griff an, auch außerhalb der Spur und des Fensters; Maus, Finger und Stift
 *               laufen über denselben Code. touch-action: none, damit der Finger nicht scrollt.
 *            3. Klick auf die Spur: Der näher liegende Griff springt dorthin und lässt sich weiterziehen.
 *            4. Tastatur: Pfeile ±step, Bild auf/ab ±10 · step, Home/End an die jeweilige Grenze
 *               (für den unteren Griff ist das Ende der Wert des oberen).
 *            5. `live`-Ref: Die Handler sehen immer die aktuellen Props, ohne bei jeder Änderung neu
 *               angemeldet zu werden (sonst veraltete Werte in den Closures).
 * Herkunft:  YourBrand concept-page: src/lib/demos/DiscoverDemo.tsx (DualRangeSlider). Das Original
 *            lief über mouse-/touch-Ereignisse am window, ohne Tastatur und ohne ARIA; beides hier ergänzt.
 * Braucht:   react 19 (geprüft mit react und react-dom 19.3), esbuild oder Vite zum Bündeln.
 * Starten:   im eigenen Projekt importieren:
 *              const [r, setR] = useState({ from: 25, to: 40 })
 *              <DualRangeSlider min={18} max={99} from={r.from} to={r.to} label="Alter"
 *                onChange={(from, to) => setR({ from, to })} />
 *            Für die Demo: `export { Demo }` mit createRoot(el).render(<Demo />) einhängen.
 * Geprüft:   ja, am 2026-12-02: tsc --strict --jsx react-jsx; mit esbuild gebündelt und mit Playwright
 *            (headless Chromium): Ziehen mit der Maus über die Spur hinaus endet an der Grenze, die
 *            Griffe überholen sich nicht; Klick auf die Spur bewegt den näheren Griff; Pfeile, Bild ab,
 *            Home/End ändern Werte und aria-valuenow; aria-valuemax des unteren Griffs folgt dem oberen;
 *            Ziehen per Touch (hasTouch, Pointer Events aus CDP-Touch) bewegt den Griff.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

type Thumb = 'from' | 'to'

export interface DualRangeSliderProps {
  min: number
  max: number
  from: number
  to: number
  step?: number
  /** Name des Bereichs, für die Griff-Labels ("Alter, von" / "Alter, bis"). */
  label: string
  /** Lesbarer Wert für Screenreader, z. B. (v) => `${v} Jahre`. */
  format?: (v: number) => string
  onChange: (from: number, to: number) => void
}

export function DualRangeSlider({ min, max, from, to, step = 1, label, format = String, onChange }: DualRangeSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragging = useRef<Thumb | null>(null)
  // Immer die aktuellen Props: Ereignisse während eines Ziehens sehen sonst die Werte vom Ziehbeginn.
  const live = useRef({ from, to, onChange })
  live.current = { from, to, onChange }

  const snap = (v: number) => Math.round((v - min) / step) * step + min
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

  // Griff auf einen Wert setzen; nie über den anderen Griff hinaus.
  const set = (thumb: Thumb, value: number) => {
    const { from, to, onChange } = live.current
    if (thumb === 'from') onChange(clamp(snap(value), min, to), to)
    else onChange(from, clamp(snap(value), from, max))
  }

  const valueAt = (clientX: number) => {
    const rect = trackRef.current!.getBoundingClientRect()
    const pct = clamp((clientX - rect.left) / rect.width, 0, 1)
    return min + pct * (max - min)
  }

  const startDrag = (thumb: Thumb) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault() // kein Text markieren
    e.stopPropagation() // nicht zusätzlich als Klick auf die Spur werten
    dragging.current = thumb
    // Ab jetzt gehen alle Pointer-Ereignisse an diesen Griff, auch außerhalb der Spur.
    e.currentTarget.setPointerCapture(e.pointerId)
    e.currentTarget.focus()
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) set(dragging.current, valueAt(e.clientX))
  }
  const endDrag = () => { dragging.current = null }

  // Klick auf die Spur: der nähere Griff springt hin (bei Gleichstand der, in dessen Richtung geklickt wurde).
  const onTrackDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const v = valueAt(e.clientX)
    const thumb: Thumb = Math.abs(v - from) < Math.abs(v - to) || (v < from) ? 'from' : 'to'
    set(thumb, v)
    const el = trackRef.current!.querySelector<HTMLDivElement>(`[data-thumb="${thumb}"]`)!
    dragging.current = thumb
    el.setPointerCapture(e.pointerId)
    el.focus()
  }

  const onKey = (thumb: Thumb) => (e: KeyboardEvent<HTMLDivElement>) => {
    const cur = thumb === 'from' ? from : to
    const big = step * 10
    const next =
      e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? cur - step
      : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? cur + step
      : e.key === 'PageDown' ? cur - big
      : e.key === 'PageUp' ? cur + big
      : e.key === 'Home' ? (thumb === 'from' ? min : from)
      : e.key === 'End' ? (thumb === 'from' ? to : max)
      : null
    if (next === null) return
    e.preventDefault() // Pfeile und Bild auf/ab scrollen sonst die Seite
    set(thumb, next)
  }

  const pct = (v: number) => ((v - min) / (max - min)) * 100
  const thumbProps = (thumb: Thumb) => {
    const value = thumb === 'from' ? from : to
    return {
      'data-thumb': thumb,
      role: 'slider',
      tabIndex: 0,
      'aria-label': `${label}, ${thumb === 'from' ? 'von' : 'bis'}`,
      'aria-valuemin': thumb === 'from' ? min : from,
      'aria-valuemax': thumb === 'from' ? to : max,
      'aria-valuenow': value,
      'aria-valuetext': format(value),
      'aria-orientation': 'horizontal' as const,
      className: 'drs-thumb',
      // Liegen beide Griffe am rechten Ende übereinander, muss der untere greifbar bleiben.
      style: { left: `${pct(value)}%`, zIndex: thumb === 'from' && pct(from) > 90 ? 3 : 2 },
      onPointerDown: startDrag(thumb),
      onPointerMove: onMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onKeyDown: onKey(thumb),
    }
  }

  return (
    <div ref={trackRef} className="drs" onPointerDown={onTrackDown}>
      <div className="drs-track" />
      <div className="drs-fill" style={{ left: `${pct(from)}%`, right: `${100 - pct(to)}%` }} />
      <div {...thumbProps('from')} />
      <div {...thumbProps('to')} />
    </div>
  )
}

/** Styles als String, damit die Datei allein läuft; im Projekt in die eigene CSS-Datei. */
export const dualRangeCss = `
.drs { position: relative; height: 28px; display: flex; align-items: center; user-select: none; touch-action: none; cursor: pointer; }
.drs-track { position: absolute; inset-inline: 0; height: 6px; border-radius: 3px; background: #ddd; }
.drs-fill { position: absolute; height: 6px; border-radius: 3px; background: #2563eb; pointer-events: none; }
.drs-thumb { position: absolute; width: 20px; height: 20px; translate: -50% 0; border-radius: 50%;
  background: #2563eb; border: 3px solid #fff; box-shadow: 0 1px 3px #0005; cursor: grab; touch-action: none; }
.drs-thumb:active { cursor: grabbing; }
.drs-thumb:focus-visible { outline: 3px solid #f59e0b; outline-offset: 2px; }
`

export function Demo() {
  const [r, setR] = useState({ from: 25, to: 40 })
  return (
    <div style={{ maxWidth: 360, margin: '40px auto', font: '16px system-ui' }}>
      <style>{dualRangeCss}</style>
      <p id="drs-out">Alter: {r.from}–{r.to}</p>
      <DualRangeSlider min={18} max={99} from={r.from} to={r.to} label="Alter"
        format={(v) => `${v} Jahre`} onChange={(from, to) => setR({ from, to })} />
    </div>
  )
}

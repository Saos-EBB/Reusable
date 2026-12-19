/*
 * `prefers-reduced-motion` in React: Hook, der die Einstellung laufend beobachtet,
 * und eine Canvas-Komponente, die nur auf Anfrage animiert
 *
 * Wozu:      Dieselbe Logik wie reduced-motion-im-griff.ts als React-Komponente. Typischer
 *            Fehler in React: `matchMedia(...).matches` einmal im Effect lesen. Legt jemand
 *            die Einstellung bei offener Seite um, bleibt die Komponente im alten Zustand.
 * Ablauf:    1. usePrefersReducedMotion(): abonniert die Media-Query über useSyncExternalStore.
 *            2. Die Komponente hält `requested` (Nutzer will Bewegung) und `paused` im State.
 *            3. Ein Effect startet die rAF-Schleife nur, wenn: nicht pausiert, sichtbar und
 *               (nicht reduziert ODER angefordert). Sein Cleanup hält sie wieder an.
 *            4. Ein zweiter Effect zeichnet das Standbild und beobachtet die Sichtbarkeit.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/WireGrid.tsx
 * Braucht:   react 19 (geprüft gegen react 19.3.1 / @types/react 19). 'use client' für Next.js.
 * Starten:   in eine React-App einbinden: <SpinningCanvas />
 * Geprüft:   nein, nur Typprüfung: tsc --noEmit --strict --jsx react-jsx (kein Bundler in der
 *            Prüfumgebung, um die Komponente im Browser zu rendern). Die Vanilla-Fassung
 *            (.ts) mit derselben Logik ist im Browser geprüft.
 */
'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

function subscribe(onChange: () => void) {
  const query = window.matchMedia(QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/**
 * true, solange das System „Bewegung reduzieren" meldet. Aktualisiert sich ohne Neuladen.
 * Der dritte Parameter ist der Wert beim Server-Rendern: Dort gibt es kein window, und
 * `false` (Bewegung erlaubt) würde beim Hydrieren kurz animieren. Deshalb vorsichtig `true`.
 */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => true,
  )
}

export function SpinningCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // Der Winkel lebt in einem Ref: Er ändert sich 60-mal pro Sekunde und soll kein Rendern auslösen.
  const angleRef = useRef(0.6)
  const reduced = usePrefersReducedMotion()
  const [requested, setRequested] = useState(false) // ausdrücklich um Bewegung gebeten
  const [paused, setPaused] = useState(false)       // ausdrücklich angehalten
  const [visible, setVisible] = useState(true)

  // Die Einstellung verbietet Bewegung ohne Anlass, nicht Bewegung überhaupt.
  const running = !paused && visible && (!reduced || requested)

  function draw() {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate(angleRef.current)
    ctx.strokeStyle = '#b9a5ff'
    ctx.lineWidth = 3
    ctx.strokeRect(-70, -70, 140, 140)
    ctx.restore()
  }

  // Standbild und Sichtbarkeit: einmal beim Mounten.
  useEffect(() => {
    draw()
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  // Die Schleife hängt nur an `running`. Ändert sich einer der Gründe, räumt React den
  // alten Effect ab (Schleife stoppt) und startet ihn bei Bedarf neu.
  useEffect(() => {
    if (!running) return
    let frameId = requestAnimationFrame(function frame() {
      angleRef.current += 0.01
      draw()
      frameId = requestAnimationFrame(frame)
    })
    // Ohne dieses Cleanup läuft die Schleife nach dem Unmount weiter (und doppelt im StrictMode).
    return () => cancelAnimationFrame(frameId)
  }, [running])

  function toggle() {
    if (running) {
      setPaused(true)
    } else {
      // Ohne `requested` wäre der Knopf unter „Bewegung reduzieren" wirkungslos.
      setPaused(false)
      setRequested(true)
    }
  }

  return (
    <figure>
      <canvas ref={canvasRef} width={320} height={320} />
      <figcaption>
        <button type="button" onClick={toggle} aria-pressed={running}>
          {running ? 'Anhalten' : 'Drehen'}
        </button>{' '}
        <span role="status">
          {running ? 'läuft' : reduced && !requested ? 'Standbild (Bewegung reduziert)' : 'angehalten'}
        </span>
      </figcaption>
    </figure>
  )
}

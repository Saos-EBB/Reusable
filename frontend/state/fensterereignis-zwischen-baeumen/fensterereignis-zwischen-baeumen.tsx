/*
 * Signal zwischen zwei Komponenten ohne gemeinsamen Zustand: Fensterereignis (React)
 *
 * Wozu:      Kopf (im Layout) und Hero (in der Seite) sind Geschwister. Der Kopf soll im Hero etwas starten,
 *            ohne dass Zustand ins Layout hochgezogen wird oder der Kopf den Hero importiert.
 * Ablauf:    1. Der Ereignisname steht in einer eigenen Konstante (im Projekt: eigene Datei), die beide importieren.
 *            2. Sender: dispatchSignal(NAME) im Klick-Handler.
 *            3. Empfänger: useSignalListener(NAME, handler); der Hook hängt im Effekt ein und im Cleanup aus.
 * Herkunft:  eigenes Projekt (privat): frontend/b2b-cv/lib/site/crossTreeSignal.ts, lib/site/doomEvent.ts, lib/site/themeEvent.ts,
 *            lib/site/SiteChrome.tsx (Zeilen 60-82, Sender), lib/site/CodeHero.tsx (Zeilen 20-40, Empfänger)
 * Braucht:   react 19, react-dom 19 (Demo); esbuild zum Bündeln
 * Starten:   npx esbuild fensterereignis-zwischen-baeumen.tsx --bundle --jsx=automatic --outfile=demo.js
 *            dann eine HTML-Seite mit <div id="demo-root"></div><script src="demo.js"></script> öffnen.
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle in headless Chromium (Playwright): Klick im Kopf zählt im Hero hoch,
 *            nach vielen Renders hängt genau ein Listener; dazu tsc --noEmit --strict --jsx react-jsx
 */
import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

// --- im Projekt: eigene Datei, z. B. introEvent.ts --------------------------------------------------
// Steht der Name beim Sender, importiert der Empfänger den Sender (und alles, was daran hängt).
// In einer neutralen Datei zeigt keine Abhängigkeit von einer Komponente zur anderen.
export const INTRO_EVENT = 'app:intro-start'

// --- im Projekt: crossTreeSignal.ts ----------------------------------------------------------------
export function dispatchSignal(eventName: string): void {
  window.dispatchEvent(new Event(eventName))
}

export function useSignalListener(eventName: string, handler: () => void): void {
  useEffect(() => {
    window.addEventListener(eventName, handler)
    return () => window.removeEventListener(eventName, handler)
    // handler steht in den Abhängigkeiten. Ist er bei jedem Render eine neue Funktion, wird bei jedem
    // Render aus- und wieder eingehängt. Das ist nicht falsch, aber unnötig; deshalb gibt der
    // Aufrufer einen stabilen Handler (useCallback) herein.
  }, [eventName, handler])
}

// --- Sender: kennt den Hero nicht ------------------------------------------------------------------
export function Header() {
  return (
    <header>
      <button type="button" onClick={() => dispatchSignal(INTRO_EVENT)}>
        Intro starten
      </button>
    </header>
  )
}

// --- Empfänger: kennt den Kopf nicht ---------------------------------------------------------------
export function Hero() {
  const [starts, setStarts] = useState(0)
  // Funktionale Aktualisierung, damit der Handler keine Abhängigkeit auf `starts` braucht und stabil bleibt.
  const start = useCallback(() => setStarts((n) => n + 1), [])
  useSignalListener(INTRO_EVENT, start)
  return <p data-testid="hero">Intro {starts}x gestartet</p>
}

// --- Demo: zwei Geschwister, kein gemeinsamer State, keine Props ------------------------------------
function Demo() {
  return (
    <>
      <Header />
      <main>
        <Hero />
      </main>
    </>
  )
}

// "use client" nicht vergessen, wenn das in Next.js liegt: window gibt es nur im Browser.
const root = typeof document !== 'undefined' ? document.getElementById('demo-root') : null
if (root) createRoot(root).render(<Demo />)

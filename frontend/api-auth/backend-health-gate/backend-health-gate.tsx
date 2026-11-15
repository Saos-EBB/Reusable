/*
 * Erreichbarkeit des Backends prüfen und sonst eine Offline-Seite zeigen (React)
 *
 * Wozu:      Ein Hook liefert den Zustand des Backends, eine Hüll-Komponente um die ganze
 *            App zeigt bei Ausfall eine Ersatzseite statt lauter Einzelfehler.
 * Ablauf:    1. useBackendHealth(): im Effect sofort und dann alle 30 s GET /health mit 4 s Timeout.
 *            2. Liefert `checking | healthy | unhealthy`.
 *            3. <BackendHealthGate> rendert bei `unhealthy` den Fallback, sonst die Kinder.
 *            4. Das Cleanup des Effects beendet Intervall und laufende Anfrage.
 * Herkunft:  YourBrand: frontend/hooks/useBackendHealth.ts, components/BackendHealthGate.tsx,
 *            components/OfflineFallback.tsx
 * Braucht:   react 19 (geprüft gegen react 19.3.1 / @types/react 19); 'use client' für Next.js.
 *            API-URL in Next über process.env.NEXT_PUBLIC_API_URL, hier eine Konstante.
 * Starten:   im Wurzel-Layout um den Inhalt legen: <BackendHealthGate>{children}</BackendHealthGate>
 * Geprüft:   nein, nur Typprüfung: tsc --noEmit --strict --jsx react-jsx (kein Bundler in der
 *            Prüfumgebung). Die Vanilla-Fassung (.ts) mit derselben Logik ist im Browser geprüft.
 */
'use client'

import { useEffect, useState, type ReactNode } from 'react'

const API_BASE = 'http://localhost:3000/api/v1'
// /health liegt außerhalb des /api/v1-Präfixes an der Wurzel des Backends: nur den Ursprung nehmen.
const HEALTH_URL = `${new URL(API_BASE).origin}/health`

const POLL_INTERVAL_MS = 30_000
const TIMEOUT_MS = 4_000

export type BackendHealth = 'checking' | 'healthy' | 'unhealthy'

export function useBackendHealth(): BackendHealth {
  const [status, setStatus] = useState<BackendHealth>('checking')

  useEffect(() => {
    // Der Effect kann abgebaut sein, bevor eine Antwort eintrifft (Unmount, StrictMode
    // startet Effects doppelt). Danach darf kein setStatus mehr kommen.
    let cancelled = false
    let inFlight: AbortController | null = null

    async function check() {
      // fetch hat kein eigenes Timeout; ein hängender Server hielte die Anfrage sonst offen.
      const controller = new AbortController()
      inFlight = controller
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
      try {
        const res = await fetch(HEALTH_URL, { signal: controller.signal, cache: 'no-store' })
        if (!cancelled) setStatus(res.ok ? 'healthy' : 'unhealthy')
      } catch {
        if (!cancelled) setStatus('unhealthy')
      } finally {
        clearTimeout(timeout)
      }
    }

    void check()
    const id = setInterval(check, POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      clearInterval(id)
      inFlight?.abort()
    }
  }, [])

  return status
}

export function BackendHealthGate({ children }: { children: ReactNode }) {
  const status = useBackendHealth()
  // `checking` rendert die Kinder mit. Sonst flackert bei jedem Seitenaufruf kurz der
  // Fallback auf, bevor die erste Antwort da ist.
  if (status === 'unhealthy') return <OfflineFallback />
  return <>{children}</>
}

function OfflineFallback() {
  return (
    <section role="alert" style={{ minHeight: '100vh', display: 'grid', placeContent: 'center', textAlign: 'center' }}>
      <h1>Gerade nicht erreichbar</h1>
      <p>Der Server antwortet nicht. Es wird automatisch weiter geprüft.</p>
      {/* Neu laden statt nur neu prüfen: Die Kinder waren abgebaut und haben ihre Daten verloren. */}
      <button type="button" onClick={() => window.location.reload()}>Neu laden</button>
    </section>
  )
}

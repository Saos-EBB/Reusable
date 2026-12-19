/*
 * Klappmenü am Handy über `data-open` und reines CSS (React)
 *
 * Wozu:      Kopfleiste mit einer Navigation, die am Handy einklappt. React hält nur `open`; das CSS aus
 *            burger-menue-data-attribut.css macht den Rest. Der Hauptknopf liegt außerhalb der Klappliste.
 * Ablauf:    1. `useState(false)` für „offen“.
 *            2. `data-open={open || undefined}`: Bei `false` rendert React das Attribut gar nicht.
 *            3. Der Burger trägt `aria-expanded` und `aria-controls`.
 *            4. Ein Effekt auf den Pfad schließt das Menü bei jedem Routenwechsel, ein zweiter beim
 *               Verbreitern des Fensters über die Handy-Grenze.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/SiteChrome.tsx; Vollbild-Variante mit Fokus und
 *            Scroll-Sperre: eigenes Projekt (privat): frontend/components/Landing.tsx (`MobileMenu`)
 * Braucht:   react 19, react-dom 19; esbuild zum Bauen; die CSS-Datei aus diesem Ordner.
 *            Im Original kommt der Pfad aus `usePathname()` (next/navigation) und die Links sind <Link>.
 *            Hier steht dafür ein kleiner Ersatz auf Basis des Adress-Hashs, damit es ohne Next.js läuft.
 * Starten:   npx esbuild burger-menue-data-attribut.tsx --bundle --outfile=app.js
 *            Seite: <link rel="stylesheet" href="burger-menue-data-attribut.css">
 *                   <div id="root"></div><script src="app.js"></script>
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle + Playwright/Chromium bei 390 px: geschlossen fehlt das
 *            Attribut data-open ganz, Burger öffnet, Klick auf einen Link wechselt die Route und schließt,
 *            aria-current wandert mit; keine Konsolenfehler. Zusätzlich tsc --noEmit --strict.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'

const ROUTES = [
  { href: '/', label: 'Start' },
  { href: '/projekte', label: 'Projekte' },
  { href: '/kontakt', label: 'Kontakt' },
]

// Ersatz für `usePathname()` aus next/navigation: Pfad = Teil hinter dem `#`.
function usePathname(): string {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener('hashchange', notify)
      return () => window.removeEventListener('hashchange', notify)
    },
    () => location.hash.slice(1) || '/',
  )
}

export function SiteHeader() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  // Schließen bei JEDEM Routenwechsel, egal wodurch (Link im Menü, Zurück-Taste, Weiterleitung).
  // Das ist robuster als ein onClick an jedem einzelnen Link.
  useEffect(() => {
    setOpen(false)
  }, [pathname])

  // Wird das Fenster breit, verschwindet der Burger; ein stehengebliebenes `open` wäre beim nächsten
  // Verkleinern ungefragt wieder da. Die Grenze muss zur Media Query im CSS passen.
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 768px)')
    const close = () => desktop.matches && setOpen(false)
    desktop.addEventListener('change', close)
    return () => desktop.removeEventListener('change', close)
  }, [])

  return (
    <header className="site-head">
      <a className="brand" href="#/">
        Beispiel
      </a>

      {/* `open || undefined` ist der Kniff: `data-open={false}` würde als data-open="false" im DOM
          landen, und der CSS-Selektor [data-open] träfe trotzdem. `undefined` lässt das Attribut weg. */}
      <nav className="site-nav" id="site-nav" aria-label="Hauptnavigation" data-open={open || undefined}>
        {ROUTES.map((route) => (
          <a
            key={route.href}
            className="nav-link"
            href={`#${route.href}`}
            aria-current={pathname === route.href ? 'page' : undefined}
          >
            {route.label}
          </a>
        ))}
      </nav>

      <div className="actions">
        {/* Die eine Handlung, auf die die Seite hinausläuft: außerhalb der <nav>, klappt nie weg. */}
        <a className="cta" href="#/lebenslauf">
          Lebenslauf ↓
        </a>
        <button
          className="burger"
          type="button"
          aria-label="Menü"
          aria-expanded={open}
          aria-controls="site-nav"
          onClick={() => setOpen((value) => !value)}
        >
          <span />
          <span />
          <span />
        </button>
      </div>
    </header>
  )
}
// Für ein Vollbild-Menü (Dialog über der ganzen Seite) reicht das nicht mehr. Dann zusätzlich:
// role="dialog" + aria-modal, Fokus beim Öffnen auf den ersten Link, Escape schließt, und
// `document.body.style.overflow = 'hidden'` solange offen (den alten Wert im Cleanup zurücksetzen).

// Demo
if (typeof document !== 'undefined') {
  createRoot(document.getElementById('root')!).render(
    <>
      <SiteHeader />
      <main>
        <h1>Start</h1>
      </main>
    </>,
  )
}

/*
 * Browser-Zustand erst nach dem Mount zeigen (kein Hydration-Mismatch)
 *
 * Wozu:      Der Server kennt localStorage nicht. Rendert der Browser beim ersten Durchlauf etwas anderes
 *            als das Server-HTML (Korb-Zähler "3", weggeklicktes Banner, "Hallo Anna"), meldet React einen
 *            Hydration-Fehler und baut den Teilbaum neu. Regel: Der erste Render im Browser muss dem
 *            Server-HTML gleichen; alles Browser-Eigene kommt erst danach.
 * Ablauf:    1. useHydrated() liefert auf dem Server und beim ersten Browser-Render false, danach true.
 *            2. Komponenten zeigen Browser-Zustand nur, wenn hydrated true ist (Badge, Login-Anzeige).
 *            3. Geschützte Bereiche rendern bis dahin null.
 *            4. Für reine Browser-Fähigkeiten ("gibt es speechSynthesis?") reicht useSyncExternalStore
 *               mit Server-Snapshot false; ganz ohne Effekt und State.
 *            5. Jeder Zugriff auf localStorage steckt in try/catch.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/Cart.tsx (useHydrated), frontend/app/(app)/layout.tsx (Zeilen 45-100);
 *            YourBrand: frontend/components/DemoBanner.tsx (Zeilen 1-40), frontend/components/assist/ReadAloud.tsx (Zeilen 1-30)
 * Braucht:   react 19, react-dom 19; esbuild für die Demo
 * Starten:   npx esbuild hydration-sicher-localstorage.tsx --bundle --jsx=automatic --outfile=demo.js
 *            Server-HTML: renderToString(<Demo />) aus react-dom/server in <div id="demo-root"> schreiben,
 *            dahinter <script src="demo.js"></script>. Ohne Server-HTML rendert die Demo einfach clientseitig.
 * Geprüft:   ja, am 2026-11-15: mit renderToString erzeugtes HTML in headless Chromium (Playwright) hydriert,
 *            localStorage vorbelegt (Korb 3, Banner weggeklickt): keine Hydration-Warnung, Badge erscheint nach dem Mount;
 *            dazu tsc --noEmit --strict --jsx react-jsx
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'

// ---------- 1. Der Hook ----------
// false auf dem Server, false beim ersten Render im Browser, true ab dem nächsten Frame.
export function useHydrated(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    // Effekte laufen auf dem Server nie, im Browser erst nach dem Hydrieren.
    // requestAnimationFrame statt setReady(true) direkt: die Lint-Regel react-hooks/set-state-in-effect
    // verbietet synchrones setState im Effekt. Der Preis ist ein Frame Verzögerung.
    const id = requestAnimationFrame(() => setReady(true))
    return () => cancelAnimationFrame(id)
  }, [])
  return ready
}

// ---------- 2. Variante ohne Effekt, für Fähigkeiten des Browsers ----------
// useSyncExternalStore kennt genau diesen Fall: dritter Parameter = Wert auf dem Server UND beim Hydrieren.
// Danach schaltet React von selbst auf den Browser-Wert um. Der Snapshot muss bei gleichem Zustand
// denselben Wert liefern (Primitive sind unkritisch, ein frisch gebautes Objekt/Array wäre eine Endlosschleife).
const noSubscribe = () => () => {} // der Wert ändert sich zur Laufzeit nicht
export function useBrowserValue<T extends string | number | boolean>(read: () => T, onServer: T): T {
  return useSyncExternalStore(noSubscribe, read, () => onServer)
}

// ---------- 3. localStorage darf werfen ----------
// Privater Modus, gesperrte Cookies, voller Speicher: getItem/setItem werfen dann. Ein Banner ist
// keinen Absturz der Seite wert.
function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}
function writeFlag(key: string): void {
  try { localStorage.setItem(key, '1') } catch { /* dann erscheint es beim nächsten Besuch eben wieder */ }
}
function readNumber(key: string): number {
  try { return Number(localStorage.getItem(key)) || 0 } catch { return 0 }
}

// ---------- 4. Anwendungen ----------
// Zähler am Korb-Symbol: der Server rendert nie eine Zahl, der Browser erst nach dem Mount.
export function CartLink() {
  const hydrated = useHydrated()
  const count = hydrated ? readNumber('demo.cartCount') : 0
  return (
    <a href="/cart" aria-label={`Warenkorb, ${count} Artikel`}>
      Warenkorb {hydrated && count > 0 && <span data-testid="badge">{count}</span>}
    </a>
  )
}

// Wegklickbares Banner. Startwert "weggeklickt": so blitzt es bei Leuten, die es schon geschlossen
// haben, nicht kurz auf. Wer es noch nie gesehen hat, bekommt es einen Frame später.
export function DismissibleBanner({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const [dismissed, setDismissed] = useState(true)
  useEffect(() => {
    const id = requestAnimationFrame(() => setDismissed(readFlag(storageKey)))
    return () => cancelAnimationFrame(id)
  }, [storageKey])
  if (dismissed) return null
  return (
    <div role="status" data-testid="banner">
      {children}
      <button type="button" onClick={() => { writeFlag(storageKey); setDismissed(true) }}>Schließen</button>
    </div>
  )
}

// Geschützter Bereich: bis klar ist, ob jemand angemeldet ist, gar nichts rendern. Sonst sieht ein
// Gast kurz das Gerüst der Admin-Seite, oder ein Angemeldeter kurz die Login-Aufforderung.
// (Das ist nur Anzeige. Die echte Prüfung macht der Server bei jedem API-Aufruf.)
export function Gate({ children }: { children: ReactNode }) {
  const hydrated = useHydrated()
  if (!hydrated) return null
  const loggedIn = readFlag('demo.loggedIn')
  return loggedIn ? <>{children}</> : <p data-testid="login-hint">Bitte anmelden.</p>
}

// Knopf nur zeigen, wenn der Browser die Funktion hat.
export function ShareButton() {
  const supported = useBrowserValue(() => 'share' in navigator, false)
  if (!supported) return null
  return <button type="button" onClick={() => void navigator.share({ url: location.href })}>Teilen</button>
}

/*
 * So NICHT (alle drei erzeugen einen Mismatch oder stürzen auf dem Server ab):
 *   const [count] = useState(() => Number(localStorage.getItem('cart')))        // Server: localStorage is not defined
 *   const count = typeof window === 'undefined' ? 0 : readNumber('cart')         // Server 0, erster Browser-Render 3
 *   {new Date().toLocaleTimeString()}                                            // Server- und Browserzeit unterscheiden sich
 */

// ---------- Demo ----------
export function Demo() {
  return (
    <>
      <header><CartLink /> <ShareButton /></header>
      <DismissibleBanner storageKey="demo.bannerDismissed">Dies ist eine Testumgebung.</DismissibleBanner>
      <Gate><p data-testid="secret">Nur für Angemeldete.</p></Gate>
    </>
  )
}

const root = typeof document !== 'undefined' ? document.getElementById('demo-root') : null
if (root) {
  // Hat der Server schon HTML geliefert, wird hydriert; Abweichungen landen als Fehler in der Konsole.
  if (root.hasChildNodes()) hydrateRoot(root, <Demo />, { onRecoverableError: (e) => console.error('Hydration:', e) })
  else createRoot(root).render(<Demo />)
}

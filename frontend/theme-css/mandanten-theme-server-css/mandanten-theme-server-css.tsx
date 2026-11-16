/*
  White-Label-Theme aus einer Server-Config: Root-Layout und Provider in Next.js (Teil 2 von 3)

  Wozu:      Das Theme des Mandanten soll schon im ERSTEN HTML stehen. Lädt der Browser die Config erst
             nach dem Start, sieht man kurz die Standardfarben und die falsche Schrift. Darum holt das
             Root-Layout die Config auf dem Server und schreibt sie als <style> und data-Attribute ins Dokument.
  Ablauf:    1. getTenant() holt die Config serverseitig; React.cache sorgt dafür, dass generateMetadata und
                Layout im selben Request nur einmal fragen. Fehler ergeben die Fallback-Config.
             2. themeTokensCss() (aus der .ts) liefert geprüften CSS-Text; er kommt als <style> in den <head>.
             3. data-font / data-radius / data-nav auf <html>: darauf schaltet das Stylesheet (.css) um.
             4. Ein Inline-Script setzt dark|light, bevor gezeichnet wird (eigener Eintrag: theme-ohne-flackern).
             5. TenantProvider reicht dieselbe Config per Context an Client-Komponenten weiter: kein zweiter
                Fetch im Browser.
  Herkunft:  YourBrand: frontend/app/layout.tsx, frontend/lib/tenant/server.ts, frontend/components/TenantProvider.tsx
  Braucht:   next 15/16 (App Router), react 19; mandanten-theme-server-css.ts und .css im selben Ordner
  Starten:   als app/layout.tsx in ein Next-Projekt legen (Provider-Teil in eine eigene Datei, siehe unten),
             BACKEND_INTERNAL_URL setzen, npm run dev
  Geprüft:   ja, am 2026-11-16, aber ohne Next: mit tsc (--jsx react-jsx) übersetzt, RootLayout mit
             react-dom/server (React 19) gegen einen lokalen Test-Server gerendert und das HTML samt .css in
             Playwright geladen (Farben je Modus, data-Attribute, Fallback bei totem Backend). Für den Test
             war die CSS-Importzeile entfernt. Nicht geprüft: das Zusammenlegen der Anfragen durch
             React.cache (wirkt nur im Server-Components-Renderer) und die Hydration in Next.

  WICHTIG für Next.js: Der Abschnitt „Client-Teil“ unten gehört in eine eigene Datei mit 'use client' in
  der ersten Zeile. createContext darf in einer Server-Komponente nicht aufgerufen werden. Hier steht beides
  in einer Datei, damit das Muster an einem Stück lesbar ist.
*/

import { cache, createContext, useContext, type ReactNode } from 'react'
// Mit Endung importiert, weil .ts und .tsx hier gleich heißen und je nach Bundler eine andere zuerst gewinnt
// (tsconfig: allowImportingTsExtensions). Im Projekt haben die Dateien verschiedene Namen, dann ohne Endung.
import { FALLBACK_TENANT, normalizeTenant, themeTokensCss, type TenantConfig } from './mandanten-theme-server-css.ts'
import './mandanten-theme-server-css.css'

// ---------- Server-Teil (app/layout.tsx) ----------

// Interne Adresse des Backends, nur auf dem Server bekannt (kein NEXT_PUBLIC_). Der Browser fragt nie selbst.
const backendUrl = process.env.BACKEND_INTERNAL_URL ?? 'http://localhost:3000'

// cache() merkt sich das Ergebnis für die Dauer EINES Requests. Ohne es fragen generateMetadata() und das
// Layout getrennt. `cache: 'no-store'`, weil Next das Fetch-Ergebnis sonst über Requests hinweg behält und
// ein geändertes Theme erst nach dem nächsten Build ankäme.
export const getTenant = cache(async (): Promise<TenantConfig> => {
  try {
    const res = await fetch(`${backendUrl}/api/v1/tenant`, { cache: 'no-store' })
    if (!res.ok) return FALLBACK_TENANT
    return normalizeTenant(await res.json())
  } catch {
    return FALLBACK_TENANT // Backend weg: Standard-Look statt Fehlerseite
  }
})

export async function generateMetadata() {
  const tenant = await getTenant()
  return { title: tenant.brand.name }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const tenant = await getTenant()
  const tokensCss = themeTokensCss(tenant.theme)
  const { layout } = tenant.theme

  // normalizeTenant hat den Wert schon auf zwei Wörter verengt. Die Zeile steht trotzdem hier: was in ein
  // Inline-Script interpoliert wird, soll man an der Stelle selbst als harmlos erkennen können.
  const defaultMode = tenant.theme.default === 'light' ? 'light' : 'dark'
  const themeInit =
    `(function(){var c=document.documentElement.classList;` +
    `try{var t=localStorage.getItem('theme');c.add(t==='light'||t==='dark'?t:'${defaultMode}')}` +
    `catch(e){c.add('${defaultMode}')}})()`

  return (
    <html
      lang="de"
      // Das Inline-Script hängt eine Klasse an <html>, die der Server nicht kennt. Ohne diese Angabe
      // meldet React beim Hydrieren einen Unterschied.
      suppressHydrationWarning
      data-font={layout.font}
      data-radius={layout.radius} // undefined = Attribut fehlt, dann gilt der Standard des Stylesheets
      data-nav={layout.nav}
    >
      {/* Ternary statt &&: '' && <style/> ergibt den leeren String, und der wäre ein Textknoten im <head>.
          Der Browser wirft ihn weg, React erwartet ihn: Hydration-Fehler. */}
      <head>{tokensCss ? <style id="tenant-theme">{tokensCss}</style> : null}</head>
      <body>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
        <TenantProvider config={tenant}>{children}</TenantProvider>
      </body>
    </html>
  )
}

// ---------- Client-Teil (eigene Datei components/TenantProvider.tsx, erste Zeile: 'use client') ----------

const TenantContext = createContext<TenantConfig>(FALLBACK_TENANT)

// Die Config wandert als Prop vom Server in den Client. Sie muss also reines JSON sein (keine Funktionen,
// kein Date) und steht lesbar im HTML: nichts hineinlegen, was der Besucher nicht sehen darf.
export function TenantProvider({ config, children }: { config: TenantConfig; children: ReactNode }) {
  // Hier ist auch der Platz für Defaults, die der Mandant vorgibt, der Nutzer aber überstimmen darf
  // (Sprache, Theme): in einem useEffect nur setzen, solange im Speicher des Besuchers noch nichts steht.
  return <TenantContext.Provider value={config}>{children}</TenantContext.Provider>
}

export function useTenant(): TenantConfig {
  return useContext(TenantContext)
}

// Beispiel für eine Client-Komponente, die den Mandanten braucht
export function BrandName() {
  return <>{useTenant().brand.name}</>
}

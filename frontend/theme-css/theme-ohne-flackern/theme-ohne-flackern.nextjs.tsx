/*
  Dark/Light ohne Aufblitzen, Variante Next.js: blockierendes Inline-Script vor der Hydration, zustand-Store

  Wozu:      Der Server kennt die Theme-Wahl des Besuchers nicht (sie liegt im localStorage). Er liefert also
             HTML ohne Theme-Klasse. Setzt erst React die Klasse, sieht man bis zur Hydration das falsche
             Theme aufblitzen. Ein winziges Script, das VOR dem ersten Zeichnen läuft, liest den Speicher und
             setzt dark|light auf <html>.
  Ablauf:    1. Store (zustand + persist) hält theme und merkt sich, ob der Besucher selbst gewählt hat.
             2. themeInitScript() baut den Script-Text: persistierten Store lesen ({state:{theme}}), Klasse
                setzen, bei jedem Fehler den Standard nehmen.
             3. Das Root-Layout gibt das Script mit strategy="beforeInteractive" aus und setzt
                suppressHydrationWarning auf <html>.
             4. Nach der Hydration gleicht ThemeInitializer Store und DOM ab und wendet den Standard des
                Servers an, solange der Besucher nichts gewählt hat.
             5. Jeder Wechsel im Store setzt die Klasse selbst; persist schreibt den Speicher.
             6. global-error.tsx ersetzt das Root-Layout und muss das Script wiederholen.
  Herkunft:  YourBrand: frontend/app/layout.tsx, frontend/components/ThemeInitializer.tsx,
             frontend/lib/store/themeStore.ts, frontend/app/global-error.tsx;
             eigenes Projekt (privat): frontend/app/layout.tsx, frontend/components/ThemeInitializer.tsx, frontend/lib/store/themeStore.ts
  Braucht:   next 15/16 (App Router), react 19, zustand 5
  Starten:   Teile in ein Next-Projekt legen (Dateinamen stehen an den Abschnitten), npm run dev
  Geprüft:   ja, am 2026-11-16, aber ohne Next: mit esbuild gebündelt (next/script durch einen Platzhalter
             ersetzt, react 19, zustand 5) und in Playwright (headless Chromium) geladen. Geprüft: das
             erzeugte Script setzt die Klasse vor dem ersten <body>-Element, auch bei kaputtem Speicherinhalt;
             Store und ThemeInitializer (Standard ohne Wahl, Wechsel, Neuladen, Format im Speicher).
             Nicht geprüft: next/script selbst und die Hydration in Next.

  WICHTIG für Next.js: Store und ThemeInitializer sind Client-Code und gehören in eigene Dateien mit
  'use client' in der ersten Zeile. Hier steht alles in einer Datei, damit das Muster an einem Stück lesbar ist.

  Im Original behoben: Dort setzte ThemeInitializer den Server-Standard über setTheme(). persist schrieb
  ihn sofort in den Speicher, und ab dem zweiten Besuch galt er als „eigene Wahl“: ein später geänderter
  Standard kam bei diesen Besuchern nie mehr an. Hier merkt sich der Store ausdrücklich, ob gewählt wurde.
*/

import Script from 'next/script'
import { useEffect, type ReactNode } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Theme = 'dark' | 'light'

// Der Schlüssel steht an zwei Stellen, die sich nicht sehen: im Store und im Script-Text. Eine Konstante
// für beide, sonst liest das Script nach einer Umbenennung still ins Leere.
const STORAGE_KEY = 'app-theme'

// ---------- lib/store/themeStore.ts ('use client') ----------

function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return // der Store wird auch auf dem Server importiert
  const root = document.documentElement
  root.classList.remove('dark', 'light')
  root.classList.add(theme)
}

interface ThemeState {
  theme: Theme
  chosen: boolean // hat der Besucher selbst umgeschaltet?
  toggleTheme: () => void
  useDefault: (theme: Theme) => void
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      chosen: false,
      toggleTheme: () => {
        const next: Theme = get().theme === 'dark' ? 'light' : 'dark'
        set({ theme: next, chosen: true })
        applyTheme(next) // DOM hier setzen, nicht in einer Komponente: gilt dann für jeden Aufrufer
      },
      // Standard des Servers (Mandant, site.json): gilt nur, solange nichts gewählt wurde
      useDefault: (theme) => {
        if (get().chosen) return
        set({ theme })
        applyTheme(theme)
      },
    }),
    {
      name: STORAGE_KEY,
      // Ohne eigene Wahl wird kein Theme gespeichert. Das Inline-Script findet dann keins und nimmt den
      // Standard, den der Server gerade liefert.
      partialize: (state) => (state.chosen ? { theme: state.theme, chosen: true } : {}),
      // Läuft, sobald persist den Speicher gelesen hat. Nur eine echte Wahl anwenden: der Startwert
      // 'dark' des Stores würde sonst den vom Script gesetzten Standard kurz überschreiben.
      onRehydrateStorage: () => (state) => {
        if (state?.chosen) applyTheme(state.theme)
      },
    },
  ),
)

// ---------- Script-Text (bleibt beim Layout, wird auf dem Server gebaut) ----------

// Das Ergebnis läuft im Browser, bevor irgendein Modul geladen ist: kein Import, kein modernes JS nötig,
// alles in try/catch (localStorage wirft im privaten Modus oder bei gesperrten Cookies; der Inhalt kann
// von einer alten Version stammen oder von Hand verändert sein).
// persist speichert als {"state":{"theme":"light",…},"version":0}, darum JSON.parse(raw).state.
export function themeInitScript(defaultTheme: Theme): string {
  // Der Standard wird in Programmtext eingesetzt. Er kommt aus einer Config, also hier auf genau zwei
  // Wörter verengen; alles andere wäre eine Stelle, an der fremder Text zu Code wird.
  const fallback = defaultTheme === 'light' ? 'light' : 'dark'
  return (
    `(function(){var c=document.documentElement.classList;` +
    `try{var raw=localStorage.getItem(${JSON.stringify(STORAGE_KEY)});` +
    `var st=raw?JSON.parse(raw).state:null;var t=st&&st.theme;` +
    // Auch der gelesene Wert wird nicht blind als Klasse gesetzt
    `c.add(t==='light'||t==='dark'?t:'${fallback}')}` +
    `catch(e){c.add('${fallback}')}})()`
  )
}

// ---------- components/ThemeInitializer.tsx ('use client') ----------

export function ThemeInitializer({ defaultTheme }: { defaultTheme: Theme }) {
  useEffect(() => {
    const store = useThemeStore.getState()
    store.useDefault(defaultTheme)
    // Store und DOM in Deckung bringen, falls etwas anderes die Klasse verändert hat
    applyTheme(useThemeStore.getState().theme)
  }, [defaultTheme])
  return null
}

// ---------- app/layout.tsx (Server-Komponente) ----------

export default function RootLayout({ children }: { children: ReactNode }) {
  // Im echten Projekt aus der Server-Config (Mandant, site.json). Mehr als diesen Standard kennt der
  // Server nicht; die Wahl des Besuchers sieht nur der Browser.
  const defaultTheme: Theme = 'dark'

  return (
    // suppressHydrationWarning: das Script hängt eine Klasse an <html>, die im Server-HTML fehlt. Die
    // Angabe gilt nur für dieses eine Element, nicht für seine Kinder.
    <html lang="de" suppressHydrationWarning>
      <body>
        {/* beforeInteractive: Next zieht das Script in den <head> und führt es vor allen Bundles aus.
            Geht nur im Root-Layout. */}
        <Script id="theme-init" strategy="beforeInteractive">
          {themeInitScript(defaultTheme)}
        </Script>
        <ThemeInitializer defaultTheme={defaultTheme} />
        {children}
      </body>
    </html>
  )
}

// ---------- app/global-error.tsx ('use client') ----------

// Stürzt das Root-Layout ab, rendert Next NUR diese Komponente, mit eigenem <html>. Das Script aus dem
// Layout ist dann nicht dabei, die Seite stünde ohne Theme-Klasse da und alle var(--color-…) wären leer.
// Darum hier noch einmal, als schlichtes <script>, und Farben mit Notwert im var().
export function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="de">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript('dark') }} />
      </head>
      <body style={{ background: 'var(--color-background, #0b1326)', color: 'var(--color-on-surface, #dae2fd)' }}>
        <p>Etwas ist schiefgegangen.</p>
        <button type="button" onClick={reset}>Neu laden</button>
      </body>
    </html>
  )
}

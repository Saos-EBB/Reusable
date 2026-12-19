/*
  Dark/Light ohne Aufblitzen, Variante Vite-SPA: Store mit eigenem localStorage-Zugriff

  Wozu:      In einer reinen Client-App gibt es keinen Server, der ein Script ins HTML schreibt. Das Theme
             wird in der allerersten Zeile des Einstiegs gesetzt, vor dem ersten Render. Der Store liest und
             schreibt den Speicher selbst (ein Wert, ein Schlüssel) statt über eine Persist-Schicht: so
             bleibt sichtbar, WANN geschrieben wird, nämlich nur bei einer echten Wahl des Besuchers.
  Ablauf:    1. stored(): Wert lesen, auf dark|light prüfen, bei Fehler null.
             2. Startwert des Stores = gespeicherte Wahl, sonst der Standard aus der index.html.
             3. applyTheme(store.get()) als Erstes im Einstieg, vor dem Rendern.
             4. setTheme(): speichern (try/catch), Klasse setzen, Hörer benachrichtigen.
             5. useDefault(): Standard aus der später geladenen Mandanten-Config; wirkt nur, solange der
                Besucher nichts gewählt hat, und schreibt NICHT in den Speicher.
  Herkunft:  eigenes Projekt (privat): frontend/src/store/theme.ts, frontend/src/main.tsx, frontend/src/tenant.ts
             (dort ein zustand-Store; hier ohne Bibliothek, mit derselben Schnittstelle)
  Braucht:   nichts; Seite: theme-ohne-flackern.vite.html
  Starten:   npx tsc --target es2022 --module es2022 theme-ohne-flackern.vite.ts
             dann theme-ohne-flackern.vite.html im Browser öffnen
  Geprüft:   ja, am 2026-11-16: tsc --strict, dann mit Playwright (headless Chromium): Mandanten-Standard
             wirkt ohne Wahl und schreibt nichts in den Speicher, Wahl wird gespeichert und übersteht das
             Neuladen, Standard wird danach ignoriert, gesperrter Speicher führt zu keinem Fehler
*/

type Theme = 'dark' | 'light'

const STORAGE_KEY = 'app-theme'

// „Hat der Besucher gewählt?“ ist dieselbe Frage wie „steht ein gültiger Wert im Speicher?“.
function stored(): Theme | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : null // alte oder fremde Werte zählen nicht
  } catch {
    return null // privater Modus, Speicher gesperrt
  }
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement
  root.classList.remove('dark', 'light')
  root.classList.add(theme)
}

// Kleinster Store: Wert, Hörer, zwei Aktionen. subscribe/get passen so auf Reacts useSyncExternalStore;
// mit zustand wäre es create() mit denselben zwei Aktionen.
const listeners = new Set<() => void>()
let current: Theme = stored() ?? 'dark' // 'dark' = die Klasse, die in der index.html steht

const themeStore = {
  get: (): Theme => current,

  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },

  // Wahl des Besuchers
  setTheme(theme: Theme): void {
    try {
      localStorage.setItem(STORAGE_KEY, theme)
    } catch {
      // Speichern geht nicht: das Theme gilt trotzdem, aber nur für diesen Tab
    }
    current = theme
    applyTheme(theme)
    listeners.forEach((listener) => listener())
  },

  // Standard des Mandanten. Die Config kommt erst nach dem Start per fetch, darum eine eigene Aktion.
  // Sie fragt den Speicher, nicht eine Variable: auch eine Wahl aus einem anderen Tab zählt.
  useDefault(theme: Theme): void {
    if (stored()) return
    current = theme
    applyTheme(theme)
    listeners.forEach((listener) => listener())
  },
}

// ---------- Einstieg (im Projekt src/main.ts, VOR createRoot(...).render) ----------
applyTheme(themeStore.get())

// ---------- Verdrahtung mit der Demo-Seite ----------
function renderStatus(): void {
  const status = document.getElementById('status')
  if (status) status.textContent = `theme=${themeStore.get()}  gespeichert=${stored() ?? '(nichts)'}`
}

themeStore.subscribe(renderStatus)
renderStatus()

document.getElementById('toggle')?.addEventListener('click', () => {
  themeStore.setTheme(themeStore.get() === 'dark' ? 'light' : 'dark')
})

// Steht für: Mandanten-Config ist geladen und nennt „hell“ als Standard
document.getElementById('tenant-default')?.addEventListener('click', () => {
  themeStore.useDefault('light')
})

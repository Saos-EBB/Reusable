/*
 * Zustand-Stores mit `persist`: nur Teile speichern, Format versionieren
 *
 * Wozu:      Ein Store soll einen Seitenwechsel oder Neustart des Browsers überleben, aber nicht mit allem:
 *            kurzlebige Felder (Klickzähler, offene Dialoge, "gesperrt"-Flag vom Server) gehören nicht in den
 *            Speicher. Und wenn sich das gespeicherte Format ändert, dürfen alte Daten die neue Version nicht stören.
 * Ablauf:    1. create<T>()(persist(initializer, optionen)) legt den Store an; `name` ist der Key im Speicher.
 *            2. partialize(state) gibt zurück, was gespeichert wird. Alles andere startet nach dem Laden mit dem Anfangswert.
 *            3. version + migrate: liegt im Speicher eine andere Versionsnummer, läuft migrate(alt, alteVersion)
 *               und liefert Daten im neuen Format (oder verwirft sie).
 *            4. onRehydrateStorage: läuft nach dem Laden, für Nebenwirkungen außerhalb des Stores (Klasse auf <html>).
 *            5. Außerhalb von React liest man mit useStore.getState(); Selektoren mit optionalem Parameter
 *               funktionieren im Hook und außerhalb.
 * Herkunft:  YourBrand: frontend/lib/store/authStore.ts, hiddenStore.ts, languageStore.ts, themeStore.ts;
 *            eigenes Projekt (privat): frontend/lib/store/authStore.ts
 * Braucht:   zustand 5, react 19 (create() aus 'zustand' ist der React-Hook; die Demo ruft ihn nur über getState())
 * Starten:   npm i zustand react && node zustand-persist-partialize-migrate.ts
 * Geprüft:   ja, am 2026-11-16 mit node zustand-persist-partialize-migrate.ts (Node 22, zustand 5, react 19) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict' // nur für die Demo am Dateiende
import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

// ---------------------------------------------------------------- Speicher
// Im Browser braucht man das nicht: ohne `storage`-Option nimmt persist von selbst localStorage.
// Hier steht ein Ersatz im Arbeitsspeicher, damit die Demo unter Node läuft und "alte Daten" vorbereiten kann.
const memory = new Map<string, string>()
const memoryStorage: StateStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => { memory.set(key, value) },
  removeItem: (key) => { memory.delete(key) },
}
const storage = createJSONStorage(() => (typeof localStorage !== 'undefined' ? localStorage : memoryStorage))

// So sah der Speicher der VORIGEN App-Version aus (Version 0: mit Token und Mailadresse). Liegt schon vor dem
// Anlegen des Stores bereit, denn mit einem synchronen Speicher lädt persist sofort beim create().
memory.set('demo-auth', JSON.stringify({
  state: { accessToken: 'old.token.value', user: { id: 'u1', role: 'admin', email: 'someone@example.com' } },
  version: 0,
}))

// ---------------------------------------------------------------- Store 1: partialize + version/migrate
export type Role = 'user' | 'admin' | 'owner'

export interface User {
  id: string
  role: Role
  nickname: string | null
}

export interface AuthState {
  user: User | null
  // kommt bei jeder Antwort neu vom Server und soll einen Neustart NICHT überleben
  isBanned: boolean
  setUser: (user: User) => void
  setBanned: (banned: boolean) => void
  clearAuth: () => void
}

// Was im Speicher liegt, ist ein eigener Typ: nur die Felder, die partialize auswählt
type PersistedAuth = Pick<AuthState, 'user'>

// Doppelte Klammern create<AuthState>()(…): der erste Aufruf legt nur den Typ fest, der zweite bekommt die
// Middleware. Mit einfachen Klammern kann TypeScript die Typen von persist nicht ableiten.
export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      isBanned: false,
      // Felder einzeln übernehmen statt `{ user }`: was der Server zusätzlich mitschickt, landet so nicht im Speicher
      setUser: (user) => set({ user: { id: user.id, role: user.role, nickname: user.nickname } }),
      setBanned: (isBanned) => set({ isBanned }),
      clearAuth: () => set({ user: null, isBanned: false }),
    }),
    {
      // Der Key im Speicher. Mit Projektpräfix, denn alle Projekte auf localhost:3000 teilen sich localStorage.
      name: 'demo-auth',
      storage,
      // Ohne partialize würde der ganze State gespeichert (Funktionen fallen bei JSON.stringify heraus,
      // isBanned aber nicht). Rückgabe = genau das, was im Speicher steht.
      partialize: (state): PersistedAuth => ({ user: state.user }),
      // Die Versionsnummer steht neben den Daten im Speicher. Ohne Angabe ist sie 0.
      // Erhöhen, sobald sich die Form der gespeicherten Daten ändert.
      version: 1,
      // Läuft nur, wenn die gespeicherte Version von `version` abweicht. `persisted` ist unknown: es stammt aus
      // einer alten Version oder wurde von Hand verändert.
      // Fehlt migrate bei abweichender Version, meldet zustand einen Fehler und nimmt den Anfangszustand.
      migrate: (persisted, fromVersion): PersistedAuth => {
        if (fromVersion === 0) {
          // Version 0 hielt das Login-Token im Speicher. Seit Version 1 liegt es im httpOnly-Cookie; die alte
          // Sitzung ist damit wertlos, also verwerfen (der Nutzer meldet sich einmal neu an).
          return { user: null }
          // Alternative, wenn alte Daten wertvoll sind: umbauen statt verwerfen, Schritt für Schritt je Version:
          //   const old = persisted as { user?: { id: string; role: Role } }
          //   return { user: old.user ? { ...old.user, nickname: null } : null }
        }
        return persisted as PersistedAuth
      },
    },
  ),
)

// Selektor mit Überladung: als Hook-Selektor (useAuthStore(selectUserRole)) bekommt er den State übergeben,
// außerhalb von React (fetch-Wrapper, Router-Guard) ruft man ihn ohne Argument und er liest über getState().
export function selectUserRole(state: AuthState): Role | null
export function selectUserRole(): Role | null
export function selectUserRole(state?: AuthState): Role | null {
  return (state ?? useAuthStore.getState()).user?.role ?? null
}

// Variante, falls doch ein JWT im Store liegt: Rolle/ID aus dem Payload lesen. NUR für die Anzeige
// (Menüpunkt zeigen oder nicht). Die Signatur wird hier nicht geprüft; ob jemand etwas darf, entscheidet der Server.
export function readJwtPayload(token: string): Record<string, unknown> | null {
  try {
    // JWT nutzt Base64-URL (- und _ statt + und /), atob kennt nur das normale Alphabet
    const base64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(base64)) as Record<string, unknown>
  } catch {
    return null // kein JWT, abgeschnitten, kein JSON
  }
}

// ---------------------------------------------------------------- Store 2: onRehydrateStorage
type Theme = 'dark' | 'light'

interface ThemeState {
  theme: Theme
  // zählt nur für den Moment (z. B. Easter-Egg nach 7 Klicks) und wird deshalb nicht gespeichert
  clickCount: number
  toggleTheme: () => void
  countClick: () => void
}

// Die Wirkung nach außen. Der Store allein ändert an der Seite nichts; ohne diesen Aufruf nach dem Laden
// stünde im Store 'light', die Seite bliebe aber dunkel.
const appliedThemes: Theme[] = [] // nur für die Demo, damit der Aufruf prüfbar ist
function applyTheme(theme: Theme): void {
  appliedThemes.push(theme)
  if (typeof document === 'undefined') return // Server-Rendering, Node
  document.documentElement.classList.remove('dark', 'light')
  document.documentElement.classList.add(theme)
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: 'dark',
      clickCount: 0,
      toggleTheme: () => {
        const next: Theme = get().theme === 'dark' ? 'light' : 'dark'
        set({ theme: next })
        applyTheme(next)
      },
      countClick: () => set((s) => ({ clickCount: s.clickCount + 1 })),
    }),
    {
      name: 'demo-theme',
      storage,
      partialize: (state) => ({ theme: state.theme }),
      // Äußere Funktion: läuft VOR dem Laden. Die zurückgegebene Funktion läuft DANACH, mit dem geladenen State
      // (undefined bei einem Fehler). Achtung: die Seite ist bis dahin schon einmal gezeichnet; gegen das
      // Aufblitzen des falschen Themes hilft nur ein kleines Inline-Skript im <head>, das die Klasse vorab setzt.
      onRehydrateStorage: () => (state, error) => {
        if (state && !error) applyTheme(state.theme)
      },
    },
  ),
)

// ---------------------------------------------------------------- Demo
// 1. Alte Daten (Version 0) wurden beim Anlegen migriert: Token weg, niemand angemeldet
assert.equal(useAuthStore.getState().user, null)
assert.equal(selectUserRole(), null)

// 2. Nur der ausgewählte Teil landet im Speicher, samt neuer Versionsnummer
useAuthStore.getState().setUser({ id: 'u2', role: 'owner', nickname: 'mo', ...{ email: 'not-stored@example.com' } })
useAuthStore.getState().setBanned(true)
assert.deepEqual(JSON.parse(memory.get('demo-auth')!), {
  state: { user: { id: 'u2', role: 'owner', nickname: 'mo' } },
  version: 1,
})

// 3. Selektor in beiden Formen
assert.equal(selectUserRole(), 'owner')
assert.equal(selectUserRole(useAuthStore.getState()), 'owner')

// 4. "Neu laden": Store auf Anfang, dann aus dem Speicher holen. user kommt zurück, isBanned nicht.
useAuthStore.setState({ user: null, isBanned: false })
memory.set('demo-auth', JSON.stringify({ state: { user: { id: 'u2', role: 'owner', nickname: 'mo' } }, version: 1 }))
await useAuthStore.persist.rehydrate()
assert.equal(useAuthStore.getState().user?.nickname, 'mo')
assert.equal(useAuthStore.getState().isBanned, false)
assert.equal(typeof useAuthStore.getState().setUser, 'function', 'Aktionen bleiben nach dem Laden erhalten')

// 5. Theme: beim Anlegen lag nichts im Speicher, onRehydrateStorage lief trotzdem mit dem Anfangswert
assert.deepEqual(appliedThemes, ['dark'])
useThemeStore.getState().countClick()
useThemeStore.getState().toggleTheme()
assert.deepEqual(JSON.parse(memory.get('demo-theme')!), { state: { theme: 'light' }, version: 0 })
await useThemeStore.persist.rehydrate()
assert.deepEqual(appliedThemes, ['dark', 'light', 'light'])

// 6. JWT-Payload nur zur Anzeige lesen (Base64-URL), kaputte Eingabe liefert null
const payload = Buffer.from(JSON.stringify({ sub: 'u2', role: 'admin', note: '???>>>' })).toString('base64url')
assert.equal(readJwtPayload(`header.${payload}.signature`)?.role, 'admin')
assert.equal(readJwtPayload('kein-jwt'), null)

console.log('ok: migrate verwirft Version 0, partialize speichert nur user bzw. theme, onRehydrateStorage wendet das Theme an')

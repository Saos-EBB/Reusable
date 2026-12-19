/*
 * Login per httpOnly-Cookie: im Browser nur merken, wer angemeldet ist (React mit zustand)
 *
 * Wozu:      Das Login-Token liegt im httpOnly-Cookie und ist für JavaScript unsichtbar. Der Store hält
 *            nur `{id, role, nickname}` für die Anzeige und überlebt das Neuladen. Weil diese Erinnerung
 *            veralten kann, prüft das Layout beim Laden mit /auth/me, ob das Cookie noch gilt.
 * Ablauf:    1. zustand-Store mit `persist`: gespeichert wird nur `user`.
 *            2. `version` + `migrate`: Ein alter Eintrag (damals mit Token) wird verworfen.
 *            3. fetchApi schickt `credentials: 'include'`; ein 401 leert den Store.
 *            4. Das Layout fragt einmal je angemeldetem Nutzer /auth/me ab.
 * Herkunft:  eigenes Projekt (privat): frontend/lib/store/authStore.ts, frontend/lib/api.ts, frontend/app/(app)/layout.tsx
 * Braucht:   react 19.2, zustand 5 (damit geprüft). Fassung ohne Bibliotheken: die .ts-Datei daneben.
 * Starten:   In ein React-Projekt legen und <Demo /> rendern; das Backend muss /api/v1/auth/login,
 *            /auth/me und /auth/logout anbieten und das Cookie setzen.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright) gegen einen kleinen Testserver mit echtem httpOnly-Cookie: alter Eintrag wird
 *            verworfen, Login zeigt den Namen, nach Ablauf des Cookies setzt das Neuladen die Anzeige zurück.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Role = 'user' | 'admin' | 'owner'
export interface User {
  id: string
  role: Role
  nickname: string | null
}

interface AuthState {
  user: User | null
  setUser: (user: User) => void
  clearAuth: () => void
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      // Felder einzeln übernehmen: Was das Backend sonst noch mitschickt, landet nicht in localStorage.
      setUser: (user) => set({ user: { id: user.id, role: user.role, nickname: user.nickname } }),
      clearAuth: () => set({ user: null }),
    }),
    {
      name: 'app-auth',
      // Version 0 (ohne Angabe) enthielt noch das Token. `migrate` läuft nur, wenn die gespeicherte
      // Version von dieser abweicht, und sein Ergebnis ersetzt den alten Eintrag komplett.
      version: 1,
      migrate: () => ({ user: null }),
      // Nur Daten speichern, keine Funktionen und nichts, was später versehentlich dazukommt.
      partialize: (state) => ({ user: state.user }),
    },
  ),
)

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function fetchApi<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.body !== undefined && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  // API und Frontend müssen same-site sein, sonst geht ein SameSite=Lax-Cookie bei fetch nicht mit.
  const response = await fetch('/api/v1' + path, { ...options, headers, credentials: 'include' })
  // getState(): Der Wrapper ist kein Hook, er greift von außerhalb von React auf den Store zu.
  if (response.status === 401) useAuthStore.getState().clearAuth()
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string }
    throw new HttpError(response.status, body.message ?? 'Request failed')
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

/** Gehört ins oberste Layout der App. */
export function Layout({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((state) => state.user)

  // Abhängigkeit ist die id, nicht das user-Objekt: setUser legt jedes Mal ein neues Objekt an,
  // mit `[user]` würde die Probe sich selbst endlos neu auslösen.
  const userId = user?.id
  useEffect(() => {
    if (!userId) return // ohne gemerkten Nutzer keine Anfrage, also auch kein 401 im Netzwerk-Log
    fetchApi<{ user: User }>('/auth/me')
      .then((result) => useAuthStore.getState().setUser(result.user))
      // 401 hat fetchApi schon behandelt. Andere Fehler (offline, 500) melden niemanden ab.
      .catch(() => {})
  }, [userId])

  async function logout() {
    // Das Cookie kann nur der Server löschen; die Anzeige leeren wir in jedem Fall.
    await fetchApi('/auth/logout', { method: 'POST' }).catch(() => {})
    useAuthStore.getState().clearAuth()
  }

  return (
    <div>
      <header>
        {user ? (
          <>
            <span id="who">{user.nickname ?? 'Konto'}</span>
            {/* Nur Anzeige. Ob jemand wirklich Admin ist, entscheidet das Backend bei jeder Anfrage. */}
            {user.role !== 'user' && <a href="/admin">Verwaltung</a>}
            <button type="button" id="logout" onClick={() => void logout()}>
              Abmelden
            </button>
          </>
        ) : (
          <span id="who">Gast</span>
        )}
      </header>
      {children}
    </div>
  )
}

export function Demo() {
  async function login() {
    const result = await fetchApi<{ user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'mia@example.com', password: 'geheim' }),
    })
    useAuthStore.getState().setUser(result.user)
  }
  return (
    <Layout>
      <button type="button" id="login" onClick={() => void login()}>
        Anmelden
      </button>
    </Layout>
  )
}

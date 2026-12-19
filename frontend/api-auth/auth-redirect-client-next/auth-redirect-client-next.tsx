/*
 * Geschützte Seiten im Client (Next.js App Router): Umleiten auf Login mit sicherem Rücksprung
 *
 * Wozu:      Manche Seiten brauchen ein Konto. Das Layout prüft das im Browser, schickt
 *            Nicht-Angemeldete zum Login und merkt sich, wohin sie wollten. Nach dem Login
 *            geht es dorthin zurück, aber nur, wenn das Ziel ein Pfad der eigenen App ist.
 *            Wichtig: Das ist Komfort, kein Schutz. Die Daten schützt allein das Backend.
 * Ablauf:    1. NEEDS_LOGIN(pathname) sagt, ob der Pfad ein Konto braucht.
 *            2. Erst NACH der Hydration prüfen: Der Nutzer liegt in localStorage, beim ersten
 *               Rendern ist er noch nicht da.
 *            3. Fehlt er: router.replace('/login?next=<pfad>'). Bis dahin rendert das Layout null.
 *            4. Beim Laden /auth/me fragen, ob das Sitzungs-Cookie noch gilt; sonst Anzeige leeren.
 *            5. Abmelden setzt ein Ref (`leaving`), damit Schritt 3 nicht dazwischenfunkt.
 *            6. Login-Seite: `next` nur übernehmen, wenn safeNext() es als internen Pfad anerkennt.
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/layout.tsx, frontend/app/login/page.tsx
 * Braucht:   next 16 (next/navigation), react 19, zustand 5. Im Projekt sind es zwei Dateien
 *            (app/(app)/layout.tsx und app/login/page.tsx), hier wegen „eine Datei pro Sprache" zusammen.
 * Starten:   in ein Next.js-Projekt übernehmen (Layout und Login-Seite trennen).
 * Geprüft:   nein, nur Typprüfung: tsc --noEmit --strict --jsx react-jsx gegen next 16.4.6,
 *            react 19.3.1, zustand 5.1.0. Die Vanilla-Fassung (.ts) mit derselben Logik ist im
 *            Browser geprüft.
 */
'use client'

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// ── Store: nur Anzeige-Daten. Das Token liegt im httpOnly-Cookie, JS sieht es nie. ──
interface User { id: string; role: 'user' | 'admin'; nickname: string }
interface AuthState {
  user: User | null
  setUser: (user: User) => void
  clearAuth: () => void
}
const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      setUser: (user) => set({ user }),
      clearAuth: () => set({ user: null }),
    }),
    { name: 'app-auth' },
  ),
)

// false beim Server-Rendern und beim ersten Client-Rendern, danach true. Ohne das sähe der
// Server "kein Nutzer" und der Client "Nutzer da": Hydration-Fehler, und der Redirect unten
// würde Angemeldete beim Neuladen kurz zum Login schicken.
const noop = () => () => {}
function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false)
}

const API = '/api/v1'
const NEEDS_LOGIN = (path: string) => path.startsWith('/admin') || path === '/shop/orders'

// ── Layout (app/(app)/layout.tsx) ────────────────────────────────────────────
export default function AppLayout({ children }: { children: ReactNode }) {
  const ready = useHydrated()
  const router = useRouter()
  const pathname = usePathname()
  const user = useAuthStore((s) => s.user)
  const clearAuth = useAuthStore((s) => s.clearAuth)

  const gated = NEEDS_LOGIN(pathname)

  // Abmelden aus einem geschützten Bereich: clearAuth() macht `user` null, der Effect unten
  // liefe sofort und schickte zum Login, bevor router.replace('/shop') greift. Der Nutzer
  // landete nach dem Abmelden auf "Bitte anmelden". Das Ref unterdrückt genau diesen einen Fall.
  // Ref statt State: Es soll kein Rendern auslösen und muss sofort gelten.
  const leaving = useRef(false)
  useEffect(() => {
    if (!gated) leaving.current = false // auf einer öffentlichen Seite angekommen: wieder scharf
    else if (ready && !user && !leaving.current) {
      // replace statt push: Sonst führt "Zurück" vom Login wieder auf die geschützte Seite,
      // die sofort wieder umleitet (Schleife).
      router.replace(`/login?next=${encodeURIComponent(pathname)}`)
    }
  }, [ready, user, gated, pathname, router])

  // Gilt das Cookie noch? Der Store weiß nur, was beim letzten Mal galt (abgelaufen,
  // anderswo abgemeldet). Abhängig von der id, nicht vom ganzen Objekt, sonst Dauerschleife:
  // setUser erzeugt ein neues Objekt und würde den Effect erneut auslösen.
  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    fetch(`${API}/auth/me`, { credentials: 'include' })
      .then((res) => {
        if (res.status === 401) useAuthStore.getState().clearAuth()
        else if (res.ok) return res.json().then((data: { user: User }) => useAuthStore.getState().setUser(data.user))
        // andere Fehler (Server kurz weg): Anzeige stehen lassen, nicht ausloggen
      })
      .catch(() => {})
  }, [userId])

  async function logout() {
    leaving.current = true
    await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'include' }).catch(() => {})
    clearAuth()
    router.replace('/shop')
  }

  // Nichts Geschütztes zeichnen, solange unklar ist, ob jemand angemeldet ist.
  // Sonst blitzt die Seite kurz auf, bevor die Umleitung greift.
  const loggedIn = ready && !!user
  if (gated && !loggedIn) return null

  return (
    <>
      <header>
        {loggedIn ? <button type="button" onClick={logout}>Abmelden</button> : <a href="/login">Anmelden</a>}
      </header>
      <main>{children}</main>
    </>
  )
}

// ── Login-Seite (app/login/page.tsx) ─────────────────────────────────────────

/**
 * Open-Redirect-Schutz. `next` kommt aus der Adresszeile, also von jedem, der einen Link
 * verschicken kann: /login?next=https://evil.example sähe aus wie ein Link auf die eigene
 * Seite und endete nach dem Login auf einer fremden.
 * Erlaubt ist nur ein Pfad der eigenen App. Statt Zeichen-Regeln löst der URL-Parser das Ziel
 * auf wie beim Navigieren: "//host", "/\host", "/<Tab>/host" (Tab und Zeilenumbruch fliegen
 * raus), "https://…" und "javascript:…" landen auf einer anderen Herkunft. "/.//host" ergibt
 * Pfad "//host", der beim Navigieren wieder ein Host wäre, deshalb auch verboten.
 */
const BASE = 'http://intern.invalid' // nur zum Auflösen, wird nie aufgerufen
export function safeNext(next: string | null, fallback: string): string {
  if (!next) return fallback
  try {
    const url = new URL(next, BASE)
    if (url.origin !== BASE || url.pathname.startsWith('//')) return fallback
    return url.pathname + url.search + url.hash
  } catch {
    return fallback
  }
}

export function LoginPage() {
  const router = useRouter()

  async function login(formData: FormData) {
    const res = await fetch(`${API}/auth/login`, {
      method: 'POST',
      credentials: 'include', // die Antwort setzt das Sitzungs-Cookie
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(formData)),
    })
    if (!res.ok) return
    const data = (await res.json()) as { user: User }
    useAuthStore.getState().setUser(data.user)
    // window.location statt useSearchParams: Der Hook verlangt in Next eine Suspense-Grenze,
    // und hier wird der Wert nur einmal im Klick-Handler gebraucht.
    const next = new URLSearchParams(window.location.search).get('next')
    const home = data.user.role === 'admin' ? '/admin' : '/shop'
    router.replace(safeNext(next, home))
  }

  return (
    <form action={login}>
      <input name="email" type="email" autoComplete="username" required />
      <input name="password" type="password" autoComplete="current-password" required />
      <button type="submit">Anmelden</button>
    </form>
  )
}

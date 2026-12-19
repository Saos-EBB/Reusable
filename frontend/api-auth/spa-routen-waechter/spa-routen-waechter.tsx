/*
 * Verschachtelte React-Router-Routen mit Auth-Wächter und Modul-Wächter als Layout-Routen
 *
 * Wozu:      In einer Single-Page-App sollen geschützte Seiten nur angemeldet erreichbar sein und Seiten
 *            abgeschalteter Module (je Mandant) eine 404-Seite zeigen. Statt das in jeder Seite zu prüfen,
 *            hängen die Prüfungen als pfadlose Layout-Routen im Routenbaum: Alles darunter ist geschützt.
 * Ablauf:    1. Routentabelle als Baum: RequireAuth > AppLayout > ModuleRoute > Seiten.
 *            2. RequireAuth: Status `unknown` fragt die API (wer bin ich?) und zeigt solange einen Platzhalter;
 *               `out` leitet auf /login?next=<Ziel>; `in` rendert <Outlet />.
 *            3. ModuleRoute: Gehört der Pfad zu einem abgeschalteten Modul, kommt die 404-Seite.
 *            4. Ein 401 irgendwo in der API ruft einen Handler, den der Einstieg setzt: Status auf `out`,
 *               Navigation zum Login.
 * Herkunft:  eigenes Projekt (privat): frontend/src/routes.tsx, src/components/RequireAuth.tsx,
 *            src/components/ModuleRoute.tsx, src/tenant.ts, src/main.tsx
 * Braucht:   react 19.2, react-router 7, zustand 5 (damit geprüft).
 * Starten:   In ein React-Projekt legen und <Demo /> rendern. Der Server muss für jeden Pfad die
 *            index.html liefern (SPA-Fallback), sonst gibt ein Neuladen auf /boards einen 404.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright): /boards?x=1 leitet auf /login?next=…, nach Login zurück, /shop zeigt 404,
 *            ein 401 führt wieder zum Login. Die reine Entscheidungslogik samt Test: .ts-Datei daneben.
 */
import { useEffect } from 'react'
import { createBrowserRouter, Link, Navigate, Outlet, RouterProvider, useLocation, useNavigate, useSearchParams, type RouteObject } from 'react-router'
import { create } from 'zustand'

// ---- Sitzung -----------------------------------------------------------------------------------

interface Me {
  name: string
}

// Drei Zustände statt `loggedIn: boolean`. Beim Laden der Seite weiß die App noch nicht, ob das
// Cookie gilt. Mit einem Boolean wäre das „nicht angemeldet“, und der Login würde kurz aufblitzen,
// bevor die Antwort kommt.
type Status = 'unknown' | 'in' | 'out'

interface Session {
  status: Status
  me: Me | null
  modules: string[] | null // eingeschaltete Module des Mandanten; null = noch nicht geladen
  loadMe: () => Promise<void>
  signedIn: (me: Me) => void
  signedOut: () => void
}

// Platzhalter für die API. In der App ist das der fetch-Wrapper, der bei 401 `handlers.unauthorized` ruft.
const fakeBackend = { loggedIn: false }
const handlers = { unauthorized: () => {} }
async function apiGetMe(): Promise<Me> {
  await new Promise((resolve) => setTimeout(resolve, 50))
  if (!fakeBackend.loggedIn) throw new Error('401')
  return { name: 'Mia' }
}

const useSession = create<Session>((set) => ({
  status: 'unknown',
  me: null,
  modules: ['feed', 'boards'], // 'shop' ist für diesen Mandanten aus
  loadMe: async () => {
    try {
      set({ status: 'in', me: await apiGetMe() })
    } catch {
      set({ status: 'out', me: null })
    }
  },
  signedIn: (me) => set({ status: 'in', me }),
  signedOut: () => set({ status: 'out', me: null }),
}))

// ---- Wächter -----------------------------------------------------------------------------------

/** Alles unterhalb dieser Route braucht eine Anmeldung. Durchgesetzt wird das im Backend, das hier ist Komfort. */
function RequireAuth() {
  const { status, me, loadMe } = useSession()
  const location = useLocation()

  useEffect(() => {
    if (status === 'unknown') void loadMe()
  }, [status, loadMe])

  if (status === 'unknown') return <p id="loading">Lädt …</p>
  if (status === 'out' || !me) {
    // Ziel samt Query merken. encodeURIComponent, weil das Ziel selbst ? und & enthalten kann.
    const next = encodeURIComponent(location.pathname + location.search)
    // replace: Der geschützte Pfad soll nicht im Verlauf stehen, sonst führt „Zurück“ wieder hierher.
    return <Navigate to={`/login?next=${next}`} replace />
  }
  // Ein Wächter ist eine Layout-Route ohne eigenes Layout: <Outlet /> rendert die Kind-Route.
  return <Outlet />
}

// Welches Modul gehört zu welchem Pfad. Kernseiten (Einstellungen, Profil) stehen nicht drin.
const ROUTE_MODULES: [RegExp, string][] = [
  [/^\/boards(\/|$)/, 'boards'],
  [/^\/shop(\/|$)/, 'shop'],
]

function moduleForPath(pathname: string): string | null {
  if (pathname === '/') return 'feed'
  return ROUTE_MODULES.find(([pattern]) => pattern.test(pathname))?.[1] ?? null
}

// Solange die Modul-Liste nicht geladen ist, gilt alles als an. Sonst blitzt bei jedem Laden die
// 404-Seite auf. Die API antwortet für ein abgeschaltetes Modul ohnehin mit 404.
const moduleOn = (modules: string[] | null, name: string): boolean => !modules || modules.includes(name)

// Rücksprungziel nach dem Login: nur ein Pfad der eigenen App. Der URL-Parser löst auf wie beim
// Navigieren, damit "//host", "/\host", "/<Tab>/host" und "https://…" auffallen; "/.//host" ergibt
// den Pfad "//host". Gleiche Funktion samt Tests: safeNext in spa-routen-waechter.ts.
const BASE = 'http://intern.invalid' // nur zum Auflösen, wird nie aufgerufen
function safeNext(next: string | null, fallback = '/'): string {
  if (!next) return fallback
  try {
    const url = new URL(next, BASE)
    if (url.origin !== BASE || url.pathname.startsWith('//')) return fallback
    return url.pathname + url.search + url.hash
  } catch {
    return fallback
  }
}

function ModuleRoute() {
  const modules = useSession((state) => state.modules)
  const { pathname } = useLocation()
  const module = moduleForPath(pathname)
  if (!module || moduleOn(modules, module)) return <Outlet />
  // Kein Navigate auf eine 404-Adresse: Die URL bleibt stehen, nur der Inhalt ist die 404-Seite.
  return <NotFound />
}

// ---- Layouts und Seiten (nur Platzhalter) ------------------------------------------------------

function AppLayout() {
  const me = useSession((state) => state.me)
  return (
    <div>
      <nav>
        <Link to="/">Start</Link> <Link to="/boards">Foren</Link> <Link to="/shop">Shop</Link> <Link to="/settings">Einstellungen</Link>{' '}
        <span id="me">{me?.name}</span>{' '}
        <button
          type="button"
          id="expire"
          onClick={() => {
            // Spielt nach, was der fetch-Wrapper bei einem 401 tut.
            fakeBackend.loggedIn = false
            handlers.unauthorized()
          }}
        >
          Sitzung abgelaufen (401)
        </button>
      </nav>
      <Outlet />
    </div>
  )
}

const Page = ({ title }: { title: string }) => <h1 id="page">{title}</h1>
const NotFound = () => <h1 id="page">404</h1>

function Login() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  function submit() {
    fakeBackend.loggedIn = true
    useSession.getState().signedIn({ name: 'Mia' })
    // Nur interne Ziele annehmen: "/x" ja, "//fremde.seite" und "https://…" nein.
    void navigate(safeNext(params.get('next')), { replace: true })
  }
  return (
    <div>
      <h1 id="page">Login</h1>
      <button type="button" id="submit" onClick={submit}>
        Anmelden
      </button>
    </div>
  )
}

// ---- Routentabelle -----------------------------------------------------------------------------

// Routen ohne `path` sind reine Hüllen. Die Verschachtelung liest sich wie eine Regel:
// „angemeldet, im App-Rahmen, Modul eingeschaltet“. Eine neue Seite erbt alles durch ihren Platz im Baum.
export const routes: RouteObject[] = [
  { path: '/login', element: <Login /> },
  {
    element: <RequireAuth />,
    children: [
      {
        element: <AppLayout />,
        children: [
          {
            element: <ModuleRoute />,
            children: [
              { path: '/', element: <Page title="Start" /> },
              { path: '/boards', element: <Page title="Foren" /> },
              { path: '/boards/:slug', element: <Page title="Forum" /> },
              { path: '/shop', element: <Page title="Shop" /> },
            ],
          },
          { path: '/settings', element: <Page title="Einstellungen" /> },
          // Der Stern liegt innerhalb von RequireAuth: Unbekannte Adressen verraten Gästen nichts.
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]

// ---- Einstieg (main.tsx) -----------------------------------------------------------------------

const router = createBrowserRouter(routes)

// Der API-Wrapper kennt den Router nicht. Der Einstieg verbindet beide, der Wrapper bleibt dadurch
// ohne Router testbar.
handlers.unauthorized = () => {
  useSession.getState().signedOut()
  const here = router.state.location
  if (here.pathname !== '/login') void router.navigate(`/login?next=${encodeURIComponent(here.pathname + here.search)}`)
}

export function Demo() {
  return <RouterProvider router={router} />
}

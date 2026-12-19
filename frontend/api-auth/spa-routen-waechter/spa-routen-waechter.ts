/*
 * Routen-Wächter einer Single-Page-App: die Entscheidungslogik ohne Framework, mit Test der Routentabelle
 *
 * Wozu:      Die Wächter aus spa-routen-waechter.tsx entscheiden nur anhand von Sitzungsstatus, Pfad und
 *            eingeschalteten Modulen. Als reine Funktionen lassen sich diese Entscheidungen ohne Browser
 *            und ohne React testen, und derselbe Code passt zu jedem Router.
 * Ablauf:    1. `guardAuth`: unknown -> warten, out -> Umleitung auf /login?next=…, in -> durchlassen.
 *            2. `guardModule`: Pfad -> Modul; ist es aus, 404 zeigen.
 *            3. `safeNext`: Rücksprungziel nach dem Login nur annehmen, wenn es intern ist.
 *            4. `flattenRoutes` + Soll-Liste: Ein Test stellt fest, welche Pfade unter welchen Wächtern
 *               hängen. So fällt auf, wenn eine neue Seite versehentlich außerhalb von RequireAuth landet.
 * Herkunft:  eigenes Projekt (privat): frontend/src/tenant.ts (moduleForPath, moduleOn), src/components/RequireAuth.tsx,
 *            src/components/ModuleRoute.tsx, src/routes.test.tsx
 * Braucht:   nichts.
 * Starten:   node spa-routen-waechter.ts
 * Geprüft:   ja, am 2026-11-15 mit node spa-routen-waechter.ts (Node 22) und tsc --strict
 */

// Drei Zustände statt Boolean: `unknown` heißt „noch nicht gefragt“. Würde man das als „abgemeldet“
// behandeln, blitzt bei jedem Neuladen kurz der Login auf.
export type SessionStatus = 'unknown' | 'in' | 'out'

export type Decision = { kind: 'wait' } | { kind: 'redirect'; to: string } | { kind: 'allow' } | { kind: 'not-found' }

export function guardAuth(status: SessionStatus, location: { pathname: string; search: string }): Decision {
  if (status === 'unknown') return { kind: 'wait' }
  if (status === 'out') {
    // Das Ziel kann selbst ? und & enthalten, deshalb als Ganzes kodieren.
    return { kind: 'redirect', to: `/login?next=${encodeURIComponent(location.pathname + location.search)}` }
  }
  return { kind: 'allow' }
}

// Muster mit (\/|$) am Ende: /shop und /shop/1 treffen, /shopping nicht.
const ROUTE_MODULES: [RegExp, string][] = [
  [/^\/boards(\/|$)|^\/threads\//, 'boards'],
  [/^\/chat(\/|$)/, 'chat'],
  [/^\/shop(\/|$)/, 'shop'],
]

/** Modul, zu dem ein Pfad gehört. Kernseiten (Profil, Einstellungen, Login) haben keines. */
export function moduleForPath(pathname: string): string | null {
  if (pathname === '/') return 'feed'
  return ROUTE_MODULES.find(([pattern]) => pattern.test(pathname))?.[1] ?? null
}

/** Ohne geladene Liste gilt alles als an: lieber kurz zu viel zeigen als bei jedem Laden eine 404 aufblitzen lassen. */
export function moduleOn(modules: string[] | null | undefined, name: string): boolean {
  return !modules || modules.includes(name)
}

export function guardModule(modules: string[] | null | undefined, pathname: string): Decision {
  const module = moduleForPath(pathname)
  return !module || moduleOn(modules, module) ? { kind: 'allow' } : { kind: 'not-found' }
}

/**
 * Rücksprungziel aus ?next=… prüfen. Ungeprüft ließe sich der Login als Sprungbrett auf fremde Seiten nutzen.
 * Der URL-Parser löst das Ziel auf wie der Browser beim Navigieren: "//host", "/\host", "/<Tab>/host"
 * (Tab und Zeilenumbruch fliegen raus) und "https://…" ergeben eine fremde Herkunft. "/.//host" ergibt
 * den Pfad "//host", der beim Navigieren wieder ein Host wäre.
 */
const BASE = 'http://intern.invalid' // nur zum Auflösen, wird nie aufgerufen
export function safeNext(next: string | null, fallback = '/'): string {
  if (!next) return fallback
  try {
    const url = new URL(next, BASE)
    if (url.origin !== BASE || url.pathname.startsWith('//')) return fallback
    return url.pathname + url.search + url.hash
  } catch {
    return fallback
  }
}

// ---- Routentabelle als Daten -------------------------------------------------------------------

// Gleiche Form wie bei React Router: Knoten ohne `path` sind Hüllen (Wächter, Layouts).
interface RouteNode {
  path?: string
  guard?: 'auth' | 'module'
  children?: RouteNode[]
}

export const routes: RouteNode[] = [
  { path: '/login' },
  { path: '/register' },
  {
    guard: 'auth',
    children: [
      {
        guard: 'module',
        children: [{ path: '/' }, { path: '/boards' }, { path: '/boards/:slug' }, { path: '/chat' }, { path: '/shop' }],
      },
      { path: '/settings' },
      { path: '*' },
    ],
  },
]

/** Jeder Pfad mit den Wächtern, unter denen er hängt. */
export function flattenRoutes(nodes: RouteNode[], guards: string[] = []): Map<string, string[]> {
  const result = new Map<string, string[]>()
  for (const node of nodes) {
    const own = node.guard ? [...guards, node.guard] : guards
    if (node.path) result.set(node.path, own)
    for (const [path, inherited] of flattenRoutes(node.children ?? [], own)) result.set(path, inherited)
  }
  return result
}

// ---------------------------------------------------------------------------------------------
// Demo und Prüfungen
// ---------------------------------------------------------------------------------------------
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Prüfung fehlgeschlagen: ' + message)
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const at = { pathname: '/boards/news', search: '?page=2&sort=new' }
check(guardAuth('unknown', at).kind === 'wait', 'unknown wartet')
check(same(guardAuth('out', at), { kind: 'redirect', to: '/login?next=%2Fboards%2Fnews%3Fpage%3D2%26sort%3Dnew' }), 'out leitet um')
check(guardAuth('in', at).kind === 'allow', 'in lässt durch')

check(moduleForPath('/') === 'feed' && moduleForPath('/threads/7') === 'boards', 'Pfad zu Modul')
check(moduleForPath('/shopping') === null && moduleForPath('/settings') === null, 'kein Modul')
check(guardModule(['feed', 'boards'], '/shop/1').kind === 'not-found', 'abgeschaltetes Modul')
check(guardModule(null, '/shop/1').kind === 'allow', 'ohne Liste alles an')
check(guardModule(['feed'], '/settings').kind === 'allow', 'Kernseite immer an')

check(safeNext('/boards?x=1') === '/boards?x=1', 'internes Ziel')
check(safeNext('//evil.example.com') === '/' && safeNext('/\\evil.example.com') === '/', 'protokoll-relativ')
check(safeNext('https://evil.example.com') === '/' && safeNext(null) === '/', 'absolut oder leer')
// URLSearchParams dekodiert "%09" zu einem Tab, den der Parser entfernt: "/\t/x" wird zu "//x".
check(safeNext('/\t/x') === '/' && safeNext('/\n/x') === '/', 'Tab/Zeilenumbruch vor zweitem Slash')
check(safeNext('/%09/x') === '/%09/x' && safeNext('/%0a/x') === '/%0a/x', 'kodiert bleibt es ein Pfad')
check(safeNext('/\\x') === '/' && safeNext('//x') === '/' && safeNext('https://x') === '/', 'fremder Host')
check(safeNext('/.//x') === '/' && safeNext('javascript:alert(1)') === '/', 'Punkt-Segment und Schema')

// Soll-Liste: bewusst von Hand gepflegt. Wer eine Route hinzufügt, muss hier eintragen, wie sie
// geschützt ist. Der Vergleich schlägt fehl, wenn Tabelle und Liste auseinanderlaufen.
const EXPECTED: Record<string, string[]> = {
  '/login': [],
  '/register': [],
  '/': ['auth', 'module'],
  '/boards': ['auth', 'module'],
  '/boards/:slug': ['auth', 'module'],
  '/chat': ['auth', 'module'],
  '/shop': ['auth', 'module'],
  '/settings': ['auth'],
  '*': ['auth'],
}
const actual = Object.fromEntries(flattenRoutes(routes))
check(same(Object.keys(actual).sort(), Object.keys(EXPECTED).sort()), 'gleiche Pfade in Tabelle und Soll-Liste')
for (const [path, guards] of Object.entries(EXPECTED)) check(same(actual[path], guards), `Wächter für ${path}`)
// Jeder Pfad unter dem Modul-Wächter (außer Parametern) sollte auch einem Modul zugeordnet sein.
for (const [path, guards] of Object.entries(actual)) {
  if (guards.includes('module')) check(moduleForPath(path.replace(/:\w+/g, 'x')) !== null, `Modul für ${path}`)
}
console.log('ok: Auth-Wächter, Modul-Wächter, next-Prüfung, Routentabelle gegen Soll-Liste')

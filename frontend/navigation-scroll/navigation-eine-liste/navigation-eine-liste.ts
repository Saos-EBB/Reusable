/*
 * Eine Navigationsliste für Sidebar, Topbar und Bottom-Tabs
 *
 * Wozu:      Eine App zeigt ihre Ziele an drei Stellen: Sidebar (Desktop), Topbar (Tablet), Tabs unten
 *            (Handy). Pflegt jede Stelle ihre eigene Liste, zeigt früher oder später eine davon ein Ziel,
 *            das es nicht mehr gibt, oder einen anderen Namen. Hier gibt es EINE Liste und eine Funktion,
 *            die je Platzierung die passende Teilmenge liefert.
 * Ablauf:    1. `ALL` nennt jedes Ziel einmal: Schlüssel, Pfad, Icon, zugehöriges Modul.
 *            2. `navItems(placement, ctx)` filtert: abgeschaltete Module fallen raus, die Rolle entscheidet
 *               zwischen zwei Zielen auf demselben Platz.
 *            3. `main` bekommt alles. `bottom` lässt aus, was am Handy woanders erreichbar ist, kürzt auf
 *               höchstens fünf Tabs und hängt das Profil immer ans Ende.
 *            4. `isActive(href, pathname)` entscheidet, welcher Eintrag hervorgehoben wird.
 *            5. Die Beschriftung kommt getrennt über `navLabel()`: Übersetzung, aber überschreibbar.
 * Herkunft:  eigenes Projekt (privat): frontend/src/nav.ts, frontend/src/nav.test.ts;
 *            YourBrand: frontend/components/nav/navItems.ts, frontend/components/nav/useNavLabel.ts
 * Braucht:   nichts (Node 22). Im Original sind die Icons Komponenten aus lucide-react; hier stehen dafür
 *            nur Namen, damit die Datei ohne React läuft.
 * Starten:   node navigation-eine-liste.ts
 * Geprüft:   ja, am 2026-11-15 mit `node navigation-eine-liste.ts` (Node 22.23) und tsc --noEmit --strict
 */

export type NavKey = 'feed' | 'discover' | 'matches' | 'chat' | 'requests' | 'admin' | 'shop' | 'notifications' | 'profile'

export interface NavItem {
  key: NavKey
  href: string
  /** Im Projekt: `Icon: LucideIcon`, gerendert als <item.Icon />. */
  icon: string
  /** Modul, zu dem das Ziel gehört; null = Kern, immer da. */
  module: string | null
}

export interface NavContext {
  /** Eingeschaltete Module des Mandanten. null = noch nicht geladen. */
  modules: string[] | null
  isAdmin: boolean
}

// Die Reihenfolge hier ist die Reihenfolge in jeder Navigation.
const ALL: NavItem[] = [
  { key: 'feed', href: '/', icon: 'home', module: null },
  { key: 'discover', href: '/discover', icon: 'compass', module: 'discover' },
  { key: 'matches', href: '/matches', icon: 'heart', module: 'discover' },
  { key: 'chat', href: '/chat', icon: 'message-circle', module: 'chat' },
  { key: 'requests', href: '/requests', icon: 'users', module: 'chat' },
  { key: 'admin', href: '/admin', icon: 'shield', module: null },
  { key: 'shop', href: '/shop', icon: 'shopping-bag', module: 'shop' },
  { key: 'notifications', href: '/notifications', icon: 'bell', module: null },
]

const PROFILE: NavItem = { key: 'profile', href: '/profile/me', icon: 'user', module: null }
const BOTTOM_MAX = 5 // mehr Tabs werden am Handy zu schmal zum Treffen

// Am Handy nicht als Tab: Die Glocke sitzt dort in der Topbar, Matches erreicht man über Entdecken.
const NOT_IN_BOTTOM: ReadonlySet<NavKey> = new Set<NavKey>(['notifications', 'matches'])

/**
 * Reine Funktion, kein Hook: keine Abhängigkeit von React, Store oder Router. Alles, was sie wissen
 * muss, kommt als Argument herein. Dadurch ist sie mit drei Zeilen testbar; ein Hook, der sich Rolle
 * und Module selbst aus Stores holt, bräuchte dafür eine gerenderte Komponente.
 */
export function navItems(placement: 'main' | 'bottom', ctx: NavContext): NavItem[] {
  const enabled = ALL.filter((item) => {
    // Rollen-Weiche: Admins sehen „Admin“ an der Stelle, an der alle anderen „Anfragen“ sehen.
    if (item.key === 'admin') return ctx.isAdmin
    if (item.key === 'requests' && ctx.isAdmin) return false
    // `modules === null` heißt „weiß ich noch nicht“ und zeigt alles. Andersherum würde die Navigation
    // beim Laden leer erscheinen und dann aufspringen. (Ein leeres Array heißt dagegen: alles aus.)
    return item.module === null || ctx.modules === null || ctx.modules.includes(item.module)
  })
  if (placement === 'main') return enabled

  const tabs = enabled.filter((item) => !NOT_IN_BOTTOM.has(item.key))
  // Erst kürzen, DANN das Profil anhängen: So fällt bei zu vielen Zielen eines aus der Mitte weg
  // und nie das Profil, über das man alles Übrige erreicht.
  return [...tabs.slice(0, BOTTOM_MAX - 1), PROFILE]
}

/** Ist dieser Eintrag für den aktuellen Pfad der aktive? */
export function isActive(href: string, pathname: string): boolean {
  // Sonderfall Startseite: Jeder Pfad beginnt mit '/', Home wäre sonst immer aktiv.
  if (href === '/') return pathname === '/'
  // `href + '/'` statt nur `startsWith(href)`: sonst wäre '/chat' auch bei '/chatbot' aktiv.
  return pathname === href || pathname.startsWith(href + '/')
}

/**
 * Beschriftung getrennt vom Ziel: Die Liste oben kennt keine Texte. Der Name kommt aus der Übersetzung,
 * ein Mandant kann ihn überschreiben („Shop“ heißt bei ihm „Basar“). Sidebar und Tabs rufen dieselbe
 * Funktion auf und zeigen deshalb immer denselben Namen.
 */
export function navLabel(key: NavKey, translated: Record<NavKey, string>, overrides: Partial<Record<NavKey, string>> = {}): string {
  return overrides[key] ?? translated[key]
}

// ---------------------------------------------------------------------------------------------------
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const keys = (items: NavItem[]) => items.map((item) => item.key)

  // Module noch nicht geladen: alles zeigen
  assert.deepEqual(keys(navItems('main', { modules: null, isAdmin: false })), [
    'feed', 'discover', 'matches', 'chat', 'requests', 'shop', 'notifications',
  ])

  // Handy: höchstens 5, Profil am Ende, keine Glocke, keine Matches
  const tabs = keys(navItems('bottom', { modules: null, isAdmin: false }))
  assert.deepEqual(tabs, ['feed', 'discover', 'chat', 'requests', 'profile'])
  assert.ok(tabs.length <= BOTTOM_MAX)

  // Abgeschaltetes Modul fällt in BEIDEN Platzierungen raus; dafür rückt der Shop in die Tabs nach
  const noDiscover = { modules: ['chat', 'shop'], isAdmin: false }
  assert.deepEqual(keys(navItems('main', noDiscover)), ['feed', 'chat', 'requests', 'shop', 'notifications'])
  assert.deepEqual(keys(navItems('bottom', noDiscover)), ['feed', 'chat', 'requests', 'shop', 'profile'])

  // Alles aus: Kern bleibt
  assert.deepEqual(keys(navItems('bottom', { modules: [], isAdmin: false })), ['feed', 'profile'])

  // Rollen-Weiche
  const admin = keys(navItems('main', { modules: null, isAdmin: true }))
  assert.ok(admin.includes('admin') && !admin.includes('requests'))

  // Aktiver Eintrag
  assert.equal(isActive('/', '/'), true)
  assert.equal(isActive('/', '/chat'), false, 'Home nur auf genau /')
  assert.equal(isActive('/chat', '/chat/42'), true, 'Unterseiten zählen mit')
  assert.equal(isActive('/chat', '/chatbot'), false)

  // Beschriftung
  const de: Record<NavKey, string> = {
    feed: 'Start', discover: 'Entdecken', matches: 'Matches', chat: 'Chat', requests: 'Anfragen',
    admin: 'Admin', shop: 'Shop', notifications: 'Mitteilungen', profile: 'Profil',
  }
  assert.equal(navLabel('shop', de), 'Shop')
  assert.equal(navLabel('shop', de, { shop: 'Basar' }), 'Basar')

  console.log('ok: eine Liste, zwei Platzierungen ·', tabs.join(' | '))
}

/*
  White-Label-Theme aus einer Server-Config: Typen, Prüfung und CSS-Erzeugung (Teil 1 von 3)

  Wozu:      Eine Codebasis, viele Mandanten: Farben, Schrift, Rundung und Navigationsart kommen aus einer
             Config vom Backend. Diese Datei macht daraus (a) eine vollständige, verengte Config und
             (b) den Text für einen <style>-Block mit Token-Overrides. Sie hat keine Abhängigkeiten und läuft
             auf Server und Client; das Layout (.tsx) und das Stylesheet (.css) bauen darauf auf.
  Ablauf:    1. normalizeTenant(): Antwort des Backends mit Defaults auffüllen, Layout-Werte gegen feste
                Listen prüfen (sie landen als data-Attribute auf <html>).
             2. themeTokensCss(): aus tokens/dark/light bis zu drei CSS-Regeln bauen.
             3. Jeder Schlüssel und jeder Wert läuft vorher durch eine Regex. Was nicht passt, fällt weg.
             4. Die Selektoren sind so gebaut, dass sie .light/.dark aus dem Stylesheet schlagen, aber
                Sonder-Themes und die Nutzerwahl „Standardfarben“ in Ruhe lassen.
  Herkunft:  YourBrand: frontend/lib/tenant/types.ts, frontend/lib/tenant/server.ts
  Braucht:   nichts (Node 22 für die Demo)
  Starten:   node mandanten-theme-server-css.ts
  Geprüft:   ja, am 2026-11-16 mit node mandanten-theme-server-css.ts (Assertions am Dateiende) und
             tsc --noEmit --strict --target es2022 --module nodenext
*/

export type ThemeMode = 'dark' | 'light'

// Feste Listen: nur diese Werte kennt das Stylesheet (html[data-font="serif"] …). `as const` macht daraus
// zugleich den Typ, damit Liste und Typ nicht auseinanderlaufen.
export const FONTS = ['sans', 'serif', 'mono'] as const
export const RADII = ['xs', 'lg'] as const
export const NAVS = ['sidebar', 'topbar'] as const

export interface TenantLayout {
  font: (typeof FONTS)[number]
  radius?: (typeof RADII)[number] // fehlt = Standardrundung des Stylesheets
  nav: (typeof NAVS)[number]
}

export interface TenantConfig {
  slug: string
  brand: { name: string }
  theme: {
    default: ThemeMode
    tokens: Record<string, string> // gelten in beiden Modi
    dark: Record<string, string>   // überschreiben tokens nur im dunklen Modus
    light: Record<string, string>
    layout: TenantLayout
  }
}

// Gilt, wenn das Backend beim Rendern nicht antwortet. Die Seite soll dann im Standard-Look kommen statt
// mit einem 500er: das Theme ist Dekoration, kein Grund für einen Ausfall.
export const FALLBACK_TENANT: TenantConfig = {
  slug: 'default',
  brand: { name: 'Example App' },
  theme: { default: 'dark', tokens: {}, dark: {}, light: {}, layout: { font: 'sans', nav: 'sidebar' } },
}

function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
  return list.find((entry) => entry === value)
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {}
  return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'))
}

// Die Antwort kommt übers Netz und ist für TypeScript `unknown`. Ein älteres Backend liefert vielleicht noch
// kein dark/light/layout; darum wird jedes Feld einzeln geholt und sonst der Default genommen.
export function normalizeTenant(raw: unknown): TenantConfig {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, any>
  const theme = r.theme ?? {}
  const layout = theme.layout ?? {}
  const fallback = FALLBACK_TENANT
  return {
    slug: typeof r.slug === 'string' ? r.slug : fallback.slug,
    brand: { name: typeof r.brand?.name === 'string' ? r.brand.name : fallback.brand.name },
    theme: {
      // Verengung auf zwei Werte: der Default wird später in ein Inline-Script eingesetzt
      default: theme.default === 'light' ? 'light' : 'dark',
      tokens: stringRecord(theme.tokens),
      dark: stringRecord(theme.dark),
      light: stringRecord(theme.light),
      layout: {
        font: oneOf(FONTS, layout.font) ?? fallback.theme.layout.font,
        radius: oneOf(RADII, layout.radius),
        nav: oneOf(NAVS, layout.nav) ?? fallback.theme.layout.nav,
      },
    },
  }
}

// Die Werte gehen als roher Text in ein <style>-Element. React escapt dort nichts, und ein Wert wie
// "red}</style><script>…" würde das Element verlassen. Darum eine enge Whitelist statt Escaping:
// Schlüssel nur --color-…, Wert nur Hex. Das Backend prüft dasselbe; hier noch einmal, weil DIESE Stelle
// die gefährliche ist und sich nicht darauf verlassen soll, wer die Config geschrieben hat.
const TOKEN_KEY = /^--color-[a-z0-9-]+$/
const TOKEN_VALUE = /^#[0-9a-f]{3,8}$/i

function declarations(tokens: Record<string, string>): string {
  return Object.entries(tokens)
    .filter(([key, value]) => TOKEN_KEY.test(key) && TOKEN_VALUE.test(value))
    .map(([key, value]) => `${key}:${value}`)
    .join(';')
}

// Mandantenfarben sollen NICHT greifen, wenn <html> ein Sonder-Theme trägt (eigene Palette mit Absicht) oder
// der Nutzer in den Einstellungen die Standardfarben gewählt hat.
// Nebenwirkung, die man braucht: jedes :not(.x) zählt wie eine Klasse. :root + 2x :not = Spezifität 0,3,0,
// mit .dark/.light 0,4,0. Das schlägt die einfachen Regeln .light {…} (0,1,0) des Stylesheets, obwohl der
// <style>-Block im <head> VOR dem Stylesheet stehen kann. Und Modus-Tokens (0,4,0) schlagen die gemeinsamen.
const NOT_OVERRIDDEN = ':not(.theme-special):not(.palette-classic)'

export function themeTokensCss(theme: Pick<TenantConfig['theme'], 'tokens' | 'dark' | 'light'>): string {
  const rules: string[] = []
  const shared = declarations(theme.tokens)
  const dark = declarations(theme.dark)
  const light = declarations(theme.light)
  if (shared) rules.push(`:root${NOT_OVERRIDDEN}{${shared}}`)
  if (dark) rules.push(`:root.dark${NOT_OVERRIDDEN}{${dark}}`)
  if (light) rules.push(`:root.light${NOT_OVERRIDDEN}{${light}}`)
  // Leerer String = der Aufrufer lässt das <style>-Element ganz weg
  return rules.join('')
}

// ---------- Demo (läuft nur bei direktem Aufruf, nicht beim Import aus dem Layout) ----------
// globalThis statt `process`: so braucht die Datei keine Node-Typen und bricht im Browser-Bundle nicht.
const nodeProcess = (globalThis as { process?: { argv: string[] } }).process
if (nodeProcess?.argv[1]?.endsWith('mandanten-theme-server-css.ts')) {
  const check = (ok: boolean, what: string) => {
    if (!ok) throw new Error('fehlgeschlagen: ' + what)
    console.log('ok  ' + what)
  }

  const tenant = normalizeTenant({
    slug: 'acme',
    brand: { name: 'Acme' },
    theme: {
      default: 'light',
      tokens: { '--color-primary': '#ff6600', 'color': '#000000' },
      dark: { '--color-background': '#101418' },
      light: { '--color-background': 'red}</style><script>alert(1)</script>' },
      layout: { font: 'serif', radius: 'riesig', nav: 'topbar' },
    },
  })
  const css = themeTokensCss(tenant.theme)
  console.log(css)

  check(css.includes(':root:not(.theme-special):not(.palette-classic){--color-primary:#ff6600}'), 'gemeinsame Tokens')
  check(css.includes(':root.dark:not(.theme-special):not(.palette-classic){--color-background:#101418}'), 'Tokens für dunkel')
  check(!css.includes('script') && !css.includes('.light'), 'Wert mit </style> verworfen, leere Regel entfällt')
  check(!css.includes('color:#000000'), 'Schlüssel ohne --color- verworfen')
  check(tenant.theme.layout.font === 'serif' && tenant.theme.layout.radius === undefined, 'unbekannte Rundung verworfen')
  check(themeTokensCss(FALLBACK_TENANT.theme) === '', 'ohne Tokens kein CSS')
  check(normalizeTenant(null).slug === 'default' && normalizeTenant({ theme: {} }).theme.default === 'dark', 'kaputte Antwort ergibt Defaults')
}

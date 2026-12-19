/*
 * Auth-Umleitung am Server-Rand (Next.js proxy.ts, früher middleware.ts) anhand des Refresh-Cookies
 *
 * Wozu:      Wer nicht angemeldet ist, soll geschützte Seiten gar nicht erst als HTML bekommen, sondern
 *            sofort zum Login umgeleitet werden. Wer angemeldet ist, braucht Login und Registrierung nicht.
 *            Die Prüfung läuft vor dem Rendern auf dem Server und sieht nur die Anfrage samt Cookies.
 * Ablauf:    1. `config.matcher` legt fest, für welche Pfade die Funktion überhaupt läuft.
 *            2. Pfad und Cookie lesen.
 *            3. Geschützter Pfad ohne Cookie: Umleitung auf /login?next=<Ziel>.
 *            4. Login/Registrierung mit Cookie: Umleitung auf die Startseite der App.
 *            5. Sonst die Anfrage durchlassen.
 * Herkunft:  eigenes Projekt (privat): frontend/xxx-frontend/proxy.ts (Hinweis zur Umbenennung: XXX-Frontend/AGENTS.md und
 *            node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md)
 * Braucht:   next (geprüft mit 16.4.6). Ab Next 16 heißt die Datei `proxy.ts` und exportiert `proxy`;
 *            bis Next 15 hieß sie `middleware.ts` mit dem Export `middleware`. Der Inhalt ist gleich.
 * Starten:   Im Projekt als `proxy.ts` neben `app/` (oder in `src/`) ablegen, dann `npm run dev`.
 *            Keine Demo in der Datei: Next lädt sie als Ganzes, ein Testaufruf gehört in eine Testdatei:
 *              const res = proxy(new NextRequest('https://app.example.com/dashboard'))
 *              res.headers.get('location')  // Umleitungsziel, null beim Durchlassen
 * Geprüft:   ja, am 2026-11-15: tsc --strict, dann mit esbuild gebündelt und proxy() mit echten
 *            NextRequest-Objekten aufgerufen (Node 22, next 16.4.6; sechs Fälle mit und ohne Cookie).
 *            Nicht in einem laufenden Next-Server geprüft.
 */
import { NextResponse, type NextRequest } from 'next/server'

// Das Cookie setzt das Backend beim Login (httpOnly). Hier wird nur geprüft, OB es da ist, nicht ob es
// noch gilt: Die Signatur prüfen könnte nur, wer den Schlüssel hat, und ein Aufruf beim Backend würde
// jede Seitennavigation verlangsamen. Ein abgelaufenes oder gefälschtes Cookie kommt also bis zur Seite,
// bekommt dort aber von der API ein 401. Die Umleitung ist Komfort, die Durchsetzung liegt im Backend.
const SESSION_COOKIE = 'refreshToken'

const PROTECTED_PREFIXES = ['/dashboard', '/profile', '/settings']
const AUTH_ROUTES = ['/login', '/register']
const HOME = '/dashboard'

function isProtected(pathname: string): boolean {
  // Nicht nur startsWith(prefix): das träfe auch /profiles-export oder /settingsfoo.
  return PROTECTED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix + '/'))
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE)?.value)

  if (isProtected(pathname) && !hasSession) {
    // clone(): nextUrl gehört zur Anfrage. Die Kopie behält Host, Protokoll und basePath, deshalb
    // nicht `new URL('/login', 'https://…')` von Hand bauen.
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    // Ziel merken, damit der Login danach dorthin zurückführt. Die Login-Seite darf `next` nur
    // annehmen, wenn es mit genau einem "/" beginnt (sonst lässt sich darüber auf fremde Seiten umleiten).
    url.search = ''
    url.searchParams.set('next', pathname + search)
    return NextResponse.redirect(url)
  }

  if (AUTH_ROUTES.includes(pathname) && hasSession) {
    const url = request.nextUrl.clone()
    url.pathname = HOME
    url.search = ''
    return NextResponse.redirect(url)
  }

  return NextResponse.next()
}

// Der matcher muss aus festen Zeichenketten bestehen: Next wertet ihn beim Build statisch aus, eine
// Variable oder `PROTECTED_PREFIXES.map(...)` wird ignoriert. Die Pfade stehen deshalb doppelt da und
// müssen von Hand zusammenpassen. Ohne matcher liefe die Funktion für jede Anfrage, auch für
// _next/static und Bilder. `/dashboard/:path*` trifft auch `/dashboard` selbst.
export const config = {
  matcher: ['/dashboard/:path*', '/profile/:path*', '/settings/:path*', '/login', '/register'],
}

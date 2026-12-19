/*
 * fetch-Wrapper für Session-Cookie: CSRF-Header, Fehlercodes als Klasse, austauschbare 401-Behandlung
 *
 * Wozu:      Die Anmeldung liegt in einem Cookie, das der Browser von selbst mitschickt. Genau deshalb
 *            braucht jede schreibende Anfrage zusätzlich einen CSRF-Token im Header. Der Wrapper erledigt
 *            das an einer Stelle, macht aus Fehlerantworten `{error, detail}` eine Fehlerklasse mit Code
 *            und weiß selbst nicht, was bei 401 passieren soll: das trägt die App beim Start ein.
 * Ablauf:    1. Body vorbereiten (JSON oder FormData unverändert).
 *            2. Bei schreibender Methode: CSRF-Token aus dem Cookie lesen; fehlt das Cookie, einmal den
 *               CSRF-Endpunkt aufrufen (alle gleichzeitigen Anfragen warten auf dieselbe Anfrage).
 *            3. fetch; Netzwerkfehler wird zu ApiError(0, 'network').
 *            4. Erfolg: Text lesen, nur bei Inhalt parsen. Fehler: `{error, detail}` lesen, Handler rufen,
 *               ApiError werfen.
 * Herkunft:  eigenes Projekt (privat): frontend/src/api.ts, frontend/src/main.tsx, frontend/src/api.test.ts
 * Braucht:   nichts (fetch im Browser oder Node 22). Die Demo ersetzt fetch und document durch Attrappen.
 * Starten:   node fetch-wrapper-cookie-csrf-fehlercodes.ts
 * Geprüft:   ja, am 2026-11-15 mit node fetch-wrapper-cookie-csrf-fehlercodes.ts (Node 22) und
 *            tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck
 */

// Texte zu den Fehlercodes. Im Projekt kommt das aus der Übersetzungsdatei; der Code ist der Schlüssel.
const ERROR_TEXTS: Record<string, string> = {
  network: 'Keine Verbindung zum Server.',
  server_error: 'Da ist etwas schiefgegangen.',
  rate_limited: 'Zu viele Versuche. Bitte in {retry_after} Sekunden noch einmal.',
  not_authenticated: 'Bitte melde dich an.',
}

export function errorText(code: string, detail: Record<string, unknown> = {}): string {
  const template = ERROR_TEXTS[code] ?? ERROR_TEXTS.server_error!
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(detail[key] ?? '…'))
}

/** Fehler in der Form des Backends. `status` 0 heißt: Der Server wurde gar nicht erreicht. */
export class ApiError extends Error {
  status: number
  code: string
  detail: Record<string, unknown>

  constructor(status: number, code: string, detail: Record<string, unknown> = {}) {
    super(errorText(code, detail)) // message ist schon der anzeigbare Text
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

/**
 * Was bei 401 passiert, entscheidet die App (Store leeren, zum Login navigieren).
 * Der Wrapper kennt dadurch weder Router noch Store und lässt sich ohne beide testen.
 * Die App überschreibt die Funktionen einmal beim Start: `handlers.unauthorized = () => …`.
 */
export const handlers: { unauthorized: () => void } = {
  unauthorized: () => {},
}

const BASE = '/api/v1'
const CSRF_COOKIE = 'csrftoken'
const CSRF_HEADER = 'X-CSRFToken'
// Lesende Methoden ändern nichts und brauchen keinen Token.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

function cookie(name: string): string | null {
  // globalThis.document?: läuft so auch außerhalb des Browsers (Tests, Server-Rendering).
  const jar: string = (globalThis as { document?: { cookie: string } }).document?.cookie ?? ''
  const hit = jar.split('; ').find((c) => c.startsWith(name + '='))
  if (!hit) return null
  const raw = hit.slice(name.length + 1)
  // Kaputte %-Folge (z. B. fremdes Cookie derselben Domain): sonst URIError statt ApiError. Dann null,
  // csrfToken() holt ein frisches Cookie.
  try { return decodeURIComponent(raw) } catch { return null }
}

let csrfRequest: Promise<void> | null = null

async function csrfToken(): Promise<string> {
  if (!cookie(CSRF_COOKIE)) {
    // Single-Flight: Starten beim Seitenaufruf fünf Anfragen zugleich, holt nur die erste das Cookie,
    // die anderen warten auf dasselbe Promise. `finally` gibt den Platz wieder frei, auch nach einem
    // Fehler, sonst bliebe ein abgelehntes Promise für immer hängen.
    csrfRequest ??= fetch(`${BASE}/auth/csrf`, { credentials: 'same-origin' })
      .then(() => {})
      .finally(() => {
        csrfRequest = null
      })
    await csrfRequest
  }
  return cookie(CSRF_COOKIE) ?? ''
}

export interface RequestOptions {
  body?: unknown
  headers?: Record<string, string>
  /** Kein Handler-Aufruf bei 401: für die Login-Seite und die Probe „bin ich angemeldet?“. */
  quiet401?: boolean
}

export async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...options.headers }
  let body: BodyInit | undefined
  if (options.body instanceof FormData) {
    // Bei FormData keinen Content-Type setzen: Der Browser ergänzt ihn samt boundary selbst.
    body = options.body
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  if (!SAFE.has(method)) headers[CSRF_HEADER] = await csrfToken()

  let response: Response
  try {
    // same-origin: Cookie geht nur an die eigene Herkunft. Liegt die API auf einer anderen Subdomain,
    // braucht es 'include' und passende CORS-Einstellungen am Server.
    response = await fetch(BASE + path, { method, headers, body, credentials: 'same-origin' })
  } catch {
    // fetch wirft nur, wenn keine Antwort kam (offline, DNS, abgebrochen). HTTP-Fehler werfen nicht.
    throw new ApiError(0, 'network')
  }

  if (response.ok) {
    // Erst Text, dann parsen: 204 und leere 200 haben keinen Body, response.json() würde werfen.
    const text = await response.text()
    return (text ? JSON.parse(text) : undefined) as T
  }

  let code = 'server_error'
  let detail: Record<string, unknown> = {}
  try {
    const data = (await response.json()) as { error?: string; detail?: Record<string, unknown> }
    code = data.error ?? code
    detail = data.detail ?? {}
  } catch {
    // Kein JSON von uns, z. B. die HTML-Fehlerseite eines Proxys. Dann bleibt es bei server_error.
  }
  if (response.status === 401 && !options.quiet401) handlers.unauthorized()
  throw new ApiError(response.status, code, detail)
}

// Dünne Hülle, damit Aufrufer `api.post('/x', daten)` schreiben.
export const api = {
  get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, options),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, { ...options, body }),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, { body }),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, { body }),
  delete: <T>(path: string, body?: unknown) => request<T>('DELETE', path, { body }),
}

// ---------------------------------------------------------------------------------------------
// Demo: fetch und document.cookie sind Attrappen, es geht nichts ins Netz.
// ---------------------------------------------------------------------------------------------
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Prüfung fehlgeschlagen: ' + message)
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise
  } catch (err) {
    if (err instanceof ApiError) return err
  }
  throw new Error('ApiError erwartet')
}

async function demo(): Promise<void> {
  const fakeDocument = { cookie: '' }
  ;(globalThis as { document?: unknown }).document = fakeDocument

  const calls: { url: string; method: string; headers: Record<string, string> }[] = []
  let next: () => Response = () => new Response('{}')
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string> })
    if (url.endsWith('/auth/csrf')) {
      fakeDocument.cookie = 'other=1; csrftoken=tok%3D1' // der Server setzt das Cookie
      return new Response(null, { status: 204 })
    }
    return next()
  }) as typeof fetch

  // 1) GET ohne Token, und es wird auch keiner geholt.
  await api.get('/items')
  check(calls.length === 1 && calls[0]!.headers[CSRF_HEADER] === undefined, 'GET ohne CSRF')

  // 2) Drei POSTs zugleich ohne Cookie: genau eine CSRF-Anfrage, alle drei tragen den Token.
  calls.length = 0
  await Promise.all([api.post('/items', { a: 1 }), api.post('/items', { a: 2 }), api.post('/items', { a: 3 })])
  check(calls.filter((c) => c.url.endsWith('/auth/csrf')).length === 1, 'eine CSRF-Anfrage')
  const posts = calls.filter((c) => c.method === 'POST')
  check(posts.length === 3 && posts.every((c) => c.headers[CSRF_HEADER] === 'tok=1'), 'Token an allen POSTs')

  // 3) Leerer Body bei Erfolg ergibt undefined statt eines Parse-Fehlers.
  next = () => new Response(null, { status: 204 })
  check((await api.delete('/items/1')) === undefined, 'leerer Body')

  // 4) Fehlerantwort wird zu ApiError mit Code, Detail und Text.
  next = () => Response.json({ error: 'rate_limited', detail: { retry_after: 30 } }, { status: 429 })
  const limited = await caught(api.post('/login', {}))
  check(limited.status === 429 && limited.code === 'rate_limited', 'Status und Code')
  check(limited.message.includes('in 30 Sekunden'), 'Text mit Platzhalter')

  // 5) 401 ruft den Handler der App, mit quiet401 nicht.
  let redirects = 0
  handlers.unauthorized = () => void redirects++
  next = () => Response.json({ error: 'not_authenticated' }, { status: 401 })
  await caught(api.get('/items'))
  await caught(api.get('/auth/me', { quiet401: true }))
  check(redirects === 1, '401-Handler genau einmal')

  // 6) Fehlerseite ohne JSON und Netzwerkfehler.
  next = () => new Response('<html>Bad Gateway</html>', { status: 502 })
  check((await caught(api.get('/items'))).code === 'server_error', 'Nicht-JSON')
  next = () => {
    throw new TypeError('fetch failed')
  }
  const offline = await caught(api.get('/items'))
  check(offline.status === 0 && offline.code === 'network', 'Netzwerkfehler')

  // 7) Kaputt kodiertes csrftoken-Cookie (fremdes Cookie derselben Domain): kein URIError, ein frisches Cookie wird geholt.
  fakeDocument.cookie = 'csrftoken=%'
  calls.length = 0
  next = () => new Response('{}')
  await api.post('/items', { a: 4 })
  check(calls.some((c) => c.url.endsWith('/auth/csrf')), 'frisches Cookie nach kaputtem Wert')
  check(calls.filter((c) => c.method === 'POST').every((c) => c.headers[CSRF_HEADER] === 'tok=1'), 'Token aus neuem Cookie')

  console.log('ok: CSRF-Single-Flight, leerer Body, ApiError, 401-Handler, Netzwerkfehler')
}

void demo()

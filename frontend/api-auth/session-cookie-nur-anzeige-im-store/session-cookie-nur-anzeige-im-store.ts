/*
 * Login per httpOnly-Cookie: im Browser nur merken, wer angemeldet ist (ohne Framework)
 *
 * Wozu:      Liegt das Login-Token in localStorage, kann jedes eingeschleuste Skript es lesen. Setzt
 *            das Backend es als httpOnly-Cookie, kommt JavaScript gar nicht heran. Die Oberfläche
 *            will trotzdem wissen, wer angemeldet ist (Name, Rolle für Menüpunkte). Dafür merkt sie
 *            sich nur diese Anzeige-Daten und fragt beim Laden nach, ob das Cookie noch gilt.
 * Ablauf:    1. Login: POST /auth/login mit `credentials: 'include'`. Die Antwort setzt das Cookie
 *               und liefert `{ user }`; nur `{id, role, nickname}` wandert in den Store.
 *            2. Jede Anfrage schickt das Cookie mit. Ein 401 leert den Store.
 *            3. Beim Laden der Seite: Steht ein Nutzer im Store, prüft GET /auth/me das Cookie.
 *            4. Gäste ohne Konto weisen sich für eine einzelne Bestellung mit einem Token aus dem
 *               Mail-Link aus, das als Header `X-Order-Token` mitgeht.
 * Herkunft:  eigenes Projekt (privat): frontend/lib/api.ts, frontend/lib/store/authStore.ts, frontend/app/(app)/layout.tsx,
 *            frontend/lib/shop.ts (orderTokenHeaders)
 * Braucht:   nichts. Im Browser muss die API same-site zum Frontend sein (gleiche registrierbare Domain),
 *            sonst schickt der Browser ein SameSite=Lax-Cookie bei fetch nicht mit.
 * Starten:   node session-cookie-nur-anzeige-im-store.ts   (Demo mit Attrappen für fetch und localStorage)
 * Geprüft:   ja, am 2026-11-15 mit node session-cookie-nur-anzeige-im-store.ts (Node 22) und tsc --strict
 */

export type Role = 'user' | 'admin' | 'owner'
export interface User {
  id: string
  role: Role
  nickname: string | null
}

// ---- Store: ein Wert, Abonnenten, Ablage in localStorage -------------------------------------

const STORAGE_KEY = 'app-auth'
// Version hochzählen, wenn sich die gespeicherte Form ändert. Version 0 enthielt hier noch das Token.
const STORAGE_VERSION = 1

interface Stored {
  version: number
  user: User | null
}

function load(): User | null {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Stored | null
    // Altes Format nicht umrechnen, sondern verwerfen (und damit das alte Token gleich löschen).
    // Schlimmstenfalls meldet sich jemand einmal neu an.
    if (!stored || stored.version !== STORAGE_VERSION) {
      localStorage.removeItem(STORAGE_KEY)
      return null
    }
    return stored.user
  } catch {
    return null // kaputtes JSON oder localStorage gesperrt
  }
}

let user: User | null = load()
const listeners = new Set<(user: User | null) => void>()

function write(next: User | null): void {
  user = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORAGE_VERSION, user } satisfies Stored))
  } catch {
    // privater Modus: dann gilt der Zustand nur bis zum Neuladen
  }
  listeners.forEach((listener) => listener(user))
}

export const authStore = {
  get: () => user,
  // Felder einzeln übernehmen: Schickt das Backend später mehr mit (E-Mail, Token), landet es nicht im Speicher.
  setUser: (u: User) => write({ id: u.id, role: u.role, nickname: u.nickname }),
  clear: () => write(null),
  subscribe(listener: (user: User | null) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

// ---- fetch-Wrapper ---------------------------------------------------------------------------

const BASE_URL = '/api/v1'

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
  const response = await fetch(BASE_URL + path, {
    ...options,
    headers,
    // 'include' schickt das Cookie auch an eine andere Subdomain (api.example.com). Der Server muss dann
    // Access-Control-Allow-Credentials: true und eine feste Origin (kein *) antworten.
    credentials: 'include',
  })
  // Das Cookie ist abgelaufen oder wurde anderswo abgemeldet: Anzeige sofort zurücksetzen.
  if (response.status === 401) authStore.clear()
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string }
    throw new HttpError(response.status, body.message ?? 'Request failed')
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export async function login(email: string, password: string): Promise<void> {
  // Das Token steht nur im Set-Cookie-Header der Antwort. Der Body enthält es nicht.
  const result = await fetchApi<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
  authStore.setUser(result.user)
}

export async function logout(): Promise<void> {
  // Das Cookie kann nur der Server löschen. Die Anzeige leeren wir auch dann, wenn der Aufruf scheitert.
  await fetchApi('/auth/logout', { method: 'POST' }).catch(() => {})
  authStore.clear()
}

/**
 * Beim Laden der Seite aufrufen. Der gespeicherte Nutzer ist nur eine Erinnerung und kann veraltet sein
 * (Cookie abgelaufen, Rolle geändert). Ohne gespeicherten Nutzer sparen wir uns die Anfrage.
 */
export async function probeSession(): Promise<void> {
  if (!authStore.get()) return
  try {
    authStore.setUser((await fetchApi<{ user: User }>('/auth/me')).user)
  } catch {
    // Bei 401 hat fetchApi den Store schon geleert. Bei Netzwerk- oder Serverfehlern bleibt die Anzeige
    // stehen: Wer kurz offline ist, soll nicht als abgemeldet erscheinen.
  }
}

/** Zugang zu einer Bestellung ohne Konto: Token aus dem Mail-Link (?token=…) als Header mitschicken. */
export function orderTokenHeaders(token: string | null): Record<string, string> {
  return token ? { 'X-Order-Token': token } : {}
}

// ---------------------------------------------------------------------------------------------
// Demo: gespieltes Backend mit Cookie-Dose. `storage` unten ersetzt localStorage in Node.
// ---------------------------------------------------------------------------------------------
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('Prüfung fehlgeschlagen: ' + message)
}

async function demo(): Promise<void> {
  let cookieValid = false // das httpOnly-Cookie lebt im Browser, das Skript sieht es nie
  let offline = false
  const seen: { path: string; credentials?: string; orderToken: string | null }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (offline) throw new TypeError('fetch failed')
    const path = url.replace(BASE_URL, '')
    seen.push({ path, credentials: init.credentials, orderToken: new Headers(init.headers).get('X-Order-Token') })
    const me: User & { email: string } = { id: 'u1', role: 'admin', nickname: 'mia', email: 'mia@example.com' }
    if (path === '/auth/login') {
      cookieValid = true
      return Response.json({ user: me })
    }
    if (path === '/auth/logout') {
      cookieValid = false
      return new Response(null, { status: 204 })
    }
    if (path === '/auth/me') return cookieValid ? Response.json({ user: me }) : Response.json({ message: 'Unauthorized' }, { status: 401 })
    return Response.json({ ok: true })
  }) as typeof fetch

  const changes: (string | null)[] = []
  authStore.subscribe((u) => changes.push(u?.nickname ?? null))

  check(authStore.get() === null, 'altes Format mit Token wurde verworfen')
  check(!storage.get(STORAGE_KEY), 'alter Eintrag gelöscht')

  await login('mia@example.com', 'geheim')
  check(authStore.get()?.role === 'admin', 'Nutzer im Store')
  const saved = storage.get(STORAGE_KEY) ?? ''
  check(!saved.includes('example.com') && !saved.includes('token'), 'gespeichert sind nur id, role, nickname')
  check(seen.every((call) => call.credentials === 'include'), 'jede Anfrage schickt das Cookie mit')

  offline = true
  await probeSession()
  check(authStore.get() !== null, 'offline bleibt die Anzeige stehen')
  offline = false

  cookieValid = false // Cookie läuft ab, der Store weiß noch nichts davon
  await probeSession()
  check(authStore.get() === null, '401 bei der Probe leert den Store')
  check(changes.join() === 'mia,', 'Abonnenten wurden benachrichtigt')

  await fetchApi('/orders/42', { headers: orderTokenHeaders('tok-aus-mail') })
  check(seen.at(-1)?.orderToken === 'tok-aus-mail', 'Gast-Token als Header')
  console.log('ok: Migration, Login, nur Anzeige-Daten gespeichert, Probe bei 401 und offline, Gast-Token')
}

// Attrappe für localStorage mit einem Eintrag im alten Format (Version 0, noch mit Token).
// Node kennt localStorage nicht (Stand Node 22). Der Store oben hat deshalb beim Laden der Datei
// nichts gefunden; die Demo liest ihn nach dem Einsetzen der Attrappe noch einmal ein.
const storage = new Map<string, string>([[STORAGE_KEY, JSON.stringify({ version: 0, user: { id: 'u0' }, token: 'altes-token' })]])
if (typeof localStorage === 'undefined') {
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  }
  user = load()
  void demo()
}

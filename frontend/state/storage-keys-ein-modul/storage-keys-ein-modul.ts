/*
 * Alle localStorage-Keys und Zugriffe in einem Modul, Lesen und Schreiben dürfen fehlschlagen
 *
 * Wozu:      Verstreute localStorage.getItem('irgendwas')-Aufrufe führen zu Tippfehlern, doppelt vergebenen Keys
 *            und Abstürzen, sobald der Speicher gesperrt oder voll ist (privater Modus, Quota, eingebettete Seite).
 *            Hier steht jeder Key genau einmal, und kein Zugriff kann werfen.
 * Ablauf:    1. KEYS listet jeden Key mit Kommentar (was liegt dort, wer schreibt es).
 *            2. Der Typ StoreKey wird aus der Tabelle abgeleitet; ein frei getippter String ist ein Compilerfehler.
 *            3. readRaw/read liefern bei jedem Fehler den Fallback (fehlt, leer, kein JSON, kein Storage).
 *            4. writeRaw/write liefern true/false statt zu werfen und warnen nur einmal pro Sitzung.
 *            5. keysWith(prefix) findet dynamische Keys (z. B. Sicherungen mit Zeitstempel im Namen).
 * Herkunft:  AoeGrinder: src/storage.ts
 * Braucht:   nichts (Browser mit localStorage; die Demo bringt unter Node einen Ersatz mit)
 * Starten:   node storage-keys-ein-modul.ts
 * Geprüft:   ja, am 2026-11-16 mit node storage-keys-ein-modul.ts (Node 22) und tsc --noEmit --strict
 */

// Bewusst KEIN Import in diesem Modul: jede andere Datei darf es einbinden, ohne dass ein Kreis entsteht.
//
// Regeln für die Tabelle:
// - Namensschema app.<bereich>.v1, Kleinbuchstaben. Das Präfix trennt die Daten von anderen Apps auf derselben
//   Origin (localhost:3000 teilen sich alle lokalen Projekte).
// - Einen vergebenen Key NIE umbenennen: unter dem alten Namen liegen die Daten der Nutzer, nach dem Umbenennen
//   sind sie für die App weg. Auch ein unglücklicher Name bleibt.
// - Ändert sich das FORMAT eines Werts, kommt ein neuer Key (…v2) samt Übernahme aus v1, oder ein Versionsfeld im Wert.
export const KEYS = {
  settings: 'app.settings.v1',             // Einstellungen der Oberfläche als JSON-Objekt
  progress: 'app.progress.v1',             // Spielstand / Arbeitsstand als JSON-Objekt
  progressBackup: 'app.progress.v1.backup-', // PRÄFIX: Sicherung eines unlesbaren Stands, dahinter ISO-Zeit
  volume: 'app.volume.v1',                 // Lautstärke 0-1 als Rohtext
  lang: 'app.lang.v1',                     // 'de' | 'en' als Rohtext
} as const

// 'app.settings.v1' | 'app.progress.v1' | … : wächst automatisch mit der Tabelle
export type StoreKey = (typeof KEYS)[keyof typeof KEYS]
// Zusammengesetzte Keys (Präfix + Rest) sind ebenfalls erlaubt, aber nur mit einem Präfix aus der Tabelle
export type AnyStoreKey = StoreKey | `${StoreKey}${string}`

let warned = false
function warnOnce(key: string, error: unknown): void {
  // Ein voller Speicher schlägt bei JEDEM Schreiben fehl; ohne die Bremse flutet das die Konsole
  if (warned) return
  warned = true
  console.warn(`[storage] Speichern fehlgeschlagen (${key}), weitere Fehler bleiben still`, error)
}

// Rohtext oder null (Key fehlt oder Storage nicht verfügbar).
// try/catch um JEDEN Zugriff: schon das Anfassen von `localStorage` kann werfen (SecurityError bei blockierten Cookies).
export function readRaw(key: AnyStoreKey): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

export function writeRaw(key: AnyStoreKey, value: string): boolean {
  try { localStorage.setItem(key, value); return true } catch (e) { warnOnce(key, e); return false }
}

export function remove(key: AnyStoreKey): void {
  try { localStorage.removeItem(key) } catch { /* kein Storage: nichts zu löschen */ }
}

// Alle vorhandenen Keys mit diesem Präfix, sortiert (bei ISO-Zeit im Namen also älteste zuerst)
export function keysWith(prefix: StoreKey): AnyStoreKey[] {
  try {
    const found: AnyStoreKey[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) found.push(key as AnyStoreKey)
    }
    return found.sort()
  } catch { return [] }
}

// JSON lesen. Der Fallback kommt bei: fehlt, leer, kein Storage, kaputtes JSON.
// Achtung: das <T> ist nur ein Versprechen. Der Inhalt stammt aus einer älteren Version oder wurde von Hand
// verändert; die FORM prüft der Aufrufer (Felder einzeln übernehmen, Zahlen begrenzen).
export function read<T>(key: AnyStoreKey, fallback: T): T {
  const raw = readRaw(key)
  if (!raw) return fallback
  try { return JSON.parse(raw) as T } catch { return fallback }
}

export function write(key: AnyStoreKey, value: unknown): boolean {
  // JSON.stringify kann selbst werfen (Zirkelbezug, BigInt), deshalb ein eigenes try
  try { return writeRaw(key, JSON.stringify(value)) } catch (e) { warnOnce(key, e); return false }
}

// ---------------------------------------------------------------- Demo
// Ersetzt localStorage für die Dauer der Demo durch eine Attrappe (unter Node gibt es keins) und stellt es danach wieder her.
// Beim Übernehmen ins Projekt den Demo-Teil weglassen.
function demo(): void {
  const check = (ok: boolean, what: string): void => { if (!ok) throw new Error(`Demo fehlgeschlagen: ${what}`) }
  const g = globalThis as { localStorage?: Storage }
  const original = g.localStorage

  // Ersatz mit Schalter "kaputt": so lässt sich der Fehlerfall zeigen, den man im Browser selten zu sehen bekommt
  const data = new Map<string, string>()
  let broken = false
  const guard = (): void => { if (broken) throw new Error('QuotaExceededError') }
  const fake = {
    get length() { guard(); return data.size },
    key: (i: number) => { guard(); return [...data.keys()][i] ?? null },
    getItem: (k: string) => { guard(); return data.get(k) ?? null },
    setItem: (k: string, v: string) => { guard(); data.set(k, v) },
    removeItem: (k: string) => { guard(); data.delete(k) },
    clear: () => data.clear(),
  }
  Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true, writable: true })

  // Normalfall
  check(write(KEYS.settings, { dark: true }), 'write liefert true')
  check(read(KEYS.settings, { dark: false }).dark === true, 'read liefert den gespeicherten Wert')
  check(read(KEYS.progress, { level: 1 }).level === 1, 'fehlender Key liefert den Fallback')
  check(writeRaw(KEYS.volume, '0.4') && readRaw(KEYS.volume) === '0.4', 'Rohtext hin und zurück')

  // Kaputtes JSON (von Hand verändert, halb geschrieben): Fallback statt Absturz
  writeRaw(KEYS.progress, '{"level": 7')
  check(read(KEYS.progress, { level: 1 }).level === 1, 'kaputtes JSON liefert den Fallback')

  // Dynamische Keys über ein Präfix aus der Tabelle
  writeRaw(`${KEYS.progressBackup}2026-02-01T10:00:00Z`, 'b')
  writeRaw(`${KEYS.progressBackup}2026-01-01T10:00:00Z`, 'a')
  const backups = keysWith(KEYS.progressBackup)
  check(backups.length === 2 && backups[0].endsWith('2026-01-01T10:00:00Z'), 'keysWith findet und sortiert')
  remove(backups[0])
  check(keysWith(KEYS.progressBackup).length === 1, 'remove löscht')

  // Speicher gesperrt: nichts wirft, Schreiben meldet false, gewarnt wird genau einmal
  const warn = console.warn
  let warnings = 0
  console.warn = () => { warnings++ }
  broken = true
  check(write(KEYS.settings, { dark: false }) === false, 'write liefert false')
  check(writeRaw(KEYS.lang, 'en') === false, 'writeRaw liefert false')
  check(readRaw(KEYS.lang) === null && read(KEYS.settings, 'fallback') === 'fallback', 'Lesen liefert Fallback')
  check(keysWith(KEYS.progressBackup).length === 0, 'keysWith liefert leere Liste')
  remove(KEYS.settings)
  console.warn = warn
  check(warnings === 1, `eine Warnung pro Sitzung, waren ${warnings}`)

  // Zirkelbezug: JSON.stringify wirft, write fängt es ab
  broken = false
  const circular: { self?: unknown } = {}
  circular.self = circular
  check(write(KEYS.settings, circular) === false, 'nicht serialisierbarer Wert liefert false')
  check(read(KEYS.settings, { dark: false }).dark === true, 'alter Wert bleibt erhalten')

  // @ts-expect-error  ein Key, der nicht in der Tabelle steht, wird vom Compiler abgelehnt
  readRaw('settings')

  Object.defineProperty(globalThis, 'localStorage', { value: original, configurable: true, writable: true })
  console.log('ok: lesen, schreiben, Präfix-Suche und alle Fehlerfälle ohne Ausnahme')
}
demo()

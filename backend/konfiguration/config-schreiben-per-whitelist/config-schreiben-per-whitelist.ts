/*
 * Schreibbare Konfigdateien über feste Namensliste statt Pfad aus der Anfrage
 *
 * Wozu:      Eine Einstellungsseite soll Konfigdateien auf dem Server ändern können. Nimmt die Route einen
 *            Dateinamen aus der Anfrage, ist das ein Schreibzugriff auf beliebige Pfade (`../../.ssh/…`).
 *            Hier kennt der Server genau die Dateien, die er schreiben darf, und die Anfrage nennt nur
 *            einen Schlüssel aus dieser Liste.
 * Ablauf:    1. Feste Map Schlüssel → Dateiname (`sources` → `sources.json`), `as const`.
 *            2. Type-Guard isConfigName(s) prüft den Schlüssel aus der URL; alles andere ist 404.
 *            3. Inhalt prüfen (pro Datei ein Validator), Fehler als Liste mit 422 zurückgeben.
 *            4. Schreiben: alte Fassung nach `<datei>.bak` kopieren, neue in eine Temp-Datei schreiben,
 *               dann umbenennen (atomar: Leser sehen die alte oder die neue Datei, nie eine halbe).
 *            5. Wiederherstellen: .bak zurückkopieren und die .bak löschen.
 * Herkunft:  eigenes Projekt (privat): lib/config-store.ts, scripts/routes/config.ts, test/config-store.test.ts
 * Braucht:   nichts (node:fs/promises, Node 22)
 * Starten:   node config-schreiben-per-whitelist.ts
 * Geprüft:   ja, am 2026-11-15 mit node config-schreiben-per-whitelist.ts (Node 22.23)
 */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFile, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Die Dateien, die über das Netz geschrieben werden dürfen. Neue Datei = neue Zeile hier, bewusst im Code.
export const CONFIG_FILES = {
  sources: 'sources.json',
  location: 'location.json',
} as const

export type ConfigName = keyof typeof CONFIG_FILES

export function isConfigName(s: string): s is ConfigName {
  // Object.hasOwn statt `s in CONFIG_FILES`: `in` findet auch geerbte Namen wie "constructor" oder
  // "toString". Dann wäre CONFIG_FILES[s] eine Funktion und der Pfadbau wirft (im Original eine 500).
  return Object.hasOwn(CONFIG_FILES, s)
}

const VALIDATORS: Record<ConfigName, (data: unknown) => string[]> = {
  sources: (data) => (isObject(data) ? [] : ['Erwartet wird ein Objekt mit Quellennamen als Schlüssel.']),
  location: (data) => {
    if (!isObject(data)) return ['Erwartet wird ein Objekt mit cities und remote.']
    const errors: string[] = []
    for (const key of ['cities', 'remote']) {
      const v = data[key]
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) errors.push(`${key} muss eine Liste aus Text sein.`)
    }
    for (const key of Object.keys(data)) if (!['cities', 'remote'].includes(key)) errors.push(`Unbekannte Gruppe "${key}".`)
    return errors
  },
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class ConfigStore {
  // Das Verzeichnis kommt vom Start des Prozesses (cwd-relativ), nie aus einer Anfrage.
  private readonly dir: string
  constructor(dir: string) { this.dir = dir }

  private path(name: ConfigName) { return join(this.dir, CONFIG_FILES[name]) }
  private backupPath(name: ConfigName) { return `${this.path(name)}.bak` }

  async read(name: ConfigName): Promise<unknown> {
    return JSON.parse(await readFile(this.path(name), 'utf8'))
  }

  async hasBackup(name: ConfigName): Promise<boolean> {
    try { await stat(this.backupPath(name)); return true } catch { return false }
  }

  async write(name: ConfigName, data: unknown): Promise<void> {
    const target = this.path(name)
    // Eine Stufe Backup genügt als "Rückgängig" für jemanden, der kein Terminal und kein git benutzt.
    try { await copyFile(target, this.backupPath(name)) } catch { /* erste Fassung, nichts zu sichern */ }
    // Temp-Datei im SELBEN Verzeichnis: rename ist nur innerhalb eines Dateisystems atomar.
    // Zufallsname, damit zwei gleichzeitige Schreiber sich nicht dieselbe Temp-Datei teilen.
    const tmp = `${target}.tmp-${randomBytes(6).toString('hex')}`
    await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    await rename(tmp, target)
  }

  /** Holt die letzte Fassung zurück. Die .bak wird danach gelöscht: Sie wäre gleich der Datei, und ein
   *  weiterhin angebotenes "Wiederherstellen" würde nichts mehr ändern. */
  async restore(name: ConfigName): Promise<boolean> {
    if (!(await this.hasBackup(name))) return false
    await copyFile(this.backupPath(name), this.path(name))
    await unlink(this.backupPath(name))
    return true
  }
}

/**
 * Die Route, ohne HTTP-Drumherum: PUT /api/config/<name> und POST /api/config/<name>/restore.
 * Der Server prüft den Inhalt auch dann, wenn das Formular im Browser schon geprüft hat.
 */
export async function handleConfigRequest(
  store: ConfigStore, method: string, pathname: string, rawBody = '',
): Promise<{ status: number; body: unknown } | null> {
  const m = pathname.match(/^\/api\/config\/([^/]+)(\/restore)?$/)
  if (!m) return null // nicht diese Route
  const name = decodeURIComponent(m[1])
  if (!isConfigName(name)) return { status: 404, body: { error: 'Unbekannte Konfiguration' } }

  if (method === 'GET' && !m[2]) return { status: 200, body: { data: await store.read(name), hasBackup: await store.hasBackup(name) } }
  if (method === 'POST' && m[2]) {
    return (await store.restore(name))
      ? { status: 200, body: { ok: true, data: await store.read(name) } }
      : { status: 404, body: { error: 'Keine gesicherte Fassung vorhanden' } }
  }
  if (method === 'PUT' && !m[2]) {
    let data: unknown
    try { data = JSON.parse(rawBody) } catch { return { status: 400, body: { errors: ['Kein gültiges JSON'] } } }
    const errors = VALIDATORS[name](data)
    if (errors.length > 0) return { status: 422, body: { errors } }
    await store.write(name, data)
    return { status: 200, body: { ok: true } }
  }
  return { status: 405, body: { error: 'Methode nicht erlaubt' } }
}

// ---------------------------------------------------------------- Demo
async function demo() {
  const dir = await mkdtemp(join(tmpdir(), 'config-demo-'))
  const store = new ConfigStore(dir)
  try {
    const put = (name: string, data: unknown) => handleConfigRequest(store, 'PUT', `/api/config/${name}`, JSON.stringify(data))

    // Nur Schlüssel aus der Liste; Pfade und geerbte Objekt-Namen fallen durch.
    for (const bad of ['..%2F..%2Fetc%2Fpasswd', 'sources.json', 'constructor', '__proto__', 'toString']) {
      assert.equal((await put(bad, {}))?.status, 404, bad)
    }
    assert.deepEqual(await readdir(dir), []) // nichts wurde angelegt

    assert.equal((await put('location', { cities: ['Wien'], remote: [] }))?.status, 200)
    assert.equal(await store.hasBackup('location'), false) // erste Fassung: nichts zu sichern
    assert.equal((await put('location', { cities: ['Graz'], remote: ['remote'] }))?.status, 200)
    assert.equal(await store.hasBackup('location'), true)

    const invalid = await put('location', { cities: 'Wien', extra: 1 })
    assert.equal(invalid?.status, 422)
    assert.equal((invalid?.body as { errors: string[] }).errors.length, 3)
    assert.deepEqual(await store.read('location'), { cities: ['Graz'], remote: ['remote'] }) // unverändert

    const restored = await handleConfigRequest(store, 'POST', '/api/config/location/restore')
    assert.deepEqual(restored?.body, { ok: true, data: { cities: ['Wien'], remote: [] } })
    assert.equal(await store.hasBackup('location'), false) // Backup ist verbraucht
    assert.equal((await handleConfigRequest(store, 'POST', '/api/config/location/restore'))?.status, 404)

    assert.deepEqual((await readdir(dir)).sort(), ['location.json']) // keine Temp-Dateien übrig
    console.log('ok: nur Dateien aus der Liste, atomar geschrieben, Backup einmal einlösbar')
  } finally {
    await rm(dir, { recursive: true })
  }
}

demo().catch((e) => { console.error(e); process.exit(1) })

/*
 * Konfiguration laden: env mit Defaults, cwd-relative Pfade, JSON-Loader mit eigener Fehlermeldung, Example-Fallback
 *
 * Wozu:      Ein kleines Werkzeug braucht drei Arten von Konfiguration: Werte aus der Umgebung (Hosts,
 *            Zugangsdaten), JSON-Dateien zum Bearbeiten (Einstellungen) und Pfade für Daten. Ohne feste
 *            Regeln löst jede Datei ihre Pfade anders auf und meldet fehlende Dateien mit "ENOENT".
 * Ablauf:    1. Ein `config`-Objekt liest Umgebungsvariablen mit `??`-Defaults; läuft ohne .env.
 *            2. Alle Pfade hängen am Arbeitsverzeichnis (process.cwd()), nie an import.meta.url.
 *            3. Ein Loader für alle JSON-Dateien: eigene Meldung bei fehlender oder kaputter Datei.
 *            4. Fehlt `<name>.json`, wird `<name>.example.json` gelesen (frischer Clone läuft sofort,
 *               die echte Datei bleibt in .gitignore).
 *            5. Geladene Werte über Defaults legen; pro Lauf neu laden statt auf Modulebene merken.
 * Herkunft:  eigenes Projekt (privat): config.ts, lib/load-json-config.ts, lib/settings.ts;
 *            eigenes Projekt (privat): lib/pfade.ts, lib/einstellungen.ts
 * Braucht:   nichts (Node 22). Statt dotenv: `node --env-file-if-exists=.env script.ts`
 * Starten:   node konfig-laden-cwd-relativ.ts
 * Geprüft:   ja, am 2026-11-15 mit node konfig-laden-cwd-relativ.ts (Node 22.23)
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// ---------------------------------------------------------------- 1. Umgebung
// `??` statt `||`: Ein absichtlich leer gesetzter Wert (FOO=) bleibt leer und wird nicht zum Default.
// Als Funktion, damit Tests eine eigene Umgebung hineingeben können.
export function readEnvConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    llmHost: env.APP_LLM_HOST ?? 'http://127.0.0.1:8089',
    model: env.APP_MODEL ?? 'default-model',
    mailUser: env.APP_MAIL_USER, // ohne Default: undefined heißt "nicht eingerichtet"
    // Schalter ausdrücklich mit 'true' vergleichen; Boolean('false') wäre true.
    mailDryRun: env.APP_MAIL_DRY_RUN === 'true',
  }
}

// ---------------------------------------------------------------- 2. Pfade
/**
 * Immer relativ zum Arbeitsverzeichnis. Mit `new URL('../config', import.meta.url)` zeigt der Pfad
 * dorthin, wo der CODE liegt: Ein Server, der aus einer Kopie oder einem anderen Ordner gestartet
 * wird, liest und schreibt dann trotzdem im echten Repo. cwd-relativ arbeitet ein verirrter Start
 * auf eigenen Daten oder auf gar keinen.
 * (Anders bei Dateien, die zum Code gehören, z. B. mitgelieferte Assets: die sind modul-relativ richtig.)
 */
export const projectPath = (...parts: string[]) => resolve(process.cwd(), ...parts)
export const configPath = (file: string) => projectPath('config', file)
export const dataPath = (...parts: string[]) => projectPath('data', ...parts)

// ---------------------------------------------------------------- 3.+4. JSON-Loader
export interface LoadJsonOptions {
  /** Meldung, wenn weder die Datei noch (falls erlaubt) die Vorlage existiert. Bekommt den Pfad. */
  onMissing?: (path: string) => string
  /** Auch kaputtes JSON mit eigener Meldung statt nacktem SyntaxError. */
  wrapParseErrors?: boolean
  /** `<name>.example.json` lesen, wenn `<name>.json` fehlt. */
  exampleFallback?: boolean
}

const isNotFound = (err: unknown) => err instanceof Error && (err as NodeJS.ErrnoException).code === 'ENOENT'

export function loadJsonConfig<T>(name: string, opts: LoadJsonOptions = {}): T {
  const candidates = [configPath(`${name}.json`)]
  if (opts.exampleFallback) candidates.push(configPath(`${name}.example.json`))

  for (const path of candidates) {
    let raw: string
    try {
      raw = readFileSync(path, 'utf8')
    } catch (err) {
      // Nur "gibt es nicht" führt zur nächsten Datei. Fehlende Rechte o. Ä. sind ein echter Fehler
      // und dürfen nicht still zur Vorlage führen.
      if (isNotFound(err)) continue
      throw err
    }
    try {
      return JSON.parse(raw) as T
    } catch (err) {
      // Kaputte eigene Datei: NICHT auf die Vorlage ausweichen, sonst läuft das Programm unbemerkt
      // mit fremden Werten.
      if (opts.wrapParseErrors) throw new Error(`${path} ist kein gültiges JSON: ${(err as Error).message}`)
      throw err
    }
  }
  throw new Error(opts.onMissing?.(candidates[0]) ?? `Konfigurationsdatei fehlt: ${candidates[0]}`)
}

// ---------------------------------------------------------------- 5. Ein konkreter Loader
export interface Settings {
  filterMode: 'regex' | 'llm'
  inference: { temperature: number; maxModels: number }
}
const INFERENCE_DEFAULTS: Settings['inference'] = { temperature: 0.3, maxModels: 1 }

/**
 * Bei jedem Lauf aufrufen, nicht als `const settings = loadSettings()` auf Modulebene: Ein langlebiger
 * Server würde sonst bis zum Neustart mit dem Stand vom Start arbeiten, obwohl die Datei geändert wurde.
 */
export function loadSettings(): Settings {
  const parsed = loadJsonConfig<Partial<Settings>>('settings', {
    exampleFallback: true,
    wrapParseErrors: true,
    onMissing: (path) => `${path} fehlt (und keine settings.example.json). Vorlage kopieren und anpassen.`,
  })
  return {
    filterMode: parsed.filterMode ?? 'regex',
    // Verschachtelte Objekte einzeln mischen; ein flaches {...defaults, ...parsed} würde `inference`
    // komplett ersetzen und fehlende Unterwerte verlieren.
    inference: { ...INFERENCE_DEFAULTS, ...(parsed.inference ?? {}) },
  }
}

// ---------------------------------------------------------------- Demo
function demo() {
  assert.deepEqual(readEnvConfig({}), { llmHost: 'http://127.0.0.1:8089', model: 'default-model', mailUser: undefined, mailDryRun: false })
  assert.equal(readEnvConfig({ APP_MODEL: '' }).model, '') // leer bleibt leer
  assert.equal(readEnvConfig({ APP_MAIL_DRY_RUN: 'false' }).mailDryRun, false)

  const startDir = process.cwd()
  const dir = mkdtempSync(join(tmpdir(), 'konfig-demo-'))
  try {
    process.chdir(dir) // so, als wäre das Programm in diesem Ordner gestartet worden
    assert.equal(configPath('settings.json'), join(process.cwd(), 'config', 'settings.json'))

    assert.throws(() => loadSettings(), /settings\.json fehlt/) // weder Datei noch Vorlage

    mkdirSync('config')
    writeFileSync(configPath('settings.example.json'), JSON.stringify({ filterMode: 'llm' }))
    assert.deepEqual(loadSettings(), { filterMode: 'llm', inference: { temperature: 0.3, maxModels: 1 } }) // Vorlage + Defaults

    writeFileSync(configPath('settings.json'), JSON.stringify({ inference: { temperature: 0.7 } }))
    assert.deepEqual(loadSettings(), { filterMode: 'regex', inference: { temperature: 0.7, maxModels: 1 } }) // eigene Datei gewinnt

    writeFileSync(configPath('settings.json'), JSON.stringify({ inference: { temperature: 0.1 } }))
    assert.equal(loadSettings().inference.temperature, 0.1) // Änderung wirkt ohne Neustart

    writeFileSync(configPath('settings.json'), '{ "filterMode": ')
    assert.throws(() => loadSettings(), /settings\.json ist kein gültiges JSON/) // kein stiller Rückfall auf die Vorlage
  } finally {
    process.chdir(startDir)
    rmSync(dir, { recursive: true })
  }
  console.log('ok: env-Defaults, cwd-relative Pfade, Example-Fallback, klare Fehlermeldungen')
}

demo()

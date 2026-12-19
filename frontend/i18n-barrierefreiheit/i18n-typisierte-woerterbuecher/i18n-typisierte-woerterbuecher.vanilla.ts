/*
 * i18n ohne Bibliothek: typisierte Wörterbücher, Sprache einmal beim Laden festgelegt (Vanilla-TS)
 *
 * Wozu:      Eine Seite ohne Framework soll mehrsprachig sein. Es gibt kein Neuzeichnen auf Knopfdruck, also
 *            wird die Sprache EINMAL beim Laden bestimmt und gilt dann für alle Module. Umschalten heißt:
 *            Wahl speichern und neu laden.
 * Ablauf:    1. Sprache bestimmen: gespeicherte Wahl, sonst die erste unterstützte aus `navigator.languages`,
 *               sonst Englisch.
 *            2. `<html lang>` und `dir` setzen, bevor irgendein Modul Text erzeugt.
 *            3. Kurze Texte: ein Wörterbuch je Sprache; der Typ wird vom deutschen abgeleitet.
 *            4. Lange Texte stehen neben ihrer Sektion und werden mit `pick({ de, en })` gewählt.
 *            5. `setLang()` speichert und lädt neu. Für die wenigen Stellen, die ohne Neuladen wechseln
 *               sollen, gibt es `switchLang()` + `live()`.
 * Herkunft:  eigenes Projekt (privat): src/i18n/index.ts, src/i18n/ui.ts, src/i18n/switcher.ts
 * Braucht:   nichts (Browser; die Demo läuft in Node 22).
 * Starten:   node i18n-typisierte-woerterbuecher.vanilla.ts
 * Geprüft:   ja, am 2026-11-15 mit `node i18n-typisierte-woerterbuecher.vanilla.ts` (Node 22.23) und
 *            tsc --noEmit --strict (prüft auch die @ts-expect-error-Zeile). Nicht im Browser geladen;
 *            der Zweig mit `location.reload()` lief daher nicht.
 */

export const LANGS = [
  { code: 'de', native: 'Deutsch', dir: 'ltr' },
  { code: 'en', native: 'English', dir: 'ltr' },
  { code: 'ja', native: '日本語', dir: 'ltr' },
] as const
export type Lang = (typeof LANGS)[number]['code']

const STORE_KEY = 'site-lang'

function isLang(code: string): code is Lang {
  return LANGS.some((l) => l.code === code)
}

/** Reine Funktion, damit sie ohne Browser prüfbar ist. */
export function detectLang(stored: string | null, browserLangs: readonly string[]): Lang {
  // Die eigene Wahl gewinnt immer.
  if (stored && isLang(stored)) return stored
  // Sonst die Liste des Browsers in SEINER Reihenfolge durchgehen und nur den Hauptteil vergleichen
  // ('de-AT' → 'de'). Nur `navigator.language` anzusehen übergeht die Zweit- und Drittsprache.
  for (const tag of browserLangs) {
    const primary = tag.toLowerCase().split('-')[0]
    if (primary && isLang(primary)) return primary
  }
  return 'en' // keine unserer Sprachen: die am weitesten verbreitete
}

function readStored(): string | null {
  try {
    return localStorage.getItem(STORE_KEY)
  } catch {
    return null // Speicher gesperrt (privater Modus) oder kein Browser
  }
}

// Die erkannte Sprache wird NICHT gespeichert. So folgt die Seite weiter dem Browser, bis der
// Besucher selbst etwas wählt.
export let LANG: Lang = detectLang(readStored(), navigator.languages?.length ? navigator.languages : [navigator.language])

function applyToDocument(): void {
  if (typeof document === 'undefined') return
  document.documentElement.lang = LANG
  document.documentElement.dir = LANGS.find((l) => l.code === LANG)!.dir // 'rtl' z. B. für Arabisch
}
applyToDocument() // als Erstes, vor allem anderen Code der Seite

/**
 * Umschalten = speichern + neu laden. Das wirkt grob, ist aber die ehrliche Lösung, wenn Module beim
 * Start Text vermessen (Schriftbreiten für Animationen, Layout): Nach einem Sprachwechsel stimmen
 * diese Maße alle nicht mehr, und jedes Modul einzeln nachzuführen ist fehleranfälliger als ein Reload.
 */
export function setLang(lang: Lang): void {
  if (lang === LANG) return
  try {
    localStorage.setItem(STORE_KEY, lang)
  } catch {
    /* gesperrt: Der Reload bleibt dann bei der erkannten Sprache */
  }
  location.reload()
}

/** Wählt den Eintrag der aktuellen Sprache; Deutsch ist Pflicht und Rückfall für Unübersetztes. */
export function pick<T>(byLang: Partial<Record<Lang, T>> & { de: T }): T {
  return byLang[LANG] ?? byLang.de
}

// --- Kurze Oberflächentexte ---------------------------------------------------------------------------
const de = {
  navAbout: 'Über mich',
  navContact: 'Kontakt',
  langAria: 'Sprache wählen',
}
// Deutsch ist die Quelle, der Typ wird davon abgeleitet. Eine eigene Typdatei entfällt, und ein neuer
// Schlüssel muss nur an einer Stelle erfunden werden.
type Ui = typeof de

const en: Ui = { navAbout: 'About', navContact: 'Contact', langAria: 'Choose language' }
const ja: Ui = { navAbout: '自己紹介', navContact: '連絡先', langAria: '言語を選択' }

// @ts-expect-error  Property 'langAria' is missing: fehlender Schlüssel ist ein Typfehler
const incomplete: Ui = { navAbout: 'À propos', navContact: 'Contact' }
void incomplete

/**
 * Wie `pick()`, aber für Inhalte in einer Modul-Konstante: `pick()` würde beim Laden einmal wählen und
 * den Wert einfrieren. Der Proxy schlägt bei JEDEM Zugriff in der gerade gültigen Sprache nach und
 * folgt damit `switchLang()`.
 */
export function live<T extends object>(byLang: Partial<Record<Lang, T>> & { de: T }): T {
  return new Proxy(byLang.de, { get: (_, key) => Reflect.get(byLang[LANG] ?? byLang.de, key) })
}
export const UI: Ui = live({ de, en, ja })

// --- Wechsel ohne Neuladen, nur für Bereiche, die dafür gebaut sind ------------------------------------
const listeners: (() => void | Promise<void>)[] = []
export const onLang = (fn: () => void | Promise<void>): void => void listeners.push(fn)

export async function switchLang(lang: Lang): Promise<void> {
  if (lang === LANG) return
  LANG = lang
  try {
    localStorage.setItem(STORE_KEY, lang)
  } catch {
    /* gilt dann nur für diesen Besuch */
  }
  applyToDocument()
  for (const fn of listeners) await fn() // jeder Bereich zeichnet sich selbst neu
}

// ---------------------------------------------------------------------------------------------------
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default

  assert.equal(detectLang('ja', ['de-AT']), 'ja', 'eigene Wahl schlägt den Browser')
  assert.equal(detectLang(null, ['fr-FR', 'de-AT', 'en']), 'de', 'erste UNTERSTÜTZTE Sprache der Liste')
  assert.equal(detectLang('klingon', ['pt-BR']), 'en', 'ungültig gespeichert und nichts Passendes: Englisch')

  await switchLang('de')
  assert.equal(UI.navAbout, 'Über mich')
  // Lange Texte liegen neben ihrer Sektion; `ja` fehlt hier absichtlich.
  const intro = () => pick({ de: 'Ich baue Webseiten.', en: 'I build websites.' })
  assert.equal(intro(), 'Ich baue Webseiten.')

  const frozen = pick({ de, en, ja }) // einmal gewählt
  let redraws = 0
  onLang(() => void redraws++)
  await switchLang('en')
  assert.equal(UI.navAbout, 'About', 'live() folgt dem Wechsel')
  assert.equal(frozen.navAbout, 'Über mich', 'pick() nicht: deshalb sonst speichern + neu laden')
  assert.equal(redraws, 1)

  await switchLang('ja')
  assert.equal(intro(), 'Ich baue Webseiten.', 'nicht übersetzt: Rückfall auf Deutsch')

  console.log('ok: Spracherkennung, pick(), live(), switchLang()')
}

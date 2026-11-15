/*
 * Schriftgröße, hoher Kontrast und Leichte Sprache als Nutzereinstellung (Vanilla-TS)
 *
 * Wozu:      Drei Einstellungen, die die ganze Oberfläche betreffen, sollen an EINER Stelle angewendet
 *            werden: als Attribute am <html>-Element. Kein Bauteil muss die Einstellung selbst kennen.
 * Ablauf:    1. Einstellungen laden (hier localStorage; im Original stehen sie am Profil im Backend).
 *            2. `apply()` schreibt `data-text-size`, `data-contrast` und `lang` an <html>. Das passiert
 *               sofort beim Laden des Skripts, vor dem ersten Zeichnen.
 *            3. Nach DOMContentLoaded: Knöpfe verdrahten, `aria-pressed` und Texte nachziehen.
 *            4. „Leichte Sprache“ ist eine eigene UI-Sprache (`de_easy`). Beim Einschalten wird die bisherige
 *               Sprache gemerkt, beim Ausschalten wiederhergestellt.
 * Herkunft:  YourBrand: frontend/lib/store/accessibilityStore.ts, frontend/app/(app)/settings/page.tsx,
 *            frontend/lib/i18n/de_easy.ts
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu barrierefreiheit-schrift-kontrast.html
 * Starten:   npx tsc --target es2022 barrierefreiheit-schrift-kontrast.ts
 *            erzeugt barrierefreiheit-schrift-kontrast.js, das die HTML-Datei einbindet. Dann die HTML öffnen.
 *            (Die Datei hat absichtlich kein import/export: so ist sie ein klassisches Skript und läuft
 *            auch von file://, wo Module gesperrt sind.)
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

type TextSize = 'normal' | 'large' | 'xl'
type Lang = 'de' | 'en' | 'de_easy'
type Settings = { textSize: TextSize; highContrast: boolean; lang: Lang; previousLang: Exclude<Lang, 'de_easy'> }

const STORAGE_KEY = 'a11y-settings'
const DEFAULTS: Settings = { textSize: 'normal', highContrast: false, lang: 'de', previousLang: 'de' }

type Texts = Record<string, string>
const de: Texts = {
  title: 'Darstellung', size: 'Schriftgröße', sizeNormal: 'Normal', sizeLarge: 'Groß', sizeXl: 'Sehr groß',
  contrast: 'Hoher Kontrast', easy: 'Leichte Sprache', language: 'Sprache', preview: 'Vorschau',
  previewText: 'Hier siehst du, wie Texte mit deinen Einstellungen aussehen.',
  previewSmall: 'Kleingedrucktes bleibt kleiner als der Fließtext.',
}
const TEXTS: Record<Lang, Texts> = {
  de,
  en: {
    ...de, title: 'Appearance', size: 'Text size', sizeLarge: 'Large', sizeXl: 'Extra large',
    contrast: 'High contrast', easy: 'Easy language', language: 'Language', preview: 'Preview',
    previewText: 'This is how text looks with your settings.',
    previewSmall: 'Small print stays smaller than body text.',
  },
  // Leichte Sprache ist keine Übersetzung, sondern ein eigener Text: kurze Sätze, ein Gedanke pro Satz,
  // keine Fremdwörter. Darum ist sie ein eigenes Wörterbuch und kein Filter über dem normalen Deutsch.
  de_easy: {
    ...de, title: 'So sieht die Seite aus', size: 'Wie groß ist die Schrift?', contrast: 'Starke Farben',
    previewText: 'Das ist ein Beispiel. So sieht der Text aus.',
    previewSmall: 'Dieser Text ist kleiner.',
  },
}

function load(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Settings>) }
  } catch {
    return DEFAULTS // kaputter Eintrag oder gesperrter Speicher (privater Modus)
  }
}

function save(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    /* Speicher gesperrt: Einstellung gilt dann nur für diesen Seitenaufruf */
  }
}

/** Die einzige Stelle, die das Dokument verändert. Braucht nur <html>, läuft also schon im <head>. */
function apply(settings: Settings): void {
  const root = document.documentElement
  // Attribut ganz entfernen statt "normal" setzen: So greift bei „normal“ keine Regel, und beim Kontrast
  // bleibt die Systemeinstellung `prefers-contrast` als Vorgabe wirksam (siehe CSS).
  if (settings.textSize === 'normal') delete root.dataset.textSize
  else root.dataset.textSize = settings.textSize
  if (settings.highContrast) root.dataset.contrast = 'high'
  else delete root.dataset.contrast
  // Screenreader wählen die Aussprache nach `lang`. Leichte Sprache ist Deutsch.
  root.lang = settings.lang === 'en' ? 'en' : 'de'
}

/** Zieht alles nach, was vom Zustand abhängt: gedrückte Knöpfe, Auswahl, Texte. */
function render(settings: Settings): void {
  const texts = TEXTS[settings.lang]
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = texts[el.dataset.i18n ?? ''] ?? el.textContent
  })
  document.querySelectorAll<HTMLButtonElement>('button[data-text-size]').forEach((button) => {
    // `aria-pressed` braucht die Zeichenketten "true"/"false". Ein fehlendes Attribut hieße
    // „kein Umschaltknopf“, nicht „nicht gedrückt“.
    button.setAttribute('aria-pressed', String(button.dataset.textSize === settings.textSize))
  })
  document.getElementById('contrast')?.setAttribute('aria-pressed', String(settings.highContrast))
  document.getElementById('easy')?.setAttribute('aria-pressed', String(settings.lang === 'de_easy'))
  const select = document.getElementById('lang') as HTMLSelectElement | null
  if (select) select.value = settings.lang
}

function setLang(settings: Settings, lang: Lang): Settings {
  if (lang === settings.lang) return settings
  // Nur echte Sprachen merken. Sonst führt „Leichte Sprache aus“ wieder zu Leichter Sprache.
  const previousLang = settings.lang === 'de_easy' ? settings.previousLang : settings.lang
  return { ...settings, lang, previousLang }
}

let current = load()
apply(current) // sofort, vor dem ersten Zeichnen

function update(next: Settings): void {
  current = next
  apply(current)
  render(current)
  save(current)
}

document.addEventListener('DOMContentLoaded', () => {
  render(current)

  document.querySelectorAll<HTMLButtonElement>('button[data-text-size]').forEach((button) => {
    button.addEventListener('click', () => update({ ...current, textSize: button.dataset.textSize as TextSize }))
  })
  document.getElementById('contrast')?.addEventListener('click', () => {
    update({ ...current, highContrast: !current.highContrast })
  })
  document.getElementById('easy')?.addEventListener('click', () => {
    update(setLang(current, current.lang === 'de_easy' ? current.previousLang : 'de_easy'))
  })
  document.getElementById('lang')?.addEventListener('change', (event) => {
    update(setLang(current, (event.target as HTMLSelectElement).value as Lang))
  })
})

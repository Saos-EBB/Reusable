/*
  Mehrere Themes oder ganze UI-Looks über ein data-Attribut: Umschalter, Speicher, Mischen

  Wozu:      Die Looks selbst sind reines CSS (themes-per-data-attribut.css). Dieses Skript entscheidet nur,
             WELCHER gilt: es setzt ein Attribut, merkt sich die Wahl und stellt sie beim Laden wieder her.
             Dazu kommt das Mischen: ein einzelner Baustein kann einen anderen Look tragen als die Seite.
  Ablauf:    1. Eine Liste der Looks (Kennung + Name) ist die einzige Quelle: Knöpfe, Prüfung und das
                Inline-Script im <head> entstehen daraus.
             2. buildInitScript() baut den Text des Inline-Scripts; alle Konstanten gehen per
                JSON.stringify hinein.
             3. Einstellungen liegen in EINEM localStorage-Eintrag. Beim Laden: Standardwerte, darüber nur
                bekannte Felder mit gültigen Werten.
             4. applyAll() setzt data-theme am <html> und am Baustein. Standard heißt: Attribut entfernen.
             5. Der aktuelle Look wird für die Anzeige aus dem DOM gelesen, nicht aus dem Speicher.
  Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/themes.ts, app/layout.tsx;
             AoeGrinder: src/ui/flavors/index.ts, src/ui/uiSettings.ts
  Braucht:   nichts; Seite: themes-per-data-attribut.html, Farben: themes-per-data-attribut.css
  Starten:   npx tsc --target es2022 --module es2022 themes-per-data-attribut.ts
             dann themes-per-data-attribut.html im Browser öffnen
  Geprüft:   ja, am 2026-11-16: tsc --strict, dann mit Playwright (headless Chromium): Look gewechselt,
             Baustein gemischt, neu geladen (Attribut steht vor dem ersten <body>-Element), Speicher mit
             unbekannten Feldern und fremden Werten vorbelegt; keine Konsolenfehler
*/

// ---------- 1. Die Looks ----------
// Nur Kennung und Name. Wie ein Look aussieht, steht im CSS; diese Liste sagt, was zur Auswahl steht.
const THEMES = [
  { id: 'slate', name: 'Schiefer' },
  { id: 'night', name: 'Nacht' },
  { id: 'signal', name: 'Signal' },
] as const

type ThemeId = (typeof THEMES)[number]['id']

const THEME_ATTR = 'data-theme'
const STORAGE_KEY = 'demo.ui.v1' // Versionsnummer im Namen: ein Umbau des Formats bekommt einen neuen Schlüssel
const DEFAULT_THEME: ThemeId = 'slate' // = der CSS-Zustand ohne Attribut

// Der Wert kommt aus dem Speicher des Besuchers (alte Version, anderer Tab, von Hand geändert). Bevor er
// als Attribut ins Dokument geht, muss er in der Liste stehen.
function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value)
}

// ---------- 2. Text für das Inline-Script im <head> ----------
// Das Script läuft vor allem anderen und kann nichts importieren; es braucht Schlüssel, Attributname und
// die erlaubten Kennungen als Literale. JSON.stringify macht aus jedem Wert ein gültiges JS-Literal, auch
// wenn später ein Anführungszeichen oder </script> in einem Namen auftaucht.
// Mit einem Server (siehe .tsx) setzt man das Ergebnis direkt ins HTML. Auf einer statischen Seite steht
// es von Hand im <head>; die Prüfung am Dateiende meldet, wenn beide auseinanderlaufen.
function buildInitScript(): string {
  const ids = THEMES.map((theme) => theme.id)
  return (
    `try{var s=JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)})||'{}'),t=s&&s.theme;` +
    `if(t!==${JSON.stringify(DEFAULT_THEME)}&&${JSON.stringify(ids)}.indexOf(t)>-1)` +
    `document.documentElement.setAttribute(${JSON.stringify(THEME_ATTR)},t)}catch(e){}`
  )
}

// ---------- 3. Einstellungen in einem Eintrag ----------
// 'page' beim Baustein heißt: kein eigener Look, er folgt der Seite.
const DEFAULTS = {
  theme: DEFAULT_THEME as ThemeId,
  widget: 'page' as ThemeId | 'page',
}
type Settings = typeof DEFAULTS

// Nur bekannte Felder mit gültigen Werten übernehmen. Felder aus alten Versionen fallen dabei weg und
// werden beim nächsten Speichern auch aus dem Speicher entfernt; so wächst der Eintrag nicht über Jahre.
function clean(raw: unknown): Partial<Settings> {
  if (typeof raw !== 'object' || raw === null) return {}
  const source = raw as Record<string, unknown>
  const out: Partial<Settings> = {}
  if (isThemeId(source.theme)) out.theme = source.theme
  if (source.widget === 'page' || isThemeId(source.widget)) out.widget = source.widget
  return out
}

function load(): Settings {
  try {
    // Standardwerte zuerst: ein neues Feld hat damit sofort einen Wert, auch bei alten Einträgen
    return { ...DEFAULTS, ...clean(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')) }
  } catch {
    return { ...DEFAULTS } // kaputtes JSON oder gesperrter Speicher
  }
}

function save(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // privater Modus: die Wahl gilt bis zum Neuladen
  }
}

const settings = load()

// ---------- 4. Anwenden ----------
const root = document.documentElement
const widget = document.getElementById('widget')

function applyAll(): void {
  // Seite: Standard = Attribut weg. So gibt es genau einen Zustand „Standard“, und das CSS braucht für ihn
  // keinen Attribut-Selektor am <html>.
  if (settings.theme === DEFAULT_THEME) root.removeAttribute(THEME_ATTR)
  else root.setAttribute(THEME_ATTR, settings.theme)

  // Baustein: hier wird auch der Standard ausdrücklich gesetzt. In einer „Nacht“-Seite ist „Schiefer“
  // am Baustein eine echte Abweichung, kein Weglassen.
  if (widget) {
    if (settings.widget === 'page') widget.removeAttribute(THEME_ATTR)
    else widget.setAttribute(THEME_ATTR, settings.widget)
  }
}

// ---------- 5. Bedienung ----------
function currentTheme(): ThemeId {
  // Das DOM ist maßgeblich: das Inline-Script war vor diesem Skript dran und hat entschieden, was gilt
  const value = root.getAttribute(THEME_ATTR)
  return isThemeId(value) ? value : DEFAULT_THEME
}

const picker = document.getElementById('page-themes')
const widgetSelect = document.getElementById('widget-theme') as HTMLSelectElement | null

function render(): void {
  const active = currentTheme()
  picker?.querySelectorAll('button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.theme === active))
  })
  if (widgetSelect) widgetSelect.value = settings.widget
}

for (const theme of THEMES) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = theme.name
  button.dataset.theme = theme.id
  button.addEventListener('click', () => {
    settings.theme = theme.id
    save(settings)
    applyAll()
    render()
  })
  picker?.append(button)

  widgetSelect?.append(new Option(theme.name, theme.id))
}

widgetSelect?.addEventListener('change', () => {
  const value = widgetSelect.value
  settings.widget = isThemeId(value) ? value : 'page'
  save(settings)
  applyAll()
  render()
})

applyAll()
render()

// Wächter gegen Auseinanderlaufen: steht im <head> etwas anderes als das, was die Konstanten ergeben,
// stellt das Inline-Script einen Look vielleicht nicht mehr her (z. B. nach einem neuen Listeneintrag).
const inline = document.getElementById('theme-init')
if (inline && inline.textContent?.trim() !== buildInitScript()) {
  console.error('Inline-Script im <head> passt nicht zu den Konstanten. Soll sein:\n' + buildInitScript())
}

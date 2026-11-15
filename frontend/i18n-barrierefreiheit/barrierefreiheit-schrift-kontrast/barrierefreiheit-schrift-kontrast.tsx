/*
 * Schriftgröße, hoher Kontrast und Leichte Sprache als Nutzereinstellung (React + zustand)
 *
 * Wozu:      Die Einstellungen liegen am Profil im Backend. Die App braucht sie an zwei Stellen: einmal
 *            ganz außen (anwenden) und auf der Einstellungsseite (ändern). Ein kleiner Store verbindet beide.
 * Ablauf:    1. Beim Start schreibt der Profil-Abruf die Werte über `applySettings()` in den Store.
 *            2. `<AccessibilityRoot>` überträgt den Store auf Attribute am <html>-Element; das CSS
 *               (barrierefreiheit-schrift-kontrast.css) reagiert darauf.
 *            3. Die Einstellungsseite ändert sofort (optimistisch), speichert im Hintergrund und nimmt
 *               die Änderung zurück, wenn das Speichern scheitert.
 *            4. „Leichte Sprache“ schaltet die UI-Sprache auf `de_easy` und merkt sich die vorherige.
 * Herkunft:  YourBrand: frontend/lib/store/accessibilityStore.ts, frontend/app/(app)/layout.tsx,
 *            frontend/hooks/useBootstrap.ts, frontend/app/(app)/settings/page.tsx
 * Braucht:   react 19, react-dom 19, zustand 5; esbuild zum Bauen; die CSS-Datei aus diesem Ordner.
 * Starten:   npx esbuild barrierefreiheit-schrift-kontrast.tsx --bundle --outfile=app.js
 *            Seite: <link rel="stylesheet" href="barrierefreiheit-schrift-kontrast.css">
 *                   <div id="root"></div><script src="app.js"></script>
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle + Playwright/Chromium: Klick „Sehr groß“ → Fließtext
 *            20 px und data-text-size="xl" am <html>; Kontrast-Knopf setzt data-contrast="high";
 *            ein absichtlich scheiternder Speicherversuch stellt den alten Wert wieder her; keine
 *            Konsolenfehler. Zusätzlich tsc --noEmit --strict.
 */
import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'

type TextSize = 'normal' | 'large' | 'xl'
type UiLang = 'de' | 'en' | 'de_easy'

// So liefert das Backend das Profil (Feldnamen wie in der Datenbank).
type ProfileSettings = { font_size: TextSize; high_contrast: boolean; lang_simple: boolean }

type AccessibilityState = {
  textSize: TextSize
  highContrast: boolean
  /** Nimmt bewusst `unknown`: Das Profil kommt vom Server, und ein unerwarteter Wert soll auf den
   *  Normalfall fallen statt die Oberfläche zu zerlegen. */
  applySettings: (profile: { font_size?: unknown; high_contrast?: unknown }) => void
}

export const useAccessibilityStore = create<AccessibilityState>()((set) => ({
  textSize: 'normal',
  highContrast: false,
  applySettings: ({ font_size, high_contrast }) =>
    set({
      textSize: font_size === 'large' || font_size === 'xl' ? font_size : 'normal',
      highContrast: high_contrast === true,
    }),
}))

/**
 * Einmal im äußersten Layout einhängen. Schreibt an <html>, nicht an ein eigenes <div>:
 * `rem` bezieht sich immer auf <html>, und Dialoge, die per Portal direkt in <body> landen,
 * lägen außerhalb eines Wrapper-Elements und bekämen die Einstellung nicht mit.
 */
export function AccessibilityRoot({ children }: { children: React.ReactNode }) {
  const textSize = useAccessibilityStore((s) => s.textSize)
  const highContrast = useAccessibilityStore((s) => s.highContrast)

  useEffect(() => {
    const root = document.documentElement
    if (textSize === 'normal') delete root.dataset.textSize
    else root.dataset.textSize = textSize
    if (highContrast) root.dataset.contrast = 'high'
    else delete root.dataset.contrast
  }, [textSize, highContrast])

  return <>{children}</>
}

// Platzhalter für `PUT /profile/me`. Der Server antwortet mit dem gespeicherten Profil.
// In der Demo scheitert das Speichern, wenn die Adresse `?fail` enthält.
async function saveProfile(profile: ProfileSettings): Promise<ProfileSettings> {
  await new Promise((resolve) => setTimeout(resolve, 150))
  if (location.search.includes('fail')) throw new Error('Speichern fehlgeschlagen')
  return profile
}

const SIZES: { value: TextSize; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Groß' },
  { value: 'xl', label: 'Sehr groß' },
]

export function AccessibilitySettings({ initial }: { initial: ProfileSettings }) {
  const [profile, setProfile] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [uiLang, setUiLang] = useState<UiLang>(initial.lang_simple ? 'de_easy' : 'de')
  // Ein Ref, kein State: Der Wert wird nur beim Ausschalten gebraucht und soll kein Neuzeichnen auslösen.
  const previousLang = useRef<Exclude<UiLang, 'de_easy'>>('de')

  async function save(patch: Partial<ProfileSettings>) {
    if (saving) return
    const before = profile
    const next = { ...profile, ...patch }
    // Optimistisch: sofort anzeigen und anwenden. Gerade bei der Schriftgröße will man die Wirkung
    // sehen, während man klickt, nicht nach einer Sekunde Wartezeit.
    setProfile(next)
    useAccessibilityStore.getState().applySettings(next)
    setSaving(true)
    try {
      const stored = await saveProfile(next)
      setProfile(stored)
      useAccessibilityStore.getState().applySettings(stored)
    } catch {
      // Zurücknehmen, sonst zeigt die Seite etwas an, das nach dem nächsten Laden wieder weg ist.
      setProfile(before)
      useAccessibilityStore.getState().applySettings(before)
    } finally {
      setSaving(false)
    }
  }

  function toggleEasyLanguage(on: boolean) {
    if (on) {
      if (uiLang !== 'de_easy') previousLang.current = uiLang
      setUiLang('de_easy')
    } else {
      setUiLang(previousLang.current)
    }
    void save({ lang_simple: on })
  }

  // Screenreader lesen nach dem `lang`-Attribut vor. Leichte Sprache ist Deutsch.
  useEffect(() => {
    document.documentElement.lang = uiLang === 'en' ? 'en' : 'de'
  }, [uiLang])

  return (
    <main>
      <h1>Darstellung</h1>

      <p id="size-label">Schriftgröße</p>
      <div className="segmented" role="group" aria-labelledby="size-label">
        {SIZES.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            disabled={saving}
            // aria-pressed macht aus dem Knopf einen Umschaltknopf; das CSS färbt nach demselben Attribut.
            aria-pressed={profile.font_size === value}
            onClick={() => profile.font_size !== value && void save({ font_size: value })}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="row">
        <button
          type="button"
          disabled={saving}
          aria-pressed={profile.high_contrast}
          onClick={() => void save({ high_contrast: !profile.high_contrast })}
        >
          Hoher Kontrast
        </button>
        <button
          type="button"
          disabled={saving}
          aria-pressed={profile.lang_simple}
          onClick={() => toggleEasyLanguage(!profile.lang_simple)}
        >
          Leichte Sprache
        </button>
        <label>
          Sprache{' '}
          <select value={uiLang} onChange={(e) => setUiLang(e.target.value as UiLang)}>
            <option value="de">Deutsch</option>
            <option value="en">English</option>
            <option value="de_easy">Leichte Sprache</option>
          </select>
        </label>
      </div>

      {/* Die Vorschau braucht keine eigene Logik: Sie steht unter <html> und wächst einfach mit. */}
      <section className="preview" aria-labelledby="preview-title">
        <h2 id="preview-title">Vorschau</h2>
        <p data-testid="preview-text">
          {uiLang === 'de_easy'
            ? 'Das ist ein Beispiel. So sieht der Text aus.'
            : uiLang === 'en'
              ? 'This is how text looks with your settings.'
              : 'Hier siehst du, wie Texte mit deinen Einstellungen aussehen.'}
        </p>
        <small>Kleingedrucktes bleibt kleiner als der Fließtext.</small>
      </section>
    </main>
  )
}

// Demo: Das „Profil“ kommt hier fest aus dem Code, in der App aus dem Profil-Abruf beim Start.
if (typeof document !== 'undefined') {
  const profile: ProfileSettings = { font_size: 'normal', high_contrast: false, lang_simple: false }
  useAccessibilityStore.getState().applySettings(profile)
  createRoot(document.getElementById('root')!).render(
    <AccessibilityRoot>
      <AccessibilitySettings initial={profile} />
    </AccessibilityRoot>,
  )
}

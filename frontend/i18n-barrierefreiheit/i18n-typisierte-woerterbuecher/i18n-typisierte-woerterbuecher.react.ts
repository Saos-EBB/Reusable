/*
 * i18n ohne Bibliothek: typisierte Wörterbücher je Sprache, Sprache im persistierten Store (React)
 *
 * Wozu:      Übersetzungen als gewöhnliche TS-Objekte. Ein gemeinsamer Typ erzwingt, dass jede Sprache jeden
 *            Schlüssel hat; benutzt wird `t.nav.home` mit Autovervollständigung statt `t('nav.home')` mit
 *            Zeichenketten, die sich vertippen lassen.
 * Ablauf:    1. `Translations` beschreibt die Form (Abschnitte → Schlüssel → string).
 *            2. Jede Sprache ist ein Objekt dieses Typs. Fehlt ein Schlüssel, baut das Projekt nicht.
 *            3. Die gewählte Sprache liegt in einem zustand-Store mit `persist` (localStorage).
 *            4. `useTranslation()` liest die Sprache aus dem Store und gibt das passende Objekt zurück.
 *            5. Unfertige Sprachen sind `DeepPartial` und werden mit Deutsch aufgefüllt.
 *            6. Der Server schickt für Benachrichtigungen nur Schlüssel + Variablen; `resolveServerText()`
 *               macht daraus Text in der Sprache des Lesers.
 * Herkunft:  YourBrand: frontend/lib/i18n/index.ts, types.ts, de.ts, frontend/lib/store/languageStore.ts,
 *            frontend/lib/notification-resolver.ts, frontend/config/translations.ts (`DeepPartial`);
 *            eigenes Projekt (privat): frontend/lib/i18n/ (kleine Fassung mit de/en)
 * Braucht:   react 19, zustand 5; für die Demo react-dom 19 (Server-Rendering in Node).
 * Starten:   npm i react react-dom zustand && node i18n-typisierte-woerterbuecher.react.ts
 * Geprüft:   ja, am 2026-11-15 mit `node i18n-typisierte-woerterbuecher.react.ts` (Node 22.23; der Hook läuft
 *            einmal über renderToString, der Sprachwechsel im Browser wurde nicht gerendert) und tsc --noEmit --strict (prüft auch die @ts-expect-error-Zeile)
 */
import { createElement } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

// --- 1. Die Form. Im Projekt eine eigene Datei `types.ts`. -------------------------------------------
export interface Translations {
  nav: { home: string; settings: string }
  inbox: { newMessage: string; requestAccepted: string }
}

// --- 2. Die Sprachen. Im Projekt je eine Datei (`de.ts`, `en.ts`, …). --------------------------------
const de: Translations = {
  nav: { home: 'Startseite', settings: 'Einstellungen' },
  inbox: { newMessage: '{name} hat dir geschrieben.', requestAccepted: '{name} hat deine Anfrage angenommen.' },
}
const en: Translations = {
  nav: { home: 'Home', settings: 'Settings' },
  inbox: { newMessage: '{name} sent you a message.', requestAccepted: '{name} accepted your request.' },
}
// Sondersprachen sind einfach weitere Wörterbücher. Leichte Sprache: kurze Sätze, eigene Texte.
const deEasy: Translations = {
  nav: { home: 'Anfang', settings: 'Einstellungen' },
  inbox: { newMessage: '{name} hat dir geschrieben.', requestAccepted: '{name} sagt Ja zu deiner Anfrage.' },
}

// Der Nutzen des Typs: Ein neuer Schlüssel in `Translations` macht jede Sprache rot, in der er fehlt.
// @ts-expect-error  Property 'settings' is missing
const broken: Translations = { nav: { home: 'Inicio' }, inbox: de.inbox }
void broken

// --- 5. Unfertige Sprachen ---------------------------------------------------------------------------
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }

// Fehlendes aus Deutsch auffüllen. Wichtig: Das Ergebnis ist wieder ein vollständiges `Translations`,
// sonst würde `t.nav.home` bei einem fehlenden Abschnitt zur Laufzeit abstürzen.
function withFallback(partial: DeepPartial<Translations>, base: Translations): Translations {
  const result = structuredClone(base) as unknown as Record<string, Record<string, string>>
  for (const [section, texts] of Object.entries(partial)) Object.assign(result[section]!, texts)
  return result as unknown as Translations
}
// Sobald die Sprache fertig sein soll: Typ auf `Translations` ändern, der Compiler listet die Lücken.
const frDraft: DeepPartial<Translations> = { nav: { home: 'Accueil' } }

const translations = { de, en, de_easy: deEasy, fr: withFallback(frDraft, de) } satisfies Record<string, Translations>
export type UiLang = keyof typeof translations

// --- 3. Sprache im Store -----------------------------------------------------------------------------
// Auf dem Server (und in Node) gibt es kein localStorage; dort reicht ein Speicher im Arbeitsspeicher.
const memory = new Map<string, string>()
const memoryStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
}

export const useLanguageStore = create<{ uiLang: UiLang; setUiLang: (lang: UiLang) => void }>()(
  persist((set) => ({ uiLang: 'de', setUiLang: (uiLang) => set({ uiLang }) }), {
    name: 'ui-language',
    storage: createJSONStorage(() => globalThis.localStorage ?? memoryStorage),
  }),
)

// Screenreader lesen nach dem `lang`-Attribut vor; es muss dem Text folgen. Ein Abo am Store deckt
// jeden Wechsel ab, egal von wo er ausgelöst wird.
useLanguageStore.subscribe(({ uiLang }) => {
  if (typeof document !== 'undefined') document.documentElement.lang = uiLang === 'de_easy' ? 'de' : uiLang
})

// --- 4. Der Hook -------------------------------------------------------------------------------------
export function translationsFor(lang: UiLang): Translations {
  // `?? de`: Im localStorage kann ein Wert stehen, den es nicht mehr gibt (Sprache entfernt).
  return translations[lang] ?? de
}

export function useTranslation(): { t: Translations; locale: UiLang } {
  const uiLang = useLanguageStore((s) => s.uiLang)
  return { t: translationsFor(uiLang), locale: uiLang }
}
// Grenzen: (a) Beim Server-Rendering liefert der Store-Hook immer den Startwert ('de'): Der Server kennt
// das localStorage des Besuchers nicht. Wer Englisch gewählt hat, sieht nach dem Laden kurz Deutsch.
// Soll das nicht sein, muss die Sprache in ein Cookie oder in die URL. (b) Server Components können keinen Hook benutzen. Sie importieren ein Wörterbuch direkt
// (`import { de } from './de'`) und sind damit einsprachig. (c) Alle Sprachen stecken im Bundle.
// Bei wenigen Sprachen und kurzen Texten ist das billiger als Nachladen; bei vielen nicht.

// --- 6. Texte, die der Server als Schlüssel schickt ---------------------------------------------------
function interpolate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match))
}

/**
 * Benachrichtigungen entstehen auf dem Server, gelesen werden sie in der Sprache des Empfängers.
 * Deshalb speichert der Server `content: 'inbox.newMessage'` und `content_vars: { name }`.
 * Alte Einträge ohne `content_vars` enthalten fertigen Text und werden unverändert angezeigt.
 */
export function resolveServerText(
  note: { content: string; content_vars?: Record<string, unknown> | null },
  t: Translations,
): string {
  if (note.content_vars == null) return note.content
  const [section, key] = note.content.split('.')
  const template = (t as unknown as Record<string, Record<string, string> | undefined>)[section ?? '']?.[key ?? '']
  return template ? interpolate(template, note.content_vars) : note.content
}

// Beispiel-Komponente ohne JSX, damit die Datei eine .ts bleiben kann.
export function HomeLink() {
  const { t } = useTranslation()
  return createElement('a', { href: '/' }, t.nav.home)
}

// ---------------------------------------------------------------------------------------------------
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const { renderToString } = await import('react-dom/server')
  const current = () => translationsFor(useLanguageStore.getState().uiLang)

  assert.equal(renderToString(createElement(HomeLink)), '<a href="/">Startseite</a>')
  useLanguageStore.getState().setUiLang('en')
  assert.equal(current().nav.home, 'Home')
  assert.match(memory.get('ui-language') ?? '', /"uiLang":"en"/, 'Wahl wird gespeichert')
  // Grenze (a) von oben: Auf dem Server bleibt der Hook beim Startwert.
  assert.equal(renderToString(createElement(HomeLink)), '<a href="/">Startseite</a>')

  useLanguageStore.getState().setUiLang('fr')
  assert.equal(current().nav.home, 'Accueil')
  assert.equal(translations.fr.nav.settings, 'Einstellungen', 'Lücke aus Deutsch gefüllt')

  const note = { content: 'inbox.requestAccepted', content_vars: { name: 'Ada' } }
  assert.equal(resolveServerText(note, en), 'Ada accepted your request.')
  assert.equal(resolveServerText(note, deEasy), 'Ada sagt Ja zu deiner Anfrage.')
  assert.equal(resolveServerText({ content: 'Alter Fließtext' }, en), 'Alter Fließtext')
  assert.equal(resolveServerText({ content: 'gibt.esnicht', content_vars: {} }, en), 'gibt.esnicht')

  console.log('ok: typisierte Wörterbücher, Store, Fallback, Server-Schlüssel')
}

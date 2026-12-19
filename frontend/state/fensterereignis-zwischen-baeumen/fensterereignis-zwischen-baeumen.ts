/*
 * Signal zwischen zwei Teilen einer Seite ohne gemeinsamen Zustand: Fensterereignis (ohne Framework)
 *
 * Wozu:      Ein Knopf im Seitenkopf soll etwas in einem weit entfernten Bereich auslösen (Animation starten,
 *            Canvas neu einfärben). Beide Teile kennen sich nicht und sollen sich auch nicht importieren.
 *            Das Fenster dient als Bus: einer feuert ein benanntes Ereignis, wer mag, hört zu.
 * Ablauf:    1. Der Ereignisname (und der Typ seiner Nutzlast) steht in einer eigenen Stelle, die Sender UND
 *               Empfänger importieren. Keiner der beiden hängt vom anderen ab.
 *            2. Sender: dispatchSignal(NAME, detail).
 *            3. Empfänger: const off = onSignal(NAME, handler); beim Abbau off() aufrufen.
 * Herkunft:  eigenes Projekt (privat): frontend/b2b-cv/lib/site/crossTreeSignal.ts, lib/site/doomEvent.ts, lib/site/themeEvent.ts
 * Braucht:   nichts (EventTarget/CustomEvent gibt es im Browser und in Node 22)
 * Starten:   node fensterereignis-zwischen-baeumen.ts
 * Geprüft:   ja, am 2026-11-15 mit node fensterereignis-zwischen-baeumen.ts und tsc --noEmit --strict
 */
import assert from 'node:assert/strict' // nur für die Demo am Dateiende

// --- "signals.ts": die einzige Stelle, die beide Seiten kennen -------------------------------------
// Die Tabelle bindet Name und Nutzlast aneinander. Ein Tippfehler im Namen oder eine falsche Nutzlast
// fällt so beim Übersetzen auf, nicht erst, wenn im Browser "einfach nichts passiert".
export interface SignalMap {
  'app:intro-start': undefined
  'app:theme-change': { theme: 'dark' | 'light' }
}

// Im Browser ist das Fenster der Bus. Unter Node (Test) gibt es kein window, dort ein eigenes Ziel.
const bus: EventTarget = typeof window !== 'undefined' ? window : new EventTarget()

export function dispatchSignal<K extends keyof SignalMap>(
  name: K,
  ...detail: SignalMap[K] extends undefined ? [] : [SignalMap[K]]
): void {
  // Ohne Empfänger passiert nichts, auch kein Fehler. Das ist gewollt: der Sender darf auf Seiten
  // stehen, auf denen es den Empfänger nicht gibt.
  bus.dispatchEvent(new CustomEvent(name, { detail: detail[0] }))
}

/** Gibt die Abmelde-Funktion zurück. Sie MUSS beim Abbau laufen, sonst hält das Fenster den Handler fest. */
export function onSignal<K extends keyof SignalMap>(name: K, handler: (detail: SignalMap[K]) => void): () => void {
  // Der Wrapper wird einmal gebaut und für add UND remove benutzt. removeEventListener mit einer
  // neu gebauten Funktion entfernt nichts.
  const listener = (event: Event) => handler((event as CustomEvent<SignalMap[K]>).detail)
  bus.addEventListener(name, listener)
  return () => bus.removeEventListener(name, listener)
}

/*
 * Warum nicht ...
 *  - URL-Hash (#intro)? Beim zweiten Klick ändert er sich nicht, also kein hashchange; und er muss wieder weg.
 *  - gemeinsamer Store? Geht, zieht aber Zustand nach oben, obwohl es nur ein "jetzt!" ist. Ein Signal hat
 *    kein Gedächtnis: wer später dazukommt, erfährt nichts. Für Dinge, die man später abfragen will
 *    (aktuelles Theme), braucht es zusätzlich eine Quelle der Wahrheit (CSS-Klasse, Store).
 *  - Typischer Empfänger für 'theme-change': ein Canvas, das CSS-Variablen einmal in Zahlen umgerechnet hat
 *    und vom Wechsel sonst nichts merkt.
 */

// ---------- Demo ----------
if (import.meta.main) {
  const log: string[] = []

  dispatchSignal('app:intro-start') // noch niemand da: kein Fehler

  const offIntro = onSignal('app:intro-start', () => log.push('intro'))
  const offTheme = onSignal('app:theme-change', ({ theme }) => log.push(`theme:${theme}`))

  dispatchSignal('app:intro-start')
  dispatchSignal('app:intro-start') // zweiter Klick kommt auch an
  dispatchSignal('app:theme-change', { theme: 'light' })
  offIntro()
  dispatchSignal('app:intro-start') // abgemeldet
  offTheme()

  assert.deepEqual(log, ['intro', 'intro', 'theme:light'])
  console.log('ok:', log.join(', '))
}

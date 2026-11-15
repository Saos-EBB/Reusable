/*
 * Vorlese-Knopf mit der Sprachausgabe des Browsers (React)
 *
 * Wozu:      Ein Knopf neben einem Text liest ihn mit `speechSynthesis` vor und wird währenddessen zum
 *            Stopp-Knopf. Ohne Unterstützung im Browser (und beim Server-Rendering) rendert er nichts.
 * Ablauf:    1. Unterstützung über useSyncExternalStore abfragen (Server: false, Browser: echter Wert).
 *            2. Klick: cancel(), Äußerung mit Sprache und Tempo anlegen, speak().
 *            3. onend/onerror setzen `speaking` zurück.
 *            4. Unmount während des Sprechens bricht ab.
 * Herkunft:  YourBrand: frontend/components/assist/ReadAloud.tsx
 * Braucht:   react (geprüft mit 19.2).
 * Starten:   In ein React-Projekt legen und <Demo /> rendern.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright, Attrappe für speechSynthesis): Start, Stopp, Wechsel zwischen zwei Knöpfen,
 *            Abbruch beim Unmount. Echte Tonausgabe nicht geprüft.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

const VOICE_LANG: Record<string, string> = { de: 'de-DE', de_easy: 'de-DE', en: 'en-GB', fr: 'fr-FR' }

const subscribeNever = () => () => {} // die Unterstützung ändert sich zur Laufzeit nicht

export function ReadAloud({ text, locale = 'de' }: { text: string; locale?: string }) {
  const [speaking, setSpeaking] = useState(false)
  // Die Äußerung, die dieser Knopf zuletzt gestartet hat. Ref, weil sie nichts an der Anzeige ändert.
  const current = useRef<SpeechSynthesisUtterance | null>(null)

  // `'speechSynthesis' in window` direkt im Rendern ginge auf dem Server nicht (kein window), und ein
  // useState + useEffect ergäbe beim Hydrieren abweichendes HTML. useSyncExternalStore kennt genau diesen
  // Fall: dritter Parameter = Wert auf dem Server und beim Hydrieren.
  const supported = useSyncExternalStore(
    subscribeNever,
    () => 'speechSynthesis' in window,
    () => false,
  )

  // Beim Unmount abbrechen, sonst spricht der Browser weiter, obwohl der Knopf weg ist.
  useEffect(
    () => () => {
      if (current.current) window.speechSynthesis.cancel()
    },
    [],
  )

  if (!supported) return null

  function toggle() {
    const synth = window.speechSynthesis
    // Immer erst abbrechen: speak() reiht sonst hinten an, auch hinter die Ausgabe eines anderen Knopfes.
    synth.cancel()
    if (speaking) {
      current.current = null
      setSpeaking(false)
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = VOICE_LANG[locale] ?? 'de-DE'
    utterance.rate = 0.9
    const finished = () => {
      // Feuert auch, wenn ein anderer Knopf mit cancel() unterbricht: So springt dieser Knopf zurück.
      // Der Vergleich schützt davor, dass eine alte Äußerung den Zustand einer neuen zurücksetzt.
      if (current.current !== utterance) return
      current.current = null
      setSpeaking(false)
    }
    utterance.onend = finished
    utterance.onerror = finished
    current.current = utterance
    synth.speak(utterance)
    setSpeaking(true)
  }

  return (
    <button type="button" className="read-aloud" onClick={toggle} aria-pressed={speaking}>
      {speaking ? 'Stopp' : 'Vorlesen'}
    </button>
  )
}

export function Demo() {
  const [showSecond, setShowSecond] = useState(true)
  return (
    <div>
      <p>Hier kannst du dein Profil ausfüllen.</p>
      <ReadAloud text="Hier kannst du dein Profil ausfüllen." locale="de_easy" />
      {showSecond && <ReadAloud text="Press the question mark if you need help." locale="en" />}
      <button type="button" id="remove" onClick={() => setShowSecond(false)}>
        Zweiten Knopf entfernen
      </button>
    </div>
  )
}

/*
 * Vorlese-Knopf mit der Sprachausgabe des Browsers (Web Speech API), ohne Framework
 *
 * Wozu:      Texte vorlesen lassen, ohne Dienst und ohne Audiodateien: Der Browser bringt mit
 *            `speechSynthesis` eine Sprachausgabe mit. Ein Knopf startet sie und wird währenddessen
 *            zum Stopp-Knopf. Hilft Menschen, die schlecht lesen können oder die Sprache erst lernen.
 * Ablauf:    1. Prüfen, ob der Browser die Sprachausgabe kennt; nur dann den Knopf einblenden.
 *            2. Klick: laufende Ausgabe abbrechen, neue Äußerung mit Sprache und Tempo anlegen, sprechen.
 *            3. `onend` und `onerror` stellen den Knopf zurück.
 *            4. Klick während des Sprechens bricht ab. Beim Verlassen der Seite ebenfalls abbrechen.
 * Herkunft:  YourBrand: frontend/components/assist/ReadAloud.tsx (eingesetzt in HelpButton.tsx, QuickReplies.tsx)
 * Braucht:   nichts (Browser mit Web Speech API; die Stimmen stellt das Betriebssystem).
 * Starten:   npx tsc --target es2022 --module es2022 vorlesen-web-speech.ts
 *            python3 -m http.server 8080   # http://localhost:8080/vorlesen-web-speech.html
 *            (die erzeugte .js danach wieder löschen)
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless). Headless hat keine
 *            Stimmen, deshalb lief die Prüfung mit einer Attrappe für speechSynthesis: Knopf erscheint,
 *            cancel() vor speak(), Sprache und Tempo stimmen, Knopf springt bei Ende und Abbruch zurück.
 *            Echte Tonausgabe wurde nicht geprüft.
 */

// UI-Sprache -> Sprachkennung für die Stimme. Eigene Sprachvarianten der App (Leichte Sprache) brauchen
// einen Eintrag, weil der Browser nur echte Kennungen wie de-DE versteht.
const VOICE_LANG: Record<string, string> = {
  de: 'de-DE',
  de_easy: 'de-DE',
  en: 'en-GB',
  fr: 'fr-FR',
}

export const speechSupported = (): boolean => typeof window !== 'undefined' && 'speechSynthesis' in window

// Die Sprachausgabe gibt es pro Seite nur einmal. Deshalb merkt sich das Modul, welcher Knopf gerade
// spricht, und stellt ihn zurück, wenn ein anderer Knopf übernimmt.
let active: { utterance: SpeechSynthesisUtterance; reset: () => void } | null = null

export function stopSpeaking(): void {
  window.speechSynthesis.cancel()
  active?.reset()
  active = null
}

/**
 * Macht aus `button` einen Vorlese-Knopf. `getText` und `getLocale` werden erst beim Klick gefragt,
 * damit geänderter Text und eine umgestellte Sprache gelten.
 */
export function attachReadAloud(button: HTMLButtonElement, getText: () => string, getLocale: () => string): void {
  if (!speechSupported()) return // der Knopf bleibt `hidden`: nichts anbieten, was nicht geht
  const idleLabel = button.textContent ?? 'Vorlesen'
  button.hidden = false

  function setSpeaking(speaking: boolean): void {
    // aria-pressed sagt Screenreadern „Umschalter, gerade an“. Das CSS hängt am selben Attribut.
    button.setAttribute('aria-pressed', String(speaking))
    button.textContent = speaking ? 'Stopp' : idleLabel
  }
  setSpeaking(false)

  button.addEventListener('click', () => {
    const wasMine = active !== null && button.getAttribute('aria-pressed') === 'true'
    // Immer zuerst abbrechen: speak() bricht nichts ab, sondern reiht die neue Äußerung hinten an.
    stopSpeaking()
    if (wasMine) return // zweiter Klick auf denselben Knopf heißt nur: Stopp

    const utterance = new SpeechSynthesisUtterance(getText())
    utterance.lang = VOICE_LANG[getLocale()] ?? 'de-DE' // ohne lang nimmt der Browser die Systemsprache
    utterance.rate = 0.9 // etwas langsamer als normal (1), besser verständlich
    const finished = () => {
      // Nur zurückstellen, wenn diese Äußerung noch die aktuelle ist. Nach cancel() feuert die alte
      // Äußerung je nach Browser noch `end` oder `error` und würde sonst den neuen Zustand überschreiben.
      if (active?.utterance !== utterance) return
      active = null
      setSpeaking(false)
    }
    utterance.onend = finished
    utterance.onerror = finished // z. B. keine Stimme für die Sprache installiert
    active = { utterance, reset: () => setSpeaking(false) }
    setSpeaking(true)
    window.speechSynthesis.speak(utterance)
  })
}

// Die Sprachausgabe gehört dem Browser, nicht der Seite: Ohne das spricht sie beim Wechsel auf eine
// andere Seite einfach weiter.
if (speechSupported()) window.addEventListener('pagehide', () => window.speechSynthesis.cancel())

// ---------------------------------------------------------------------------------------------
// Verdrahtung mit der HTML-Seite: Jeder Knopf mit data-read-aloud="<Selektor>" liest das Ziel vor.
// ---------------------------------------------------------------------------------------------
if (typeof document !== 'undefined') {
  const locale = document.querySelector<HTMLSelectElement>('#locale')
  document.querySelectorAll<HTMLButtonElement>('button[data-read-aloud]').forEach((button) => {
    const target = document.querySelector<HTMLElement>(button.dataset.readAloud ?? '')
    if (target) attachReadAloud(button, () => target.textContent?.trim() ?? '', () => locale?.value ?? 'de')
  })
}

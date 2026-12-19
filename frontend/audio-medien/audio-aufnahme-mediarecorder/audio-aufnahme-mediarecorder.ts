/*
 * Audio im Browser aufnehmen mit MediaRecorder: Höchstdauer, passender MIME-Typ, Versand als Base64
 *
 * Wozu:      Eine Sprachaufnahme direkt auf der Seite, ohne Plugin: Mikrofon holen, aufnehmen, nach
 *            einer Höchstdauer von selbst stoppen, anhören und als JSON (Base64) an eine kleine
 *            Server-Funktion schicken.
 * Ablauf:    1. `pickMimeType()` fragt den Browser, welches Format er schreiben kann.
 *            2. `record(maxSeconds, onTick)` holt das Mikrofon und startet den Recorder. Zurück kommen
 *               `stop()` und das Promise `done` mit dem fertigen Blob.
 *            3. Beim Stopp werden die Tracks beendet (Mikrofon-Symbol im Tab geht aus).
 *            4. `blobToBase64()` wandelt den Blob für den JSON-Versand.
 * Herkunft:  eigenes Projekt (privat): frontend/src/lib/recorder.ts; eigenes Projekt (privat): web/public/index.html (Aufnahme, Base64)
 * Braucht:   nichts (Browser). getUserMedia gibt es nur auf https oder localhost.
 *            Gegenstück auf dem Server: audio-aufnahme-mediarecorder.mailfunktion.js
 * Starten:   npx tsc --target es2022 --module es2022 audio-aufnahme-mediarecorder.ts
 *            python3 -m http.server 8080   # http://localhost:8080/audio-aufnahme-mediarecorder.html
 *            (Aufnehmen und Anhören geht so; „Senden“ braucht zusätzlich die Server-Funktion unter /api/send.
 *            Die erzeugte .js danach wieder löschen.)
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless mit künstlichem Mikrofon):
 *            Aufnahme stoppt nach der Höchstdauer von selbst, Tracks sind beendet, Vorschau spielbar,
 *            Senden kommt bei der Mail-Funktion (ohne echten Versand) an.
 */

// Reihenfolge = Vorliebe. Chrome und Firefox schreiben WebM/Opus, Safari nur MP4, alte Firefox OGG.
const CANDIDATES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']

/** Erstes Format, das dieser Browser aufnehmen kann. `undefined`: der Browser nimmt seinen Standard. */
export function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  return CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type))
}

export interface Recording {
  stop: () => void
  done: Promise<Blob>
}

/**
 * Wirft, wenn es kein Mikrofon gibt oder der Mensch ablehnt (NotAllowedError, NotFoundError).
 * Der Aufrufer zeigt dann einen Hinweis; ein zweiter Versuch fragt erneut.
 */
export async function record(maxSeconds: number, onTick: (seconds: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  let recorder: MediaRecorder
  try {
    const mimeType = pickMimeType()
    recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
  } catch (error) {
    // Das Mikrofon läuft schon. Ohne diesen Schritt bliebe es an, obwohl nichts aufnimmt.
    stream.getTracks().forEach((track) => track.stop())
    throw error
  }

  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }

  // Zeit über die Uhr messen statt Ticks zu zählen: setInterval läuft in Hintergrund-Tabs gedrosselt.
  const startedAt = Date.now()
  const timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000)
    onTick(Math.min(seconds, maxSeconds))
    if (seconds >= maxSeconds) stop()
  }, 250)

  function stop(): void {
    clearInterval(timer)
    // Ein zweites stop() auf einem beendeten Recorder wirft InvalidStateError.
    if (recorder.state !== 'inactive') recorder.stop()
  }

  const done = new Promise<Blob>((resolve) => {
    // `stop` feuert erst nach dem letzten `dataavailable`: Hier sind alle Stücke da.
    recorder.onstop = () => {
      clearInterval(timer)
      // Tracks beenden, sonst zeigt der Browser weiter „Mikrofon in Benutzung“.
      stream.getTracks().forEach((track) => track.stop())
      // recorder.mimeType ist das, was wirklich geschrieben wurde (z. B. "audio/webm;codecs=opus").
      // Nie fest "audio/webm" annehmen, Safari liefert MP4.
      resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
    }
  })

  recorder.start()
  return { stop, done }
}

/** Blob als Base64 ohne den Vorspann "data:…;base64,". */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// ---------------------------------------------------------------------------------------------
// Verdrahtung mit der HTML-Seite
// ---------------------------------------------------------------------------------------------
const MAX_SECONDS = 15
// Base64 macht aus 3 Bytes 4 Zeichen. Viele Serverless-Plattformen nehmen nur Bodies bis etwa 4,5 MB,
// deshalb vor dem Senden prüfen, statt einen unklaren 413 zu bekommen.
const MAX_BASE64 = 4_000_000

const button = document.querySelector<HTMLButtonElement>('#record')
if (button) {
  const send = document.querySelector<HTMLButtonElement>('#send')!
  const preview = document.querySelector<HTMLAudioElement>('#preview')!
  const message = document.querySelector<HTMLElement>('#message')!
  const word = document.querySelector<HTMLInputElement>('#word')!
  let running: Recording | null = null
  let blob: Blob | null = null

  button.addEventListener('click', async () => {
    if (running) {
      running.stop()
      return
    }
    message.textContent = ''
    button.disabled = true // Doppelklick, während der Browser nach der Erlaubnis fragt
    try {
      running = await record(MAX_SECONDS, (seconds) => (button.textContent = `■ Stopp (${seconds}/${MAX_SECONDS} s)`))
    } catch {
      message.textContent = 'Kein Mikrofon. Bitte im Browser erlauben.'
      return
    } finally {
      button.disabled = false
    }
    button.textContent = `■ Stopp (0/${MAX_SECONDS} s)`
    blob = await running.done
    running = null
    button.textContent = '● Neu aufnehmen'
    // Alte Vorschau-URL freigeben, bevor die neue gesetzt wird.
    if (preview.src) URL.revokeObjectURL(preview.src)
    preview.src = URL.createObjectURL(blob)
    preview.hidden = false
    send.disabled = false
  })

  send.addEventListener('click', async () => {
    if (!blob) return
    const data = await blobToBase64(blob)
    if (data.length > MAX_BASE64) {
      message.textContent = 'Die Aufnahme ist zu groß.'
      return
    }
    send.disabled = true
    message.textContent = 'Wird gesendet …'
    try {
      const response = await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Den Typ mitschicken: Der Server leitet daraus die Dateiendung ab.
        body: JSON.stringify({ word: word.value.trim(), type: blob.type, data }),
      })
      message.textContent = response.ok ? 'Gesendet.' : `Senden fehlgeschlagen (${response.status}).`
    } catch {
      message.textContent = 'Keine Verbindung.'
    }
    send.disabled = false
  })
}

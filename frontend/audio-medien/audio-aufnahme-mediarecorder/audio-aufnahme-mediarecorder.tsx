/*
 * Sprachnachricht aufnehmen mit MediaRecorder als React-Hook, automatischer Stopp nach Höchstdauer
 * (Variante „React-Hook mit automatischem Stopp nach Höchstdauer“)
 *
 * Wozu:      Eine Komponente soll „aufnehmen, Sekunden anzeigen, stoppen, hochladen“ können, ohne sich
 *            um Mikrofon, Timer und Aufräumen zu kümmern. Der Hook kapselt das und räumt auch auf, wenn
 *            die Komponente mitten in der Aufnahme verschwindet.
 * Ablauf:    1. `start()` holt das Mikrofon und startet den Recorder; `seconds` zählt hoch.
 *            2. Bei `maxSeconds` oder `stop()` endet die Aufnahme, die Tracks werden beendet.
 *            3. Der fertige Blob geht an `onDone` (z. B. Upload als FormData).
 *            4. Unmount während der Aufnahme: stoppen, Ergebnis verwerfen.
 * Herkunft:  eigenes Projekt (privat): frontend/src/lib/recorder.ts, src/pages/profile/AudioRecorder.tsx, src/lib/upload.ts
 * Braucht:   react (geprüft mit 19.2). https oder localhost.
 * Starten:   In ein React-Projekt legen und <Demo /> rendern.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright, künstliches Mikrofon): Aufnahme mit 2 s Höchstdauer stoppt von selbst, der Upload
 *            kommt als multipart/form-data beim Testserver an.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

interface Recording {
  stop: () => void
  done: Promise<Blob>
}

// Kern ohne React; ausführlich kommentiert in audio-aufnahme-mediarecorder.ts.
async function record(maxSeconds: number, onTick: (seconds: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const recorder = new MediaRecorder(stream)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => chunks.push(event.data)
  const startedAt = Date.now()
  const timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000)
    onTick(Math.min(seconds, maxSeconds))
    if (seconds >= maxSeconds) stop()
  }, 250)
  function stop() {
    clearInterval(timer)
    if (recorder.state !== 'inactive') recorder.stop()
  }
  const done = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop()) // sonst bleibt das Mikrofon-Symbol an
      resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
    }
  })
  recorder.start()
  return { stop, done }
}

/** `seconds === null` heißt: Es läuft keine Aufnahme. */
export function useRecorder(maxSeconds: number, onDone: (blob: Blob) => void | Promise<void>) {
  const [seconds, setSeconds] = useState<number | null>(null)
  const [error, setError] = useState('')
  // Die Stopp-Funktion gehört nicht in den State: Sie ändert nichts an der Anzeige, und ein Ref
  // ist auch in der Aufräumfunktion noch aktuell.
  const stopRef = useRef<() => void>(() => {})
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true // nötig für StrictMode, der Effekte in der Entwicklung doppelt ausführt
    return () => {
      mounted.current = false
      stopRef.current() // Aufnahme beenden, damit das Mikrofon nicht weiterläuft
    }
  }, [])

  const start = useCallback(async () => {
    setError('')
    try {
      const recording = await record(maxSeconds, (s) => mounted.current && setSeconds(s))
      // Wurde die Komponente entfernt, während der Browser noch nach der Erlaubnis fragte?
      if (!mounted.current) {
        recording.stop()
        return
      }
      stopRef.current = recording.stop
      setSeconds(0)
      const blob = await recording.done
      stopRef.current = () => {}
      if (!mounted.current) return
      setSeconds(null)
      await onDone(blob)
    } catch (err) {
      if (!mounted.current) return
      setSeconds(null)
      // NotAllowedError: abgelehnt. NotFoundError: kein Mikrofon. Alles andere kommt aus onDone (Upload).
      const name = err instanceof DOMException ? err.name : ''
      setError(name === 'NotAllowedError' || name === 'NotFoundError' ? 'Kein Mikrofon verfügbar oder nicht erlaubt.' : 'Speichern fehlgeschlagen.')
    }
  }, [maxSeconds, onDone])

  const stop = useCallback(() => stopRef.current(), [])
  return { seconds, error, start, stop }
}

/** Upload als multipart/form-data. Den Typ bestimmt der Server aus dem Inhalt, nicht aus dem Namen. */
async function uploadAudio(blob: Blob): Promise<void> {
  const form = new FormData()
  // Dritter Parameter = Dateiname. Ohne ihn heißt die Datei "blob", manche Server lehnen das ab.
  // Die Endung zum echten Typ passend wählen (Safari liefert MP4, nicht WebM).
  const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
  form.append('file', blob, `intro.${extension}`)
  // Kein Content-Type-Header: Der Browser setzt ihn samt boundary selbst.
  const response = await fetch('/api/upload', { method: 'POST', body: form })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
}

export function Demo() {
  const MAX_SECONDS = 2
  const [saved, setSaved] = useState(false)
  const onDone = useCallback(async (blob: Blob) => {
    await uploadAudio(blob)
    setSaved(true)
  }, [])
  const { seconds, error, start, stop } = useRecorder(MAX_SECONDS, onDone)

  return (
    <div>
      {seconds === null ? (
        <button type="button" id="record" onClick={() => void start()}>
          Aufnehmen (höchstens {MAX_SECONDS} s)
        </button>
      ) : (
        <button type="button" id="stop" onClick={stop}>
          Stopp · {seconds} s
        </button>
      )}
      {saved && <p id="saved">Gespeichert.</p>}
      <p role="alert">{error}</p>
    </div>
  )
}

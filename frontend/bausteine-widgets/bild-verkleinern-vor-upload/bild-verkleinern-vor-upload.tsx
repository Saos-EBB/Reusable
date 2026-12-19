/*
 * Fotos im Browser verkleinern und hochladen: React-Komponente mit Datei-Feld, Liste und Reihenfolge
 *
 * Wozu:      Eine Foto-Verwaltung (z. B. Produktbilder): mehrere Fotos wählen, jedes wird im Browser
 *            verkleinert und einzeln hochgeladen, das erste Foto ist das Titelbild, die Reihenfolge lässt
 *            sich mit Pfeilen ändern. Jede Änderung wird sofort gespeichert.
 * Ablauf:    1. Verstecktes <input type="file" multiple>, ausgelöst über einen eigenen Knopf.
 *            2. Je Datei: shrinkImage, FormData, POST. Der Server antwortet mit der ganzen neuen Liste.
 *            3. Im finally: busy zurück, Datei-Feld leeren.
 *            4. Verschieben: Ids umsortieren, PUT mit der neuen Reihenfolge, Antwort übernehmen.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/admin/ProductImages.tsx, frontend/lib/images.ts
 * Braucht:   react (geprüft mit 19.2). Server: GET/POST/PUT /api/images, Antwort jeweils die Liste [{id, url}].
 * Starten:   In ein React-Projekt legen und <Demo /> rendern.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright) gegen einen kleinen Testserver: zwei Fotos werden verkleinert hochgeladen, die
 *            Obergrenze greift, Verschieben macht das zweite Foto zum Titelbild, das Feld ist danach leer.
 */
import { useEffect, useRef, useState } from 'react'

const MAX_EDGE = 1600
const QUALITY = 0.85
const MAX_IMAGES = 3

// Ausführlich kommentiert in bild-verkleinern-vor-upload.ts.
async function shrinkImage(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }) // EXIF-Drehung anwenden
  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height)) // nie vergrößern
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY))
  const webp = await encode('image/webp')
  const blob = webp?.type === 'image/webp' ? webp : await encode('image/jpeg') // ältere Safaris schreiben kein WebP
  if (!blob) throw new Error('Bild konnte nicht gelesen werden')
  return blob
}

interface Image {
  id: string
  url: string
}

async function api(method: string, body?: BodyInit, json = false): Promise<Image[]> {
  const response = await fetch('/api/images', { method, body, headers: json ? { 'Content-Type': 'application/json' } : undefined })
  if (!response.ok) throw new Error(`Speichern fehlgeschlagen (${response.status})`)
  return (await response.json()) as Image[]
}

export function ImageManager() {
  const [images, setImages] = useState<Image[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api('GET').then(setImages).catch((e: Error) => setError(e.message))
  }, [])

  async function upload(files: FileList | null) {
    if (!files?.length || !images) return
    setBusy(true)
    setError('')
    try {
      // Array.from: FileList ist kein Array. slice begrenzt auf die noch freien Plätze.
      // Nacheinander statt Promise.all: Die Reihenfolge der Auswahl bleibt erhalten, und nach jedem
      // einzelnen Foto ist die Anzeige schon aktuell. Bricht eines ab, sind die vorherigen gespeichert.
      for (const file of Array.from(files).slice(0, MAX_IMAGES - images.length)) {
        const blob = await shrinkImage(file)
        const body = new FormData()
        const extension = blob.type === 'image/webp' ? 'webp' : 'jpg'
        body.append('file', blob, file.name.replace(/\.[^.]*$/, '') + '.' + extension)
        setImages(await api('POST', body))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
      // Ohne Leeren feuert onChange nicht, wenn dieselbe Datei noch einmal gewählt wird.
      if (input.current) input.current.value = ''
    }
  }

  async function move(from: number, to: number) {
    if (!images || to < 0 || to >= images.length) return
    const ids = images.map((image) => image.id)
    ids.splice(to, 0, ids.splice(from, 1)[0]!) // herausnehmen und an der neuen Stelle einsetzen
    setError('')
    try {
      // Die ganze Reihenfolge schicken, nicht „Bild 3 eins nach links“: Das Ergebnis ist eindeutig, auch
      // wenn zwei Klicks schnell hintereinander kommen. Angezeigt wird, was der Server zurückgibt.
      setImages(await api('PUT', JSON.stringify({ ids }), true))
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div>
      <p id="count">
        Fotos ({images?.length ?? 0} von {MAX_IMAGES})
      </p>
      <ul>
        {images?.map((image, index) => (
          <li key={image.id}>
            <img src={image.url} alt={`Foto ${index + 1}`} width={80} />
            {index === 0 && <span className="cover">Titelbild</span>}
            <button type="button" onClick={() => void move(index, index - 1)} disabled={index === 0} aria-label={`Foto ${index + 1} nach vorne`}>
              ←
            </button>
            <button type="button" onClick={() => void move(index, index + 1)} disabled={index === images.length - 1} aria-label={`Foto ${index + 1} nach hinten`}>
              →
            </button>
          </li>
        ))}
      </ul>
      {images && images.length < MAX_IMAGES && (
        // Das echte Datei-Feld lässt sich kaum gestalten. Deshalb ist es versteckt, und ein Knopf klickt es an.
        <button type="button" id="add" onClick={() => input.current?.click()} disabled={busy}>
          {busy ? 'Lädt hoch …' : 'Fotos hinzufügen'}
        </button>
      )}
      {/* accept filtert nur den Auswahldialog. Was wirklich ankommt, prüft der Server am Inhalt. */}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic" multiple hidden onChange={(event) => void upload(event.target.files)} />
      {error && <p role="alert">{error}</p>}
    </div>
  )
}

export function Demo() {
  return <ImageManager />
}

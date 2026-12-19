/*
 * Fotos im Browser verkleinern und neu kodieren, bevor sie hochgeladen werden
 *
 * Wozu:      Handyfotos haben 5 bis 10 MB und 4000 Pixel Kantenlänge; für eine Produktseite reichen 1600.
 *            Verkleinert der Browser vor dem Upload, geht das Hochladen auch im Mobilnetz schnell, der
 *            Server spart Rechenzeit, und die EXIF-Daten (Aufnahmeort, Gerät) bleiben auf dem Gerät.
 * Ablauf:    1. createImageBitmap liest die Datei und dreht sie gemäß EXIF richtig herum.
 *            2. Maßstab berechnen: längste Kante höchstens MAX_EDGE, nie vergrößern.
 *            3. Auf ein Canvas zeichnen.
 *            4. canvas.toBlob als WebP; liefert der Browser kein WebP, noch einmal als JPEG.
 *            5. Blob per FormData hochladen, danach das Datei-Feld leeren.
 * Herkunft:  eigenes Projekt (privat): frontend/lib/images.ts, frontend/components/shop/admin/ProductImages.tsx
 * Braucht:   nichts (Browser).
 * Starten:   npx tsc --target es2022 --module es2022 bild-verkleinern-vor-upload.ts
 *            Seite mit <body data-demo><script type="module" src="bild-verkleinern-vor-upload.js"></script>
 *            über http://localhost öffnen und ein Foto wählen. „Hochladen“ braucht einen Server unter /api/images.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): 3000x2000 wird zu
 *            1600x1067 WebP und deutlich kleiner, ein kleines Bild behält seine Größe, eine Nicht-Bild-Datei
 *            gibt eine Fehlermeldung, der Upload kommt als multipart mit Endung .webp an, das Feld ist danach
 *            leer. Nicht geprüft: EXIF-Drehung und der JPEG-Rückfall (Chromium schreibt WebP).
 */

const MAX_EDGE = 1600
const QUALITY = 0.85 // für Fotos kaum sichtbar, aber etwa halb so groß wie 1.0

export interface ShrunkImage {
  blob: Blob
  width: number
  height: number
}

export async function shrinkImage(file: Blob): Promise<ShrunkImage> {
  // 'from-image': Hochkant-Fotos vom Handy sind oft quer gespeichert und nur per EXIF als gedreht markiert.
  // Ohne die Option läge das Bild nach dem Neukodieren (das EXIF entfernt) auf der Seite.
  // Wirft bei Dateien, die der Browser nicht dekodieren kann (kaputt, kein Bild, HEIC außerhalb von Safari).
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const canvas = document.createElement('canvas')
  try {
    // Math.min(1, …): kleine Bilder nie hochskalieren, das macht sie nur größer und unscharf.
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close() // gibt den dekodierten Speicher sofort frei (ein Handyfoto belegt roh etwa 50 MB)
  }

  // toBlob arbeitet mit Callback; als Promise lässt es sich mit await verketten.
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY))

  // Ein Browser, der das gewünschte Format nicht schreiben kann, meldet keinen Fehler, sondern liefert
  // stillschweigend PNG (ältere Safaris bei WebP). Deshalb am Ergebnis prüfen, was wirklich herauskam.
  const webp = await encode('image/webp')
  const blob = webp?.type === 'image/webp' ? webp : await encode('image/jpeg')
  if (!blob) throw new Error('Bild konnte nicht kodiert werden')
  return { blob, width: canvas.width, height: canvas.height }
}

/** Dateiname mit der Endung, die zum neuen Inhalt passt ("IMG_1.HEIC" -> "IMG_1.webp"). */
export function shrunkName(original: string, blob: Blob): string {
  const extension = blob.type === 'image/webp' ? 'webp' : 'jpg'
  return original.replace(/\.[^.]*$/, '') + '.' + extension
}

export async function uploadImage(url: string, file: File): Promise<Response> {
  const { blob } = await shrinkImage(file)
  const body = new FormData()
  body.append('file', blob, shrunkName(file.name, blob))
  // Der Server prüft trotzdem selbst (Dateityp am Inhalt, Größe): Dieser Code läuft beim Nutzer und
  // lässt sich umgehen. Das Verkleinern ist Komfort, keine Sicherheitsgrenze.
  return fetch(url, { method: 'POST', body })
}

// ---------------------------------------------------------------------------------------------
// Demo: <body data-demo>
// ---------------------------------------------------------------------------------------------
if (typeof document !== 'undefined' && document.body?.dataset.demo !== undefined) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<input id="file" type="file" accept="image/jpeg,image/png,image/webp,image/heic">
     <p id="info" role="status"></p>
     <img id="preview" alt="Verkleinerte Vorschau" style="max-width: 320px; display: block">`,
  )
  const input = document.querySelector<HTMLInputElement>('#file')!
  const info = document.querySelector<HTMLElement>('#info')!
  const preview = document.querySelector<HTMLImageElement>('#preview')!
  const kb = (bytes: number) => `${Math.round(bytes / 1024)} kB`

  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const { blob, width, height } = await shrinkImage(file)
      if (preview.src) URL.revokeObjectURL(preview.src)
      preview.src = URL.createObjectURL(blob)
      info.textContent = `${kb(file.size)} -> ${kb(blob.size)}, ${width}x${height}, ${blob.type}, ${shrunkName(file.name, blob)}`
      const response = await uploadImage('/api/images', file)
      info.textContent += response.ok ? ', hochgeladen' : `, Upload fehlgeschlagen (${response.status})`
    } catch {
      info.textContent = 'Das Bild kann ich nicht lesen. Bitte ein anderes wählen.'
    } finally {
      // Feld leeren. Sonst feuert `change` nicht, wenn jemand dieselbe Datei noch einmal wählt
      // (etwa nach einem fehlgeschlagenen Upload).
      input.value = ''
    }
  })
}

/*
 * Bilder, Audio und Downloads mit Login laden und als Blob-URL anzeigen
 *
 * Wozu:      <img>, <audio> und <a download> holen ihre Datei selbst und schicken dabei keinen
 *            Authorization-Header. Liegt die Datei hinter einem Bearer-Token, muss das Skript sie
 *            per fetch laden und dem Element eine Blob-URL geben.
 * Ablauf:    1. Datei mit Token per fetch holen, Antwort als Blob lesen.
 *            2. URL.createObjectURL(blob) ergibt eine `blob:`-Adresse, die nur in diesem Tab gilt.
 *            3. Adresse als src setzen. Beim Wechsel der Quelle und beim Entfernen des Elements die
 *               alte Adresse mit URL.revokeObjectURL freigeben, sonst bleibt der Blob im Speicher.
 *            4. Download: unsichtbaren <a download> erzeugen, klicken, Adresse verzögert freigeben.
 *            5. Das Token geht nur an die eigene Herkunft (isOwnOrigin); fremde Adressen bekommen
 *               ein normales src ohne Token, ein Download dorthin wird abgelehnt.
 * Herkunft:  YourBrand: frontend/lib/hooks/useAuthedMediaSrc.ts, frontend/components/ui/AuthedMedia.tsx,
 *            frontend/lib/api.ts (fetchMediaObjectUrl, downloadApiFile)
 * Braucht:   nichts (Browser). Geprüft mit TypeScript 6 und Chromium (Playwright).
 * Starten:   npx tsc --target es2022 --module es2022 geschuetzte-medien-blob-url.ts
 *            python3 -m http.server 8080   # dann http://localhost:8080/geschuetzte-medien-blob-url.html
 *            (die erzeugte .js danach wieder löschen; Module laden nicht von file://)
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): Bild erscheint als
 *            blob:-URL, schneller Wechsel zeigt das letzte Bild, alte URL wird freigegeben, Download kommt an.
 */

/** fetch, das die Anmeldung mitschickt. Die App reicht hier ihren eigenen Wrapper herein. */
export type AuthFetch = (url: string) => Promise<Response>

/**
 * Nur die eigene API bekommt das Token. `src` kommt oft aus Daten (Profilbild-URL, Anhang eines
 * anderen Nutzers); stünde dort https://fremd.example/x.png, ginge der Authorization-Header an den
 * fremden Server. Relative Pfade und die eigene Herkunft: ja, alles andere: ohne Token als normales src.
 * Liegt die API auf einer anderen Herkunft (api.example.com), genau diese hier zusätzlich erlauben.
 */
export function isOwnOrigin(url: string): boolean {
  try {
    return new URL(url, location.href).origin === location.origin
  } catch {
    return false
  }
}

export async function fetchObjectUrl(authFetch: AuthFetch, url: string): Promise<string> {
  if (!isOwnOrigin(url)) throw new Error(`Fremde Adresse, kein Token: ${url}`)
  const response = await authFetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return URL.createObjectURL(await response.blob())
}

/**
 * Bindet ein <img> oder <audio> an eine geschützte Quelle.
 * `set(url)` darf beliebig oft gerufen werden, `dispose()` gehört zum Entfernen des Elements.
 */
export function authedSrc(element: HTMLImageElement | HTMLMediaElement, authFetch: AuthFetch) {
  let current: string | undefined // die Blob-URL, die gerade am Element hängt
  let generation = 0 // zählt die Aufrufe; nur die Antwort zum letzten Aufruf darf ans Element

  function release(): void {
    if (current) URL.revokeObjectURL(current)
    current = undefined
  }

  async function set(url: string | null | undefined): Promise<void> {
    const mine = ++generation
    release()
    if (!url) {
      element.removeAttribute('src')
      return
    }
    // Lokale Vorschau (gerade gewählte Datei) ist schon eine blob:- oder data:-URL: unverändert durchlassen.
    // Sie gehört dem Aufrufer, deshalb merken wir sie nicht in `current` und geben sie nie frei.
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      element.src = url
      return
    }
    if (!isOwnOrigin(url)) {
      element.src = url // fremder Server: ohne Token, wie ein normales <img>
      return
    }
    try {
      const objectUrl = await fetchObjectUrl(authFetch, url)
      // Race: Wurde inzwischen eine andere Quelle gesetzt oder das Element entfernt, kommt diese
      // Antwort zu spät. Dann die frische URL sofort wieder freigeben, statt sie zu vergessen.
      if (mine !== generation) {
        URL.revokeObjectURL(objectUrl)
        return
      }
      current = objectUrl
      element.src = objectUrl
    } catch {
      if (mine === generation) element.removeAttribute('src')
    }
  }

  function dispose(): void {
    generation++
    release()
  }

  return { set, dispose }
}

/** Datei mit Login laden und speichern, z. B. ein Rechnungs-PDF. */
export async function downloadWithAuth(authFetch: AuthFetch, url: string, filename: string): Promise<void> {
  const objectUrl = await fetchObjectUrl(authFetch, url)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = filename
  document.body.appendChild(link) // Firefox klickt nur Links, die im Dokument hängen
  link.click()
  link.remove()
  // Nicht sofort freigeben: Der Browser liest den Blob erst nach dem Klick.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

// ---------------------------------------------------------------------------------------------
// Demo für die HTML-Seite. Es gibt kein Backend: `fakeAuthFetch` spielt eine API, die ohne
// Token 401 liefert und mit Token ein erzeugtes SVG. In der App steht hier der echte fetch-Wrapper.
// ---------------------------------------------------------------------------------------------
let token: string | null = null

const fakeAuthFetch: AuthFetch = async (url) => {
  const params = new URL(url, location.href).searchParams
  await new Promise((resolve) => setTimeout(resolve, Number(params.get('delay') ?? 0)))
  if (!token) return new Response('', { status: 401 })
  const color = params.get('color') ?? 'gray'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="${color}"/></svg>`
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
}

const image = document.querySelector<HTMLImageElement>('#photo')
if (image) {
  const bound = authedSrc(image, fakeAuthFetch)
  const status = document.querySelector<HTMLElement>('#status')!
  const show = (url: string) => bound.set(url).then(() => (status.textContent = image.src ? 'geladen' : 'kein Zugriff (401)'))

  document.querySelector('#login')!.addEventListener('click', () => {
    token = 'demo-token'
    void show('/media/1?color=teal')
  })
  document.querySelector('#first')!.addEventListener('click', () => void show('/media/1?color=teal&delay=300'))
  document.querySelector('#second')!.addEventListener('click', () => void show('/media/2?color=crimson'))
  document.querySelector('#download')!.addEventListener('click', () => {
    downloadWithAuth(fakeAuthFetch, '/media/1?color=teal', 'bild.svg').catch(() => (status.textContent = 'kein Zugriff (401)'))
  })
  window.addEventListener('pagehide', () => bound.dispose())
  void show('/media/1?color=teal') // ohne Login: 401, das Bild bleibt leer
}

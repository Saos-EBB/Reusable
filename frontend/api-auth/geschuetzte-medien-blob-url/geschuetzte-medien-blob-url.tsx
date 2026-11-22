/*
 * Bilder und Audio mit Login laden und als Blob-URL anzeigen (React-Hook und Komponenten)
 *
 * Wozu:      <img> und <audio> schicken keinen Authorization-Header. Der Hook lädt die Datei über
 *            den fetch-Wrapper der App und gibt eine Blob-URL zurück, die er selbst wieder freigibt.
 * Ablauf:    1. Effekt startet bei jeder neuen `url` den Abruf.
 *            2. Antwort als Blob, daraus URL.createObjectURL, in den State.
 *            3. Aufräumfunktion des Effekts (neue url oder Unmount) setzt `cancelled` und gibt die
 *               Blob-URL frei.
 *            4. authFetch bekommt nur relative und eigene Adressen; fremde gehen als normales src ohne Token.
 * Herkunft:  YourBrand: frontend/lib/hooks/useAuthedMediaSrc.ts, frontend/components/ui/AuthedMedia.tsx
 * Braucht:   react (geprüft mit 19.2). Die Vanilla-Fassung samt Download steht in der .ts-Datei daneben.
 * Starten:   In ein React-Projekt legen und <Demo /> rendern; `authFetch` durch den eigenen Wrapper ersetzen.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und <Demo /> in
 *            Chromium (Playwright) gerendert: 401 ohne Login, Bild nach Login, Wechsel gibt alte URL frei.
 */
import { forwardRef, useEffect, useState, type AudioHTMLAttributes, type ImgHTMLAttributes } from 'react'

// Platzhalter für den fetch-Wrapper der App. Hier spielt er eine API: 401 ohne Token, sonst ein SVG.
let token: string | null = null
async function authFetch(url: string): Promise<Response> {
  if (!token) return new Response('', { status: 401 })
  const color = new URL(url, location.href).searchParams.get('color') ?? 'gray'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="${color}"/></svg>`
  return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml' } })
}

/**
 * Nur die eigene API bekommt das Token. `src` kommt oft aus Daten (Profilbild-URL, Anhang eines
 * anderen Nutzers); stünde dort https://fremd.example/x.png, ginge der Authorization-Header an den
 * fremden Server. Relative Pfade und die eigene Herkunft: ja, alles andere: ohne Token als normales src.
 * Liegt die API auf einer anderen Herkunft (api.example.com), genau diese hier zusätzlich erlauben.
 */
function isOwnOrigin(url: string): boolean {
  try {
    return new URL(url, location.href).origin === location.origin
  } catch {
    return false
  }
}

export function useAuthedMediaSrc(url: string | null | undefined): string | undefined {
  const [src, setSrc] = useState<string | undefined>()

  useEffect(() => {
    if (!url) {
      setSrc(undefined)
      return
    }
    // Lokale Vorschau ist schon blob: oder data: und gehört dem Aufrufer: durchlassen, nicht freigeben.
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      setSrc(url)
      return
    }
    if (!isOwnOrigin(url)) {
      setSrc(url) // fremder Server: ohne Token, wie ein normales <img>
      return
    }
    let objectUrl: string | undefined
    let cancelled = false
    authFetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const created = URL.createObjectURL(await response.blob())
        // Kam die Antwort erst nach dem Aufräumen an, kennt die Aufräumfunktion diese URL nicht mehr.
        // Dann hier freigeben, sonst bleibt der Blob bis zum Schließen des Tabs im Speicher.
        if (cancelled) URL.revokeObjectURL(created)
        else {
          objectUrl = created
          setSrc(created)
        }
      })
      .catch(() => {
        if (!cancelled) setSrc(undefined)
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])

  return src
}

type Src = { src: string | null | undefined }

export function AuthedImg({ src, alt, ...props }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & Src) {
  const blobSrc = useAuthedMediaSrc(src)
  return <img src={blobSrc} alt={alt} {...props} />
}

// Der Aufrufer braucht das Audio-Element selbst (play, currentTime), deshalb wird das Ref durchgereicht.
// Ab React 19 ginge `ref` auch als normale Prop; forwardRef läuft in 18 und 19.
export const AuthedAudio = forwardRef<HTMLAudioElement, Omit<AudioHTMLAttributes<HTMLAudioElement>, 'src'> & Src>(
  function AuthedAudio({ src, ...props }, ref) {
    const blobSrc = useAuthedMediaSrc(src)
    return <audio ref={ref} src={blobSrc} {...props} />
  },
)

// Öffentlich freigegebene Dateien weiter mit normalem src einbinden: Dann greift der Browser-Cache.
// Blob-URLs werden bei jedem Seitenaufruf neu geladen.

export function Demo() {
  const [loggedIn, setLoggedIn] = useState(false)
  const [color, setColor] = useState('teal')
  // Der Token steckt nicht im State; `key` erzwingt nach dem Login einen neuen Abruf.
  return (
    <div>
      <AuthedImg key={String(loggedIn)} id="photo" src={`/media/1?color=${color}`} alt="Geschütztes Beispielbild" width={160} height={90} />
      <button
        type="button"
        id="login"
        onClick={() => {
          token = 'demo-token'
          setLoggedIn(true)
        }}
      >
        Anmelden
      </button>
      <button type="button" id="other" onClick={() => setColor('crimson')}>
        Anderes Bild
      </button>
    </div>
  )
}

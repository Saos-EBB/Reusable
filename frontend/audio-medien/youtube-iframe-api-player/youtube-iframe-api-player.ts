/*
 * YouTube IFrame API nachladen, einen Player wiederverwenden, Video unsichtbar halten
 *
 * Wozu:      Ein Musik-Knopf spielt eine YouTube-Playlist, ohne dass ein Video zu sehen ist. Vor der
 *            Zustimmung des Besuchers wird nichts von YouTube geladen. Danach gibt es genau einen Player,
 *            den der Knopf nur noch auf Play/Pause schaltet. Weil die API keine Audiodaten herausgibt
 *            (kein Spektrum, kein Takt), tanzt eine CSS-Figur mit zufälligen Bewegungen, solange es spielt.
 * Ablauf:    1. Klick ohne Zustimmung: Hinweis zeigen. „Abspielen“ merkt die Zustimmung.
 *            2. API-Skript einhängen; es ruft die globale Funktion onYouTubeIframeAPIReady.
 *            3. Dort einen Player erzeugen (Playlist, youtube-nocookie, origin). onReady startet.
 *            4. onStateChange meldet den Zustand: Knopf und Tänzer richten sich NUR danach.
 *            5. Weitere Klicks: playVideo() / pauseVideo() auf demselben Player.
 *            6. Tänzer: idle -> waking -> move -> turn -> move … und bei Stopp sleeping -> idle.
 * Herkunft:  eigenes Projekt (privat): src/music/youtube.ts, src/music/dancer.ts, src/music/music.css;
 *            origin-Parameter und Herkunftsprüfung: src/contact/skull/skull-more.ts
 * Braucht:   YouTube IFrame API (extern, https://www.youtube.com/iframe_api), youtube-iframe-api-player.css
 * Starten:   npx tsc --target es2022 --module es2022 youtube-iframe-api-player.ts
 *            Seite mit <link rel="stylesheet" href="youtube-iframe-api-player.css"> und
 *            <body data-demo="PLAYLIST_ID"><script type="module" src="youtube-iframe-api-player.js"></script>
 *            über http://localhost öffnen (PLAYLIST_ID = der Wert hinter list= in der Playlist-Adresse).
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless), aber mit einer
 *            Attrappe statt der echten YouTube-API (das API-Skript wurde im Test abgefangen): vor der
 *            Zustimmung kein Skript, danach genau ein Skript und ein Player, Play/Pause auf demselben Player,
 *            Tänzer durchläuft waking -> move -> turn -> sleeping -> idle. Gegen YouTube selbst nicht geprüft.
 */

// ---- Typen: nur der Teil der API, der gebraucht wird (statt @types/youtube) --------------------

interface YTPlayer {
  playVideo(): void
  pauseVideo(): void
}
interface YTEvent {
  target: YTPlayer
  data: number
}
interface YTApi {
  Player: new (
    element: HTMLElement,
    options: {
      host: string
      width: string
      height: string
      playerVars: Record<string, string | number>
      events: { onReady: (event: YTEvent) => void; onStateChange: (event: YTEvent) => void }
    },
  ) => YTPlayer
  PlayerState: { PLAYING: number; BUFFERING: number }
}
declare global {
  interface Window {
    YT?: YTApi
    onYouTubeIframeAPIReady?: () => void
  }
}

const API_SRC = 'https://www.youtube.com/iframe_api'
const CONSENT_KEY = 'youtube-consent'

// ---- Tänzer: Zustandsautomat, die Bewegungen selbst stehen im CSS ------------------------------

const MOVES = ['m-bounce', 'm-sway', 'm-wave']
const PLAY_MS = 2800 // so lange läuft eine Bewegung
// Diese drei müssen zu den Animationsdauern im CSS passen (dort als --wake, --turn, --sleep).
const WAKE_MS = 900
const TURN_MS = 700
const SLEEP_MS = 700

type DancerState = 'idle' | 'waking' | 'dancing' | 'sleeping'

export function createDancer(element: Element | null) {
  let state: DancerState = 'idle'
  let timer: number | undefined
  let last = ''

  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

  function pickMove(): string {
    // Nie dieselbe Bewegung zweimal hintereinander, sonst wirkt es wie ein Hänger.
    let move: string
    do move = MOVES[Math.floor(Math.random() * MOVES.length)]!
    while (move === last)
    return (last = move)
  }

  function setClasses(classes: string): void {
    if (!element) return
    // setAttribute statt className: bei SVG-Elementen ist className kein String.
    element.setAttribute('class', `dancer ${classes}`.trim())
    // Layout einmal erzwingen. Sonst fasst der Browser „Klasse weg, Klasse hin“ zusammen und startet
    // eine Animation nicht neu, wenn dieselbe Klasse wiederkommt.
    void element.getBoundingClientRect()
  }

  // Nur EIN Timer: Jeder neue Schritt löscht den vorherigen. So kann ein Stopp mitten in einer
  // Bewegung keinen alten Schritt mehr nachfeuern lassen.
  function after(ms: number, next: () => void): void {
    window.clearTimeout(timer)
    timer = window.setTimeout(next, ms)
  }

  function nextMove(): void {
    state = 'dancing'
    setClasses(`playing ${pickMove()}`)
    after(PLAY_MS, () => {
      setClasses('playing turn') // kurzer Übergang, damit zwei Bewegungen nicht hart aneinanderstoßen
      after(TURN_MS, nextMove)
    })
  }

  function toIdle(): void {
    state = 'idle'
    last = ''
    setClasses('idle')
  }
  toIdle()

  return {
    start(): void {
      // Der Player meldet PLAYING und BUFFERING mehrfach hintereinander: nicht jedes Mal neu aufwachen.
      if (state === 'waking' || state === 'dancing' || reducedMotion()) return
      state = 'waking'
      setClasses('playing waking')
      after(WAKE_MS, nextMove)
    },
    stop(): void {
      if (state === 'idle' || state === 'sleeping') return
      state = 'sleeping'
      setClasses('playing sleeping')
      after(SLEEP_MS, toIdle)
    },
    state: () => state,
  }
}

// ---- Musik-Knopf -------------------------------------------------------------------------------

function hasConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === 'yes'
  } catch {
    return false
  }
}

export function initMusicButton(root: HTMLElement, playlistId: string): void {
  root.innerHTML = `
    <button type="button" class="music-button" aria-pressed="false" aria-label="Musik abspielen">♪</button>
    <svg class="dancer" viewBox="0 0 120 120" aria-hidden="true">
      <g class="figure"><g class="body">
        <circle class="head" cx="60" cy="34" r="9"/>
        <line x1="60" y1="43" x2="60" y2="80"/>
        <line class="arm-l" x1="60" y1="50" x2="42" y2="66"/><line class="arm-r" x1="60" y1="50" x2="78" y2="66"/>
        <line class="leg-l" x1="60" y1="80" x2="48" y2="106"/><line class="leg-r" x1="60" y1="80" x2="72" y2="106"/>
      </g></g>
    </svg>
    <div class="music-consent" role="dialog" aria-label="YouTube" hidden>
      <p>Die Musik kommt von YouTube. Beim Abspielen werden Daten an YouTube übertragen.</p>
      <button type="button" class="consent-play">Abspielen</button>
      <button type="button" class="consent-cancel">Abbrechen</button>
    </div>
    <div class="music-mount"></div>`
  const button = root.querySelector<HTMLButtonElement>('.music-button')!
  const consent = root.querySelector<HTMLElement>('.music-consent')!
  const mount = root.querySelector<HTMLElement>('.music-mount')!
  const dancer = createDancer(root.querySelector('.dancer'))

  let player: YTPlayer | null = null
  let playing = false
  let loading = false

  function setPlaying(value: boolean): void {
    playing = value
    if (value) dancer.start()
    else dancer.stop()
    button.setAttribute('aria-pressed', String(value))
    button.setAttribute('aria-label', value ? 'Musik anhalten' : 'Musik abspielen')
  }

  function load(): void {
    loading = true // zweiter Klick während des Ladens darf kein zweites Skript einhängen
    // Die API ruft diese globale Funktion, sobald sie bereit ist. Sie muss gesetzt sein, BEVOR das
    // Skript eingehängt wird.
    window.onYouTubeIframeAPIReady = () => {
      const YT = window.YT!
      // Die API ersetzt das übergebene Element durch das iframe. Deshalb ein Wegwerf-Element im Mount.
      const target = document.createElement('div')
      mount.appendChild(target)
      new YT.Player(target, {
        host: 'https://www.youtube-nocookie.com', // Variante von YouTube ohne Cookies vor dem Abspielen
        // Nicht kleiner als 200x200 und nicht display:none: Sonst startet der Player nicht zuverlässig.
        // Unsichtbar wird er über das CSS (aus dem Bild geschoben).
        width: '200',
        height: '200',
        playerVars: {
          listType: 'playlist',
          list: playlistId,
          playsinline: 1, // iOS öffnet sonst den Vollbild-Player
          // Sagt dem iframe, von welcher Herkunft Steuerbefehle (postMessage) kommen dürfen.
          origin: location.origin,
        },
        events: {
          onReady: (event) => {
            player = event.target
            // Erlaubt, weil der auslösende Klick noch nicht lange her ist. Blockt der Browser doch,
            // bleibt der Zustand „pausiert“ und der nächste Klick startet.
            player.playVideo()
          },
          onStateChange: (event) => {
            // Einzige Stelle, die `playing` setzt. Der Knopf rät nie selbst, ob es spielt: Ende der
            // Playlist, Werbung oder ein blockierter Start kämen sonst nie in der Anzeige an.
            // BUFFERING zählt mit, sonst zuckt die Anzeige bei jedem Liedwechsel.
            setPlaying(event.data === YT.PlayerState.PLAYING || event.data === YT.PlayerState.BUFFERING)
          },
        },
      })
    }
    const script = document.createElement('script')
    script.src = API_SRC
    script.async = true
    script.onerror = () => (loading = false) // z. B. von einem Werbeblocker gesperrt: erneuter Versuch möglich
    document.head.appendChild(script)
  }

  button.addEventListener('click', () => {
    if (player) {
      // Derselbe Player, nur umschalten: Die Musik läuft an der alten Stelle weiter.
      if (playing) player.pauseVideo()
      else player.playVideo()
    } else if (loading) {
      return
    } else if (hasConsent()) {
      load()
    } else {
      consent.hidden = !consent.hidden
    }
  })
  consent.querySelector('.consent-play')!.addEventListener('click', () => {
    try {
      localStorage.setItem(CONSENT_KEY, 'yes')
    } catch {
      // privater Modus: Zustimmung gilt dann nur für diesen Seitenaufruf
    }
    consent.hidden = true
    if (!loading) load()
  })
  consent.querySelector('.consent-cancel')!.addEventListener('click', () => {
    consent.hidden = true
    button.focus()
  })
}

// Demo: <body data-demo="PLAYLIST_ID">
if (typeof document !== 'undefined' && document.body?.dataset.demo) {
  const root = document.createElement('div')
  root.className = 'music-controls'
  document.body.prepend(root)
  initMusicButton(root, document.body.dataset.demo)
}

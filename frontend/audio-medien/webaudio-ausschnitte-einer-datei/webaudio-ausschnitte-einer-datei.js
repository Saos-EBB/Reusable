/*
 * Eine Audiodatei laden und daraus Ausschnitte abspielen, robust gegen gesperrten AudioContext
 *
 * Wozu:      Mehrere kurze Geräusche (Laden, Schuss, Treffer) liegen hintereinander in EINER Datei.
 *            Sie wird einmal geholt und dekodiert; danach spielt `playSegment(start, dauer)` beliebige
 *            Teile ohne Verzögerung, auch überlappend. Ton ist dabei Beiwerk: Ist er gesperrt oder
 *            fehlt die Datei, muss der Klick trotzdem seine eigentliche Arbeit tun.
 * Ablauf:    1. Beim ersten Klick: AudioContext anlegen und resume() rufen (Browser erlauben Ton erst
 *               nach einer Nutzeraktion).
 *            2. Prüfen, ob der Kontext wirklich `running` ist. Wenn nicht: ohne Ton weitermachen.
 *            3. Datei per fetch holen, mit decodeAudioData in einen AudioBuffer wandeln (nur einmal).
 *            4. Je Ausschnitt eine neue BufferSource: start(wann, offset, dauer).
 * Herkunft:  eigenes Projekt (privat): JavaScript/SocialButton.js (initAudio, playSegment, Klick-Handler)
 * Braucht:   nichts (Web Audio API im Browser).
 * Starten:   In einer Seite einbinden: <body data-demo><script src="webaudio-ausschnitte-einer-datei.js"></script>
 *            und öffnen (geht auch von file://). Die Demo erzeugt ihre „Datei“ selbst im Speicher.
 * Geprüft:   ja, am 2026-11-15 mit Playwright (Chromium headless): nach Klick läuft der Kontext, die Datei
 *            wird genau einmal geladen, start() bekommt Offset und Dauer; mit fehlender Datei und mit
 *            künstlich gesperrtem Kontext (resume() hängt, state bleibt suspended) läuft der Klick ohne
 *            Ton und ohne Fehler durch. Hörprobe gab es keine.
 */

/**
 * @param {string} url  Adresse der Audiodatei
 * @returns {{ init: () => Promise<boolean>, playSegment: (offset: number, duration: number) => boolean }}
 */
function createSegmentPlayer(url) {
  /** @type {AudioContext | null} */
  let context = null
  /** @type {AudioBuffer | null} */
  let buffer = null
  /** @type {Promise<void> | null} */
  let loading = null

  /**
   * In einem Klick- oder Tasten-Handler aufrufen. Liefert true, wenn Ton bereit ist.
   * Wirft nie: Jeder Fehler heißt nur „kein Ton“.
   */
  async function init() {
    try {
      // Erst hier anlegen, nicht beim Laden der Seite: Ein vor der ersten Nutzeraktion erzeugter
      // Kontext startet gesperrt, und Chrome schreibt dazu eine Warnung in die Konsole.
      // webkitAudioContext: alte Safari-Versionen.
      context ??= new (window.AudioContext || window.webkitAudioContext)()

      // resume() ist kein verlässliches Signal. Im Ursprungsprojekt löste es auf, obwohl der Kontext
      // gesperrt blieb (keine Nutzeraktion auf der Seite). Zur Sicherheit wird hier außerdem nie
      // unbegrenzt darauf gewartet: Bliebe das Promise offen, hinge der ganze Klick. Also kurz warten
      // und danach den Zustand selbst prüfen.
      await Promise.race([context.resume(), new Promise((resolve) => setTimeout(resolve, 300))])
      if (context.state !== 'running') return false

      // Mehrere schnelle Klicks teilen sich denselben Ladevorgang.
      loading ??= load().catch(() => {
        loading = null // beim nächsten Klick noch einmal versuchen
      })
      await loading
      return buffer !== null
    } catch {
      return false // kein Web Audio in diesem Browser
    }
  }

  async function load() {
    const response = await fetch(url)
    // fetch wirft bei 404 nicht. Ohne diese Prüfung bekäme decodeAudioData eine HTML-Fehlerseite.
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    buffer = await context.decodeAudioData(await response.arrayBuffer())
  }

  /**
   * Spielt `duration` Sekunden ab Position `offset` der Datei. Liefert false, wenn (noch) kein Ton da ist.
   * Synchron und ohne Warten, damit es mitten in einer Animation gerufen werden kann.
   */
  function playSegment(offset, duration) {
    if (!context || !buffer || context.state !== 'running') return false
    // Eine BufferSource ist ein Einwegartikel: Sie kann nur einmal gestartet werden. Der dekodierte
    // Buffer dahinter wird geteilt, eine neue Source kostet fast nichts.
    const source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    // Startzeit ein Stück in der Zukunft statt 0 („sofort“): Auf Handys kam der Ton sonst spürbar
    // verspätet und abgehackt. Mit einem festen Zeitpunkt kann der Audio-Thread sauber einplanen.
    source.start(context.currentTime + 0.05, offset, duration)
    return true
  }

  return { init, playSegment }
}

// ---------------------------------------------------------------------------------------------
// Demo: läuft nur auf einer Seite mit <body data-demo>.
// ---------------------------------------------------------------------------------------------

/** Baut eine WAV-Datei im Speicher: drei Töne hintereinander, je 0,4 s, dazwischen 0,1 s Stille. */
function demoFileUrl() {
  const rate = 8000
  const tones = [330, 440, 660]
  const samples = rate * 1.5
  const view = new DataView(new ArrayBuffer(44 + samples * 2))
  const text = (at, value) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) {
    const t = i / rate
    const slot = Math.floor(t / 0.5)
    const audible = t - slot * 0.5 < 0.4
    view.setInt16(44 + i * 2, audible ? Math.sin(t * tones[slot] * 2 * Math.PI) * 6000 : 0, true)
  }
  return URL.createObjectURL(new Blob([view], { type: 'audio/wav' }))
}

if (typeof document !== 'undefined' && document.body && document.body.dataset.demo !== undefined) {
  const player = createSegmentPlayer(document.body.dataset.demo || demoFileUrl())
  // Tabelle der Ausschnitte: Name -> [Start in der Datei, Dauer], beides in Sekunden.
  const SEGMENTS = { load: [0, 0.4], shot: [0.5, 0.4], hit: [1, 0.4] }
  const status = document.createElement('p')
  status.id = 'status'
  for (const [name, [offset, duration]] of Object.entries(SEGMENTS)) {
    const button = document.createElement('button')
    button.textContent = name
    button.addEventListener('click', async () => {
      // Reihenfolge wie im Original: erst Ton vorbereiten (kann scheitern), dann in JEDEM Fall die
      // eigentliche Aktion. init() wirft nie, deshalb braucht es hier kein try/catch.
      const ready = await player.init()
      const played = ready && player.playSegment(offset, duration)
      status.textContent = `${name}: Aktion ausgeführt, ${played ? 'mit Ton' : 'ohne Ton'}`
    })
    document.body.append(button, ' ')
  }
  document.body.append(status)
}

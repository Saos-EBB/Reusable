/*
 * Audio im Browser: Hintergrundschleife als Modul-Singleton, eigener Player mit Fortschritt, Hinweiston
 *
 * Wozu:      Drei wiederkehrende Aufgaben mit dem <audio>-Element: (a) genau eine Hintergrundmusik, die
 *            von überall gestartet und gestoppt werden kann, (b) ein eigener kleiner Player mit
 *            Fortschrittsbalken statt der Browser-Bedienleiste, (c) ein kurzer Hinweiston bei einem Ereignis.
 * Ablauf:    (a) Eine Modulvariable hält das eine Audio-Objekt. playLoop() stoppt ein vorheriges und
 *                startet das neue in Schleife; stopLoop() hält an und spult zurück.
 *            (b) Der Player hört auf die Ereignisse des Elements (play, pause, ended, loadedmetadata)
 *                und zeichnet den Fortschritt per requestAnimationFrame, solange es spielt.
 *            (c) playCue() erzeugt je Ereignis ein neues Audio-Objekt, damit sich Töne überlagern können.
 * Herkunft:  YourBrand: frontend/hooks/useHiddenZone.ts (playHiddenAudio, stopHiddenAudio),
 *            frontend/components/ui/AudioPlayer.tsx, frontend/hooks/useSocketBus.ts (Hinweiston)
 * Braucht:   nichts (Browser).
 * Starten:   npx tsc --target es2022 --module es2022 audio-steuerung.ts
 *            In einer leeren Seite einbinden: <body data-demo><script type="module" src="audio-steuerung.js"></script>
 *            und über http://localhost öffnen. Die Demo erzeugt ihren Ton selbst, es braucht keine Audiodatei.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): Schleife startet und
 *            stoppt, zweiter Start ersetzt den ersten, Player zeigt Dauer und Fortschritt, springt per
 *            Regler und setzt sich am Ende zurück.
 */

// ---- (a) Hintergrundschleife -------------------------------------------------------------------

// Modulvariable statt Zustand in einer Komponente: Ein Modul wird nur einmal geladen, also gibt es
// garantiert nur dieses eine Objekt, egal von wo die Funktionen gerufen werden.
let loop: HTMLAudioElement | null = null

export function playLoop(src: string, volume = 0.5): void {
  if (typeof Audio === 'undefined') return // Server-Rendering: dort gibt es kein Audio
  stopLoop() // sonst laufen nach dem zweiten Aufruf zwei Schleifen übereinander
  loop = new Audio(src)
  loop.loop = true
  loop.volume = volume
  // play() liefert ein Promise. Ohne vorherige Nutzeraktion (Klick, Taste) lehnt der Browser ab
  // (NotAllowedError). Ohne catch steht dann „Uncaught (in promise)“ in der Konsole.
  loop.play().catch(() => {})
}

export function stopLoop(): void {
  if (!loop) return
  loop.pause()
  loop.currentTime = 0
  loop = null // Referenz lösen, damit das Element samt Datei freigegeben werden kann
}

export const loopIsPlaying = (): boolean => loop !== null && !loop.paused
// stopLoop() gehört auch in den Logout und in das Verlassen des Bereichs, sonst spielt die Musik weiter.

// ---- (c) Hinweiston ----------------------------------------------------------------------------

/** Kurzer Ton zu einem Ereignis (neue Nachricht). Jedes Mal ein neues Objekt: Töne dürfen sich überlagern. */
export function playCue(src: string): void {
  new Audio(src).play().catch(() => {}) // vor der ersten Nutzeraktion bleibt es eben still
}

// ---- (b) Eigener Player ------------------------------------------------------------------------

export function formatTime(seconds: number): string {
  // duration ist NaN vor loadedmetadata und Infinity bei Streams und frischen MediaRecorder-Aufnahmen.
  if (!Number.isFinite(seconds)) return '0:00'
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

/**
 * Baut in `root` einen Player: Knopf, Regler, Zeitangabe. Rückgabe: Funktion zum Abbauen.
 * Der Regler ist ein <input type="range">: Tastatur und Screenreader funktionieren damit von selbst.
 */
export function mountPlayer(root: HTMLElement, src: string): () => void {
  root.innerHTML = `
    <button type="button" aria-label="Abspielen">▶</button>
    <input type="range" min="0" max="1000" value="0" aria-label="Position">
    <span>0:00 / 0:00</span>`
  const button = root.querySelector('button')!
  const slider = root.querySelector('input')!
  const label = root.querySelector('span')!
  const audio = new Audio()
  audio.preload = 'metadata' // nur Kopfdaten laden, die Datei selbst erst beim Abspielen
  audio.src = src
  let frame = 0

  function draw(): void {
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0
    slider.value = duration ? String(Math.round((audio.currentTime / duration) * 1000)) : '0'
    label.textContent = `${formatTime(audio.currentTime)} / ${formatTime(duration)}`
  }
  // `timeupdate` käme nur etwa viermal pro Sekunde, der Balken würde ruckeln. Deshalb rAF,
  // aber nur während es spielt: Eine Dauerschleife kostet Akku.
  function tick(): void {
    draw()
    frame = requestAnimationFrame(tick)
  }

  // Den Zustand aus den Ereignissen des Elements ableiten, nicht aus dem eigenen Klick. Dann stimmt die
  // Anzeige auch, wenn die Medientaste der Tastatur oder das Betriebssystem pausiert.
  const onPlay = () => {
    button.textContent = '⏸'
    button.setAttribute('aria-label', 'Pause')
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(tick)
  }
  const onPause = () => {
    button.textContent = '▶'
    button.setAttribute('aria-label', 'Abspielen')
    cancelAnimationFrame(frame)
    draw()
  }
  const onEnded = () => {
    audio.currentTime = 0 // zurückspulen, damit der nächste Klick von vorn beginnt
    draw()
  }
  const onToggle = () => {
    if (audio.paused) audio.play().catch(() => {})
    else audio.pause()
  }
  const onSeek = () => {
    if (Number.isFinite(audio.duration)) audio.currentTime = (Number(slider.value) / 1000) * audio.duration
    draw()
  }

  audio.addEventListener('loadedmetadata', draw) // erst ab hier ist die Dauer bekannt
  audio.addEventListener('play', onPlay)
  audio.addEventListener('pause', onPause) // feuert auch am Ende, direkt vor `ended`
  audio.addEventListener('ended', onEnded)
  button.addEventListener('click', onToggle)
  slider.addEventListener('input', onSeek)

  return () => {
    cancelAnimationFrame(frame)
    audio.pause()
    audio.removeAttribute('src') // bricht das Laden ab
    audio.load()
    root.replaceChildren()
  }
}

// ---------------------------------------------------------------------------------------------
// Demo: läuft nur auf einer Seite mit <body data-demo>.
// ---------------------------------------------------------------------------------------------

/** Sinuston als WAV-Datei im Speicher, damit die Demo keine Audiodatei braucht. */
function toneUrl(seconds: number, hertz: number): string {
  const rate = 8000
  const samples = Math.floor(seconds * rate)
  const view = new DataView(new ArrayBuffer(44 + samples * 2))
  const text = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true) // PCM, mono
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.sin((i / rate) * hertz * 2 * Math.PI) * 6000, true)
  return URL.createObjectURL(new Blob([view], { type: 'audio/wav' }))
}

if (typeof document !== 'undefined' && document.body?.dataset.demo !== undefined) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<button id="loop-a" type="button">Schleife A</button> <button id="loop-b" type="button">Schleife B</button>
     <button id="loop-stop" type="button">Stopp</button> <button id="cue" type="button">Hinweiston</button>
     <div id="player"></div> <button id="unmount" type="button">Player entfernen</button>`,
  )
  const on = (id: string, action: () => void) => document.getElementById(id)!.addEventListener('click', action)
  const [a, b, cue] = [toneUrl(1, 220), toneUrl(1, 330), toneUrl(0.2, 880)]
  on('loop-a', () => playLoop(a))
  on('loop-b', () => playLoop(b))
  on('loop-stop', stopLoop)
  on('cue', () => playCue(cue))
  const unmount = mountPlayer(document.getElementById('player')!, toneUrl(3, 440))
  on('unmount', unmount)
}

/*
 * Audio in React: Hintergrundschleife als Modul-Singleton, eigener Player mit Fortschritt, Hinweiston per Zähler
 *
 * Wozu:      Dieselben drei Aufgaben wie in audio-steuerung.ts, in React-Form: eine Hintergrundmusik, die
 *            nicht an einer Komponente hängt; ein Player, der ein <audio>-Element über ein Ref steuert;
 *            ein Hinweiston, den ein Zähler im Store auslöst.
 * Ablauf:    1. playLoop/stopLoop: Modulvariable außerhalb von React, ein Effekt startet und stoppt sie.
 *            2. AudioPlayer: Ereignisse des Elements setzen den State; während es spielt, liest eine
 *               rAF-Schleife `currentTime`; die Aufräumfunktion bricht sie ab.
 *            3. useCue: Jede Erhöhung des Zählers spielt den Ton einmal.
 * Herkunft:  YourBrand: frontend/components/ui/AudioPlayer.tsx, frontend/hooks/useHiddenZone.ts,
 *            frontend/components/HiddenEntryOverlay.tsx, frontend/hooks/useSocketBus.ts
 * Braucht:   react (geprüft mit 19.2).
 * Starten:   In ein React-Projekt legen und <Demo /> rendern (erzeugt seine Töne selbst).
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright): Player zeigt Dauer, läuft, pausiert und setzt sich am Ende zurück; die Schleife
 *            stoppt beim Schließen des Bereichs; drei Zählerschritte ergeben drei Töne.
 */
import { useEffect, useRef, useState } from 'react'

// ---- Hintergrundschleife: lebt außerhalb von React ---------------------------------------------

// Würde das Audio-Objekt in einer Komponente liegen, endete die Musik mit deren Unmount und zwei
// Komponenten hätten zwei Schleifen. Die Modulvariable gibt es genau einmal.
let loop: HTMLAudioElement | null = null

export function playLoop(src: string, volume = 0.5): void {
  if (typeof window === 'undefined') return // Server-Rendering
  stopLoop()
  loop = new Audio(src)
  loop.loop = true
  loop.volume = volume
  loop.play().catch(() => {}) // ohne Nutzeraktion lehnt der Browser ab; das ist kein Fehler der App
}

export function stopLoop(): void {
  if (!loop) return
  loop.pause()
  loop.currentTime = 0
  loop = null
}

/** Musik, solange dieser Bereich sichtbar ist. Auch beim Logout stopLoop() rufen. */
function Zone({ src }: { src: string }) {
  useEffect(() => {
    playLoop(src)
    return stopLoop // ohne Aufräumen spielt es nach dem Schließen weiter
  }, [src])
  return <p id="zone">Bereich offen, Musik läuft.</p>
}

// ---- Hinweiston über einen Zähler --------------------------------------------------------------

/**
 * Ein Ereignis („neue Nachricht“) hat keinen Zustand, den man in den Store legen könnte. Ein Zähler
 * schon: Wer den Ton auslösen will, zählt hoch, und dieser Hook reagiert auf die Änderung.
 * Ein Boolean ginge nicht, zwei Ereignisse hintereinander ergäben keine Änderung.
 */
export function useCue(tick: number, src: string): void {
  useEffect(() => {
    if (tick === 0) return // Startwert: beim ersten Rendern nicht spielen
    new Audio(src).play().catch(() => {})
  }, [tick, src])
}

// ---- Player ------------------------------------------------------------------------------------

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00' // NaN vor loadedmetadata, Infinity bei Streams
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

export function AudioPlayer({ src, label }: { src: string; label: string }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(0)

  // Zustand aus den Ereignissen des Elements, nicht aus dem eigenen Klick: Dann stimmt die Anzeige auch,
  // wenn die Medientaste pausiert oder play() abgelehnt wurde.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    const onMeta = () => setDuration(Number.isFinite(audio.duration) ? audio.duration : 0)
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    const onEnded = () => {
      audio.currentTime = 0
      setCurrentTime(0)
    }
    audio.addEventListener('loadedmetadata', onMeta)
    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('ended', onEnded)
    return () => {
      audio.removeEventListener('loadedmetadata', onMeta)
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('ended', onEnded)
    }
  }, [])

  // Neue Quelle: Anzeige zurücksetzen. Das Element lädt selbst neu und meldet die Dauer wieder.
  useEffect(() => {
    setPlaying(false)
    setCurrentTime(0)
    setDuration(0)
  }, [src])

  // rAF nur während des Abspielens. Die Aufräumfunktion läuft bei Pause (playing wird false) und beim
  // Unmount; ohne sie liefe die Schleife ewig weiter und setzte State an einer entfernten Komponente.
  useEffect(() => {
    if (!playing) return
    let frame = requestAnimationFrame(function tick() {
      if (audioRef.current) setCurrentTime(audioRef.current.currentTime)
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing])

  function toggle() {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) audio.play().catch(() => {})
    else audio.pause()
  }

  function seek(value: number) {
    const audio = audioRef.current
    if (!audio || !duration) return
    audio.currentTime = value
    setCurrentTime(value)
  }

  return (
    <div className="audio-player">
      {/* Ohne `controls` zeigt der Browser nichts an; preload="metadata" lädt nur die Dauer. */}
      <audio ref={audioRef} src={src} preload="metadata" />
      <button type="button" onClick={toggle} aria-label={playing ? 'Pause' : label}>
        {playing ? '⏸' : '▶'}
      </button>
      {/* Ein echter Regler statt eines klickbaren <div>: per Tastatur bedienbar. */}
      <input type="range" min={0} max={duration || 1} step="any" value={currentTime} onChange={(event) => seek(Number(event.target.value))} aria-label="Position" />
      <span className="time">
        {formatTime(currentTime)} / {formatTime(duration)}
      </span>
    </div>
  )
}

// ---- Demo --------------------------------------------------------------------------------------

/** Sinuston als WAV im Speicher, damit die Demo keine Audiodatei braucht. */
function toneUrl(seconds: number, hertz: number): string {
  const rate = 8000
  const samples = Math.floor(seconds * rate)
  const view = new DataView(new ArrayBuffer(44 + samples * 2))
  const text = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) view.setInt16(44 + i * 2, Math.sin((i / rate) * hertz * 2 * Math.PI) * 6000, true)
  return URL.createObjectURL(new Blob([view], { type: 'audio/wav' }))
}

export function Demo() {
  // useState mit Funktion: Die Töne werden einmal erzeugt, nicht bei jedem Rendern.
  const [urls] = useState(() => ({ voice: toneUrl(2, 440), music: toneUrl(1, 220), cue: toneUrl(0.2, 880) }))
  const [open, setOpen] = useState(false)
  const [cueTick, setCueTick] = useState(0) // in der App liegt dieser Zähler im Store
  useCue(cueTick, urls.cue)

  return (
    <div>
      <AudioPlayer src={urls.voice} label="Sprachnachricht abspielen" />
      <button type="button" id="zone-toggle" onClick={() => setOpen(!open)}>
        Bereich {open ? 'schließen' : 'öffnen'}
      </button>
      {open && <Zone src={urls.music} />}
      <button type="button" id="cue" onClick={() => setCueTick((n) => n + 1)}>
        Neue Nachricht
      </button>
    </div>
  )
}

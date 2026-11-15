/*
 * Echtzeit-Spiel: erst Listener anmelden, dann „bereit“ melden; Phase zusätzlich in einem Ref
 *
 * Wozu:      Zwei Spieler warten auf ein Startsignal vom Server. Meldet sich ein Client „bereit“, bevor sein
 *            Listener hängt, kann das Signal schon unterwegs sein und geht verloren (Race). Außerdem sehen
 *            Socket-Callbacks, die einmal registriert wurden, nur den React-Zustand von damals.
 * Ablauf:    1. Lobby: Klick auf „Bereit“ setzt den eigenen Haken sofort (optimistisch), der Server bestätigt
 *               per Broadcast `game:state`.
 *            2. Sind beide bereit, meldet der Server `in_game`. Der Countdown startet nur beim Übergang aus
 *               „waiting“. Ob wir noch in „waiting“ sind, liest der Callback aus `phaseRef`, nicht aus `phase`.
 *            3. Nach dem Countdown wird <ReactionRound> eingehängt. Ihr Effekt registriert ZUERST `game:go`
 *               und sendet DANACH `game:mounted`.
 *            4. Der Server schickt `game:go` erst, wenn beide `game:mounted` gemeldet haben.
 *            5. Ab `game:go` läuft ein Millisekunden-Zähler über requestAnimationFrame bis zum Klick.
 * Herkunft:  YourBrand: frontend/components/(intern)/games/ReactionGame.tsx, frontend/components/(intern)/GameOverlay.tsx
 * Braucht:   react 19, react-dom 19, socket.io-client 4.8 (Server: socket.io 4.8); zum Bauen esbuild.
 * Starten:   1. Server-Gegenstück (unten im Kommentar) als server.mjs speichern: node server.mjs
 *            2. npx esbuild socket-bereit-handshake.tsx --bundle --outfile=app.js
 *            3. Seite mit <div id="root"></div><script src="app.js"></script> in zwei Tabs öffnen:
 *               http://localhost:4010/?me=a  und  http://localhost:4010/?me=b
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle + dem Server unten, zwei Playwright-Seiten (Chromium):
 *            beide klicken „Bereit“, Countdown läuft genau einmal, beide sehen „JETZT!“, Klick liefert Zeit,
 *            keine Konsolenfehler. Zusätzlich tsc --noEmit --strict --jsx react-jsx.
 *
 * Server-Gegenstück (verkleinert, ein Spiel, Node + socket.io):
 *
 *   import { createServer } from 'node:http'
 *   import { readFileSync } from 'node:fs'
 *   import { Server } from 'socket.io'
 *   const http = createServer((req, res) => req.url.startsWith('/app.js')
 *     ? res.end(readFileSync('app.js'))
 *     : res.setHeader('content-type', 'text/html').end('<div id="root"></div><script src="/app.js"></script>'))
 *   const io = new Server(http)
 *   const ready = new Set(), mounted = new Set()
 *   io.on('connection', (s) => {
 *     const me = s.handshake.auth.userId
 *     s.on('lobby:ready', () => {
 *       ready.add(me)
 *       io.emit('game:state', { readyIds: [...ready], state: ready.size === 2 ? 'in_game' : 'waiting' })
 *     })
 *     s.on('game:mounted', () => {
 *       mounted.add(me)                       // erst wenn BEIDE Listener hängen, wird gestartet
 *       if (mounted.size === 2) setTimeout(() => io.emit('game:go'), 500 + Math.random() * 1500)
 *     })
 *     s.on('game:click', (ms) => io.emit('game:result', { userId: me, ms }))
 *   })
 *   http.listen(4010)
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { io, type Socket } from 'socket.io-client'

type Phase = 'waiting' | 'countdown' | 'playing'
type GameState = { readyIds: string[]; state: 'waiting' | 'in_game' }

const COUNTDOWN_SECONDS = 3

export function GameOverlay({ socket, me }: { socket: Socket; me: string }) {
  const [phase, setPhase] = useState<Phase>('waiting')
  const [readyIds, setReadyIds] = useState<string[]>([])
  const [countdown, setCountdown] = useState(COUNTDOWN_SECONDS)

  // Der Socket-Effekt unten läuft nur einmal. Sein Callback würde `phase` für immer als 'waiting' sehen
  // (veraltete Closure). Ein Ref ist ein stabiles Kästchen, in dem immer der aktuelle Wert liegt.
  const phaseRef = useRef<Phase>(phase)
  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const startCountdown = useCallback(() => {
    // Ref sofort umstellen, nicht erst im nächsten Render: Kommen zwei Broadcasts direkt hintereinander,
    // sieht der zweite schon 'countdown' und startet keinen zweiten Timer.
    phaseRef.current = 'countdown'
    setPhase('countdown')
    let remaining = COUNTDOWN_SECONDS
    setCountdown(remaining)
    timerRef.current = setInterval(() => {
      remaining -= 1
      setCountdown(remaining)
      if (remaining <= 0) {
        clearInterval(timerRef.current!)
        setPhase('playing')
      }
    }, 1000)
  }, [])

  useEffect(() => {
    function onState(data: GameState) {
      setReadyIds(data.readyIds)
      // Der Server sendet `in_game` bei jedem späteren Broadcast wieder mit. Nur der Übergang aus
      // 'waiting' darf den Countdown starten, sonst springt das Spiel mitten im Zug zurück.
      if (data.state === 'in_game' && phaseRef.current === 'waiting') startCountdown()
    }
    socket.on('game:state', onState)
    return () => {
      socket.off('game:state', onState)
      // Im Original fehlte das: ohne clearInterval tickt der Timer nach dem Unmount weiter.
      if (timerRef.current) clearInterval(timerRef.current)
    }
  }, [socket, startCountdown])

  function handleReady() {
    // Optimistisch: der eigene Haken erscheint sofort, der Broadcast überschreibt die Liste gleich darauf
    // mit dem Stand des Servers. Schlägt das Senden fehl, müsste man den Haken wieder entfernen.
    setReadyIds((ids) => (ids.includes(me) ? ids : [...ids, me]))
    socket.emit('lobby:ready')
  }

  if (phase === 'playing') return <ReactionRound socket={socket} me={me} />
  if (phase === 'countdown') return <p data-testid="countdown">Start in {countdown}</p>
  return (
    <div>
      <p data-testid="ready-count">{readyIds.length} von 2 bereit</p>
      <button onClick={handleReady} disabled={readyIds.includes(me)}>
        Bereit
      </button>
    </div>
  )
}

function ReactionRound({ socket, me }: { socket: Socket; me: string }) {
  const [state, setState] = useState<'wait' | 'go' | 'done'>('wait')
  const [displayMs, setDisplayMs] = useState(0)
  const [times, setTimes] = useState<Record<string, number>>({})
  const goAt = useRef(0)
  const frame = useRef(0)

  useEffect(() => {
    function onGo() {
      setState('go')
      goAt.current = performance.now()
      // Laufender Zähler: rAF statt setInterval, weil die Anzeige ohnehin nur pro Bild neu gezeichnet wird.
      const tick = () => {
        setDisplayMs(Math.floor(performance.now() - goAt.current))
        frame.current = requestAnimationFrame(tick)
      }
      frame.current = requestAnimationFrame(tick)
    }
    function onResult(r: { userId: string; ms: number }) {
      setTimes((t) => ({ ...t, [r.userId]: r.ms }))
    }

    // Reihenfolge ist das Muster: ERST zuhören, DANN „bin da“ sagen. Umgekehrt kann der Server
    // `game:go` schicken, während hier noch niemand zuhört, und der Spieler wartet ewig.
    socket.on('game:go', onGo)
    socket.on('game:result', onResult)
    socket.emit('game:mounted')

    return () => {
      socket.off('game:go', onGo)
      socket.off('game:result', onResult)
      cancelAnimationFrame(frame.current)
    }
  }, [socket])

  function handleClick() {
    if (state !== 'go') return // Frühstart zählt nicht
    cancelAnimationFrame(frame.current)
    const elapsed = Math.floor(performance.now() - goAt.current)
    setDisplayMs(elapsed)
    setState('done')
    socket.emit('game:click', elapsed)
  }

  return (
    <div>
      <button data-testid="pad" onClick={handleClick}>
        {state === 'wait' ? 'Warten …' : state === 'go' ? 'JETZT!' : 'Fertig'}
      </button>
      <p data-testid="ms">{displayMs} ms</p>
      <p data-testid="times">{Object.entries(times).map(([id, ms]) => `${id}: ${ms} ms`).join(', ')}</p>
    </div>
  )
}

// Demo: ?me=a bzw. ?me=b in der Adresse wählt den Spieler.
if (typeof document !== 'undefined') {
  const me = new URLSearchParams(location.search).get('me') ?? 'a'
  const socket = io({ auth: { userId: me } })
  createRoot(document.getElementById('root')!).render(<GameOverlay socket={socket} me={me} />)
}

/*
 * Socket-Verteiler benutzen: App-Hülle startet den Bus, Seiten lesen nur aus Stores
 *
 * Wozu:      Zeigt die Gegenseite zu socket-event-bus-hook.ts: wo der Hook hängt und wie Komponenten an
 *            Echtzeit-Daten kommen, ohne selbst einen Socket anzufassen.
 * Ablauf:    1. `useBootstrap()` lädt einmal das Profil und meldet `isReady`.
 *            2. `AppShell` ruft `useSocketBus(isReady)` auf. Das ist die einzige Stelle mit Socket.
 *            3. `useAlertSound()` spielt bei jedem neuen Tick einen Ton.
 *            4. `ChatPage` meldet sich als „offenes Gespräch“ an, holt Nachrichten aus dem Postfach
 *               `pendingMessages` in ihre eigene Liste und leert das Postfach.
 * Herkunft:  YourBrand: frontend/components/AuthProvider.tsx, frontend/hooks/useBootstrap.ts,
 *            frontend/hooks/useSocketBus.ts (Ton-Effekt)
 * Braucht:   react 19, react-dom 19, zustand 5, socket.io-client 4.8; esbuild zum Bauen;
 *            die Nachbardatei socket-event-bus-hook.ts.
 * Starten:   npx esbuild socket-event-bus-hook.tsx --bundle --format=esm "--external:node:*" --outfile=app.js
 *            (ESM und --external, weil die Node-Demo am Ende der .ts-Datei `import.meta.main` und
 *            `node:assert` benutzt; im Browser wird dieser Zweig nie betreten)
 *            und app.js (Content-Type text/javascript) von einem socket.io-Server ausliefern lassen, der nach dem Verbinden z. B. sendet:
 *              socket.emit('user_typing', { userId: 'other', conversationId: 'c1' })
 *              socket.emit('new_message', { id: 'm1', conversationId: 'c1', senderId: 'other', text: 'Hallo' })
 *              socket.emit('ticket.new')
 *            Seite: <div id="root"></div><script type="module" src="app.js"></script>
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle, lokalem socket.io-Server (sendet genau diese drei
 *            Ereignisse) und Playwright/Chromium: Tipp-Anzeige erscheint und verschwindet, Nachricht steht
 *            einmal in der Liste, Tick zählt auf 1, eine Verbindung bleibt offen, keine Konsolenfehler.
 */
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  type Message,
  useChatStore,
  useNoticeStore,
  useSessionStore,
  useSocketBus,
} from './socket-event-bus-hook.ts'

// Platzhalter für den Profil-Abruf der echten App.
const loadProfile = (): Promise<{ id: string }> => Promise.resolve({ id: 'me' })

function useBootstrap(): { isReady: boolean } {
  const [isReady, setIsReady] = useState(false)
  // Im Strict Mode führt React Effekte in der Entwicklung zweimal aus. Das Ref überlebt den zweiten
  // Durchlauf und verhindert den doppelten Abruf. Achtung: Das geht nur, weil der Effekt KEINE
  // Aufräumfunktion hat. Mit einem Abbruch im Cleanup würde der erste Lauf abgebrochen und der zweite
  // übersprungen, und die App bliebe für immer im Ladezustand.
  const hasFetched = useRef(false)
  useEffect(() => {
    if (hasFetched.current) return
    hasFetched.current = true
    loadProfile()
      .then((profile) => {
        useSessionStore.setState({ userId: profile.id })
        setIsReady(true)
      })
      .catch(() => {
        /* nicht angemeldet: kein Socket */
      })
  }, [])
  return { isReady }
}

// Stilles, leeres WAV als Daten-URL, damit die Demo keine Datei braucht.
const ALERT_SOUND = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='

function useAlertSound(): void {
  const tick = useNoticeStore((s) => s.alertTick)
  useEffect(() => {
    if (tick === 0) return // Startwert ist kein Ereignis
    // Browser erlauben Ton erst nach einer Nutzeraktion. `play()` gibt dann ein abgelehntes Promise
    // zurück; ohne `.catch` wäre das ein unbehandelter Fehler in der Konsole.
    new Audio(ALERT_SOUND).play().catch(() => console.warn('Ton blockiert (Autoplay-Sperre)'))
  }, [tick])
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const banned = useSessionStore((s) => s.banned)
  const unread = useNoticeStore((s) => s.unread)
  const tick = useNoticeStore((s) => s.alertTick)
  const { isReady } = useBootstrap()
  useSocketBus(isReady)
  useAlertSound()

  if (banned) return <p>Dein Konto ist gesperrt.</p>
  return (
    <>
      <header data-testid="bell">
        Ungelesen: {unread} · Alarm-Ticks: {tick}
      </header>
      {children}
    </>
  )
}

export function ChatPage({ conversationId }: { conversationId: string }) {
  const [messages, setMessages] = useState<Message[]>([])
  const pending = useChatStore((s) => s.pendingMessages)
  const partnerTyping = useChatStore((s) => s.partnerTyping)

  // Der Bus muss wissen, welches Gespräch offen ist (Glocke ja/nein, Tipp-Anzeige).
  useEffect(() => {
    useSessionStore.setState({ activeConversationId: conversationId })
    return () => useSessionStore.setState({ activeConversationId: null })
  }, [conversationId])

  // Postfach leeren: übernehmen, was zu diesem Gespräch gehört, dann die Liste im Store löschen.
  // Die Seite hält ihre Nachrichten selbst (hier per useState), der Store ist nur der Briefkasten.
  useEffect(() => {
    if (pending.length === 0) return
    const mine = pending.filter((m) => m.conversationId === conversationId)
    // Nach id entdoppeln: Dieselbe Nachricht kann zusätzlich über die Antwort auf das eigene Senden kommen.
    setMessages((prev) => [...prev, ...mine.filter((m) => !prev.some((p) => p.id === m.id))])
    useChatStore.getState().clearPendingMessages()
  }, [pending, conversationId])

  return (
    <main>
      <ul data-testid="messages">
        {messages.map((m) => (
          <li key={m.id}>{m.text}</li>
        ))}
      </ul>
      {partnerTyping && <p data-testid="typing">schreibt …</p>}
    </main>
  )
}

// Demo
if (typeof document !== 'undefined') {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppShell>
        <ChatPage conversationId="c1" />
      </AppShell>
    </StrictMode>,
  )
}

/*
 * Ein Hook als Socket-Verteiler: Ereignistabelle schreibt in Stores
 *
 * Wozu:      Wenn jede Seite selbst `socket.on(...)` aufruft, gibt es doppelte Listener, vergessene Abmeldungen
 *            und Ereignisse, die niemand hört, weil die Seite gerade nicht offen ist. Hier hört genau eine
 *            Stelle zu und legt alles in Stores ab; Seiten lesen nur noch aus den Stores.
 * Ablauf:    1. `useSocketBus(isReady)` verbindet einmal, sobald die App bereit ist (Profil geladen).
 *            2. Eine Tabelle `Ereignisname → Handler` wird in einer Schleife registriert.
 *            3. Handler lesen den aktuellen Zustand über `store.getState()` und schreiben nur in Stores.
 *            4. Die offene Chat-Seite holt neue Nachrichten aus `pendingMessages` ab und leert die Liste.
 *            5. Einmalige Nebenwirkungen (Ton abspielen) hängen an einem hochzählenden „Tick“ im Store.
 *            6. Beim Unmount: Verbindung trennen, laufenden Tipp-Timer löschen.
 * Herkunft:  YourBrand: frontend/hooks/useSocketBus.ts, frontend/lib/store/conversationStore.ts,
 *            frontend/lib/store/notificationStore.ts
 * Braucht:   react 19, zustand 5, socket.io-client 4.8. Nutzung in Komponenten: socket-event-bus-hook.tsx
 * Starten:   npm i react zustand socket.io-client && node socket-event-bus-hook.ts
 *            (die Demo prüft die Handler-Tabelle ohne Server und ohne React)
 * Geprüft:   ja, am 2026-11-15 mit `node socket-event-bus-hook.ts` (Node 22.23) und tsc --noEmit --strict;
 *            der Hook selbst lief im Browser-Test der .tsx-Datei mit.
 */
import { useEffect } from 'react'
import { io } from 'socket.io-client'
import { create } from 'zustand'

export type Message = { id: string; conversationId: string; senderId: string; text: string }

// --- Stores: der einzige Ort, an dem Echtzeit-Daten landen --------------------------------------------

type SessionState = { userId: string | null; banned: boolean; activeConversationId: string | null }
export const useSessionStore = create<SessionState>()(() => ({
  userId: null,
  banned: false,
  activeConversationId: null,
}))

type ChatState = {
  pendingMessages: Message[] // Postfach für die offene Chat-Seite
  partnerTyping: boolean
  pushPendingMessage: (m: Message) => void
  clearPendingMessages: () => void
  setPartnerTyping: (v: boolean) => void
}
export const useChatStore = create<ChatState>()((set) => ({
  pendingMessages: [],
  partnerTyping: false,
  pushPendingMessage: (m) => set((s) => ({ pendingMessages: [...s.pendingMessages, m] })),
  clearPendingMessages: () => set({ pendingMessages: [] }),
  setPartnerTyping: (v) => set({ partnerTyping: v }),
}))

type NoticeState = { unread: number; alertTick: number; addUnread: () => void; bumpAlertTick: () => void }
export const useNoticeStore = create<NoticeState>()((set) => ({
  unread: 0,
  // „Ereignis als Zustand“: Ein Store kennt nur Zustand, kein „jetzt ist etwas passiert“. Der Zähler
  // ändert sich bei jedem Ereignis, ein `useEffect` mit dem Zähler als Abhängigkeit läuft dann genau
  // einmal pro Ereignis. Ein Boolean ginge nicht: zweimal `true` hintereinander ändert nichts.
  alertTick: 0,
  addUnread: () => set((s) => ({ unread: s.unread + 1 })),
  bumpAlertTick: () => set((s) => ({ alertTick: s.alertTick + 1 })),
}))

// --- Die Tabelle ---------------------------------------------------------------------------------------

const TYPING_HIDE_MS = 3000

export function createHandlers(typingHideMs = TYPING_HIDE_MS) {
  let typingTimer: ReturnType<typeof setTimeout> | null = null
  const stopTypingTimer = () => {
    if (typingTimer) clearTimeout(typingTimer)
    typingTimer = null
  }

  // Die Handler werden einmal gebaut und leben so lange wie die Verbindung. Würden sie Werte aus einem
  // Hook (`useStore(...)`) benutzen, sähen sie für immer den Stand vom ersten Render. `getState()` liest
  // bei jedem Aufruf frisch, das Problem der veralteten Closure gibt es so gar nicht.
  const handlers: Record<string, (data: any) => void> = {
    new_message: (msg: Message) => {
      const { activeConversationId, userId } = useSessionStore.getState()
      const isOpen = msg.conversationId === activeConversationId
      if (isOpen) {
        // Wer gerade gesendet hat, tippt nicht mehr: Anzeige sofort weg, nicht erst nach dem Timeout.
        stopTypingTimer()
        useChatStore.getState().setPartnerTyping(false)
      }
      useChatStore.getState().pushPendingMessage(msg)
      // Glocke nur für fremde Nachrichten in einem Gespräch, das nicht offen ist.
      if (msg.senderId !== userId && !isOpen) useNoticeStore.getState().addUnread()
    },

    user_typing: ({ userId, conversationId }: { userId: string; conversationId: string }) => {
      const session = useSessionStore.getState()
      if (conversationId !== session.activeConversationId || userId === session.userId) return
      useChatStore.getState().setPartnerTyping(true)
      // Es gibt kein „hat aufgehört zu tippen“-Ereignis. Jedes Tipp-Signal verlängert die Anzeige,
      // bleibt es aus, verschwindet sie von selbst.
      stopTypingTimer()
      typingTimer = setTimeout(() => useChatStore.getState().setPartnerTyping(false), typingHideMs)
    },

    'user.banned': () => useSessionStore.setState({ banned: true }),
    'user.unbanned': () => useSessionStore.setState({ banned: false }),

    'ticket.new': () => {
      useNoticeStore.getState().addUnread()
      useNoticeStore.getState().bumpAlertTick()
    },
  }

  return { handlers, dispose: stopTypingTimer }
}

// --- Der Hook: einmal ganz oben in der App aufrufen -----------------------------------------------------

export function useSocketBus(isReady: boolean, url?: string): void {
  useEffect(() => {
    // Erst verbinden, wenn die Anmeldung feststeht. Sonst lehnt der Server den Handshake ab.
    if (!isReady) return

    // Im Original kommt der Socket aus einem Modul-Singleton (siehe Eintrag socket-singleton).
    const socket = url ? io(url) : io()
    const { handlers, dispose } = createHandlers()
    for (const [event, handler] of Object.entries(handlers)) socket.on(event, handler)

    return () => {
      // `disconnect()` entfernt die Verbindung samt Listenern. Der Timer gehört nicht zum Socket und
      // muss eigens gelöscht werden, sonst schreibt er nach dem Logout noch in den Store.
      socket.disconnect()
      dispose()
    }
  }, [isReady, url])
}

// ---------------------------------------------------------------------------------------------------
// Demo: Die Tabelle ist ohne Socket und ohne React prüfbar, weil sie nur Stores anfasst.
if (import.meta.main) {
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  useSessionStore.setState({ userId: 'me', activeConversationId: 'c1' })
  const { handlers, dispose } = createHandlers(40)

  handlers.user_typing({ userId: 'other', conversationId: 'c1' })
  assert.equal(useChatStore.getState().partnerTyping, true)
  handlers.new_message({ id: 'm1', conversationId: 'c1', senderId: 'other', text: 'hi' })
  assert.equal(useChatStore.getState().partnerTyping, false, 'Nachricht beendet die Tipp-Anzeige sofort')
  assert.equal(useNoticeStore.getState().unread, 0, 'offenes Gespräch: keine Glocke')

  handlers.new_message({ id: 'm2', conversationId: 'c2', senderId: 'other', text: 'anderes Gespräch' })
  assert.equal(useNoticeStore.getState().unread, 1)
  assert.equal(useChatStore.getState().pendingMessages.length, 2)

  handlers.user_typing({ userId: 'other', conversationId: 'c1' })
  await sleep(80)
  assert.equal(useChatStore.getState().partnerTyping, false, 'Anzeige läuft von selbst ab')

  // Der Handler liest den Store bei jedem Aufruf neu: Wechsel des Gesprächs wirkt sofort.
  useSessionStore.setState({ activeConversationId: 'c2' })
  handlers.user_typing({ userId: 'other', conversationId: 'c2' })
  assert.equal(useChatStore.getState().partnerTyping, true)

  handlers['ticket.new'](undefined)
  handlers['ticket.new'](undefined)
  assert.equal(useNoticeStore.getState().alertTick, 2, 'zwei Ereignisse, zwei Ticks')

  dispose()
  console.log('ok: Handler-Tabelle schreibt in die Stores')
}

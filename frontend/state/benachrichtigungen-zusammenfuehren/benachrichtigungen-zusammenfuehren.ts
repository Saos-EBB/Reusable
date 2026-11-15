/*
 * Benachrichtigungs-Store: eingehende Ereignisse zusammenfassen statt stapeln
 *
 * Wozu:      Kommen zehn Chat-Nachrichten aus derselben Unterhaltung, soll die Glocke nicht zehn Zeilen
 *            zeigen, sondern eine Zeile "10 neue Nachrichten". Die Regel dafür steht in einer reinen
 *            Funktion, der Store ruft sie nur auf.
 * Ablauf:    1. mergeNotification(liste, neu) sucht eine passende UNGELESENE Zeile (gleiche Unterhaltung
 *               bzw. gleiche Art) und zählt sie hoch; sonst kommt das Ereignis vorn dazu.
 *            2. Jede Store-Aktion baut eine neue Liste und berechnet unreadCount daraus neu.
 *            3. replaceFromServer() ersetzt die Liste durch die Server-Antwort, behält aber lokal erzeugte
 *               Einträge (local: true), die der Server nicht kennt.
 *            4. appendPage() hängt ältere Seiten hinten an und überspringt bekannte IDs.
 *            5. Ist die Unterhaltung gerade offen (activeConversationId), wird gar nichts gemeldet.
 * Herkunft:  YourBrand: frontend/lib/store/notificationStore.ts
 * Braucht:   zustand 5 (hier zustand/vanilla, damit die Demo ohne React läuft; in React: create() statt createStore())
 * Starten:   npm i zustand && node benachrichtigungen-zusammenfuehren.ts
 * Geprüft:   ja, am 2026-11-15 mit node benachrichtigungen-zusammenfuehren.ts (Node 22, zustand 5) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict' // nur für die Demo am Dateiende
import { createStore } from 'zustand/vanilla'

export interface Notification {
  id: string
  type: 'message' | 'request' | 'system' | 'info'
  text: string
  read: boolean
  createdAt: string
  /** Wie viele Ereignisse in dieser Zeile stecken. */
  count?: number
  conversationId?: string
  /** IDs der Ereignisse, die in diese Zeile hineingezählt wurden (für die Duplikat-Erkennung). */
  mergedIds?: string[]
  /** Im Browser erzeugt, der Server hat keinen Datensatz dazu. */
  local?: true
}

const messagesText = (n: number) => (n === 1 ? '1 neue Nachricht' : `${n} neue Nachrichten`)
const requestsText = (n: number) => (n === 1 ? '1 neue Kontaktanfrage' : `${n} neue Kontaktanfragen`)

/**
 * Rein: gleiche Eingabe, gleiche Ausgabe, die alte Liste bleibt unverändert. Deshalb ohne Store testbar.
 * Zusammengefasst wird nur mit UNGELESENEN Zeilen: eine gelesene Zeile wieder hochzuzählen würde sie
 * heimlich wieder "neu" machen, ohne dass der Zähler stimmt.
 */
export function mergeNotification(existing: Notification[], incoming: Notification): Notification[] {
  // Dasselbe Ereignis zweimal (Socket-Reconnect, doppelter Listener) darf nichts hochzählen.
  // Im Original stand diese Prüfung erst ganz unten und verglich nur die Zeilen-ID; ein Duplikat erhöhte
  // also den Nachrichten-Zähler. Eine zusammengefasste Zeile trägt die ID des ERSTEN Ereignisses, deshalb
  // merkt sie sich zusätzlich die IDs aller hineingezählten Ereignisse.
  if (existing.some((n) => n.id === incoming.id || n.mergedIds?.includes(incoming.id))) return existing

  if (incoming.type === 'message' && incoming.conversationId) {
    const idx = existing.findIndex(
      (n) => n.type === 'message' && !n.read && n.conversationId === incoming.conversationId,
    )
    if (idx !== -1) return bump(existing, idx, 1, incoming, messagesText)
  }

  if (incoming.type === 'request') {
    // Der Server darf selbst schon gebündelt melden (count: 3).
    const add = incoming.count ?? 1
    const idx = existing.findIndex((n) => n.type === 'request' && !n.read)
    if (idx !== -1) return bump(existing, idx, add, incoming, requestsText)
    return [{ ...incoming, count: add, text: requestsText(add) }, ...existing]
  }

  // Systemmeldung: immer nur die neueste zeigen.
  if (incoming.type === 'system') return [incoming, ...existing.filter((n) => n.type !== 'system')]

  return [{ ...incoming, count: 1 }, ...existing]
}

function bump(list: Notification[], idx: number, add: number, incoming: Notification, text: (n: number) => string): Notification[] {
  const prev = list[idx]!
  const count = (prev.count ?? 1) + add
  const next = [...list]
  // Die ID der alten Zeile bleibt: "als gelesen markieren" trifft weiter dieselbe Zeile.
  next[idx] = { ...prev, count, text: text(count), createdAt: incoming.createdAt, mergedIds: [...(prev.mergedIds ?? []), incoming.id] }
  return next
}

interface NotificationState {
  notifications: Notification[]
  unreadCount: number
  activeConversationId: string | null
  receive: (n: Notification) => void
  replaceFromServer: (fresh: Notification[]) => void
  appendPage: (older: Notification[]) => void
  markRead: (id: string) => void
  setActiveConversation: (id: string | null) => void
}

// unreadCount wird nie einzeln hoch- oder runtergezählt, sondern immer aus der Liste abgeleitet.
// Ein eigener Zähler läuft früher oder später auseinander (Duplikat, Zusammenfassung, Löschen).
const withCount = (notifications: Notification[]) => ({
  notifications,
  unreadCount: notifications.filter((n) => !n.read).length,
})

export const notificationStore = createStore<NotificationState>()((set) => ({
  notifications: [],
  unreadCount: 0,
  activeConversationId: null,

  receive: (n) =>
    set((s) => {
      // Der offene Chat zeigt die Nachricht ohnehin; eine Glocke dazu wäre Lärm.
      if (n.type === 'message' && n.conversationId && n.conversationId === s.activeConversationId) return s
      return withCount(mergeNotification(s.notifications, n))
    }),

  replaceFromServer: (fresh) =>
    set((s) => {
      const serverIds = new Set(fresh.map((n) => n.id))
      // Ohne diesen Filter verschwänden lokale Hinweise bei jedem Nachladen.
      const keptLocal = s.notifications.filter((n) => n.local && !serverIds.has(n.id))
      return withCount([...fresh, ...keptLocal])
    }),

  appendPage: (older) =>
    set((s) => {
      // Zwischen zwei Seitenabrufen können neue Zeilen dazugekommen sein; dann verschiebt sich die
      // Seitengrenze und die nächste Seite bringt Bekanntes noch einmal mit.
      const known = new Set(s.notifications.map((n) => n.id))
      return withCount([...s.notifications, ...older.filter((n) => !known.has(n.id))])
    }),

  markRead: (id) => set((s) => withCount(s.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)))),

  setActiveConversation: (id) => set({ activeConversationId: id }),
}))

// ---------- Demo ----------
if (import.meta.main) {
  const s = () => notificationStore.getState()
  const msg = (id: string, conversationId: string): Notification => ({
    id, type: 'message', text: 'Neue Nachricht', read: false, createdAt: `2026-01-01T00:00:0${id.length}Z`, conversationId,
  })

  s().receive(msg('m1', 'c1'))
  s().receive(msg('m2', 'c1'))
  s().receive(msg('m2', 'c1')) // Duplikat
  s().receive(msg('m3', 'c2'))
  assert.equal(s().notifications.length, 2)
  assert.equal(s().notifications.find((n) => n.conversationId === 'c1')?.text, '2 neue Nachrichten')
  assert.equal(s().unreadCount, 2)

  // Gelesene Zeile wird nicht weitergezählt, die nächste Nachricht macht eine neue Zeile auf.
  s().markRead('m1')
  s().receive(msg('m4', 'c1'))
  assert.equal(s().notifications.length, 3)
  assert.equal(s().unreadCount, 2)

  // Offener Chat: keine Meldung.
  s().setActiveConversation('c2')
  s().receive(msg('m5', 'c2'))
  assert.equal(s().notifications.find((n) => n.conversationId === 'c2')?.count, 1)

  // Anfragen: eine Zeile für alle.
  s().receive({ id: 'r1', type: 'request', text: '', read: false, createdAt: 't' })
  s().receive({ id: 'r2', type: 'request', text: '', read: false, createdAt: 't', count: 2 })
  assert.equal(s().notifications[0]?.text, '3 neue Kontaktanfragen')

  // Server-Antwort ersetzt alles außer lokalen Einträgen; ältere Seite ohne Doppelte.
  s().receive({ id: 'x1', type: 'info', text: 'Nur im Browser', read: false, createdAt: 't', local: true })
  s().replaceFromServer([msg('s1', 'c9')])
  assert.deepEqual(s().notifications.map((n) => n.id), ['s1', 'x1'])
  s().appendPage([msg('s1', 'c9'), msg('s0', 'c8')])
  assert.deepEqual(s().notifications.map((n) => n.id), ['s1', 'x1', 's0'])
  assert.equal(s().unreadCount, 3)
  console.log('ok: zusammengefasst, Duplikate ignoriert, lokale Einträge behalten')
}

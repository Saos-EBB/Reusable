/*
 * Toast-Warteschlange: Store mit Liste, Anzeige mit Auto-Schließen (Vanilla-Fassung)
 *
 * Wozu:      Kurze Meldungen ("Gespeichert", "Neue Nachricht von …") sollen von überall ausgelöst werden können,
 *            auch aus Code ohne Bezug zur Oberfläche (Socket-Handler, fetch-Wrapper). Der Auslöser kennt nur
 *            show(); wo und wie lange die Meldung steht, weiß allein die Anzeige.
 * Ablauf:    1. Der Store hält eine Liste von Toasts und kennt nur show() und dismiss().
 *            2. Jeder Toast bekommt beim Anlegen eine feste ID aus einem Zähler.
 *            3. Die Anzeige abonniert den Store und gleicht den Container mit der Liste ab: für neue IDs entsteht
 *               ein Element, für verschwundene IDs wird es entfernt. Vorhandene Elemente bleiben unangetastet.
 *            4. Beim Anlegen eines Elements startet SEIN Timer (5 s), der dismiss(id) ruft; beim Entfernen wird er gelöscht.
 *            5. Ein Link wird nur gesetzt, wenn safeHref() ihn als relativ oder http(s) anerkennt.
 * Herkunft:  eigenes Projekt (privat): frontend/src/store/toast.ts, frontend/src/components/layout/Toasts.tsx;
 *            YourBrand: frontend/lib/store/toastStore.ts, frontend/components/ui/ToastNotification.tsx
 * Braucht:   nichts (TypeScript 6 zum Übersetzen); Seite: toast-queue.html, toast-queue.css
 * Starten:   npx tsc --target es2022 --module es2022 toast-queue.ts, dann toast-queue.html im Browser öffnen
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict und Playwright (headless Chromium): zwei Toasts stapeln,
 *            Schließen-Knopf, Auto-Schließen nach 5 s, ältere Timer laufen beim Hinzufügen weiter, keine Konsolenfehler
 */

interface Toast {
  id: number
  text: string
  // optionaler Verweis ("Zum Chat →")
  href?: string
  linkText?: string
}

type ToastInput = Omit<Toast, 'id'>
type Listener = (toasts: readonly Toast[]) => void

// ---------------------------------------------------------------- Store: nur Daten, kein DOM, keine Timer
function createToastStore() {
  let toasts: readonly Toast[] = []
  let nextId = 1
  const listeners = new Set<Listener>()
  const set = (next: readonly Toast[]): void => {
    toasts = next
    listeners.forEach((listener) => listener(toasts))
  }
  return {
    // Die ID vergibt der Store, nicht der Aufrufer: zwei gleiche Texte sind trotzdem zwei Toasts
    show(toast: ToastInput): number {
      const id = nextId++
      set([...toasts, { ...toast, id }])
      return id
    },
    dismiss(id: number): void {
      // Kein Fehler, wenn die ID schon weg ist: Knopf und Timer dürfen beide feuern
      if (toasts.some((t) => t.id === id)) set(toasts.filter((t) => t.id !== id))
    },
    subscribe(listener: Listener): () => void {
      listeners.add(listener)
      listener(toasts)
      return () => { listeners.delete(listener) }
    },
  }
}

type ToastStore = ReturnType<typeof createToastStore>

// ---------------------------------------------------------------- Anzeige
const AUTO_DISMISS_MS = 5000

function mountToasts(container: HTMLElement, store: ToastStore, autoDismissMs = AUTO_DISMISS_MS): () => void {
  // Pro sichtbarem Toast: sein Element und sein Timer. Der Timer hängt am Element, nicht am Store,
  // denn "wie lange sichtbar" ist Sache der Anzeige (eine zweite Anzeige könnte es anders halten).
  const mounted = new Map<number, { element: HTMLElement; timer: ReturnType<typeof setTimeout> }>()

  const unsubscribe = store.subscribe((toasts) => {
    const wanted = new Set(toasts.map((t) => t.id))

    for (const [id, entry] of mounted) {
      if (wanted.has(id)) continue
      clearTimeout(entry.timer) // sonst feuert der Timer später auf einen längst geschlossenen Toast
      entry.element.remove()
      mounted.delete(id)
    }

    for (const toast of toasts) {
      // Abgleich über die ID. Würde man bei jeder Änderung den Container leeren und alles neu bauen,
      // begännen alle Timer von vorn: jeder neue Toast verlängerte die alten.
      if (mounted.has(toast.id)) continue
      const element = buildToast(toast, () => store.dismiss(toast.id))
      container.append(element)
      const timer = setTimeout(() => store.dismiss(toast.id), autoDismissMs)
      mounted.set(toast.id, { element, timer })
    }
  })

  return () => {
    unsubscribe()
    for (const entry of mounted.values()) { clearTimeout(entry.timer); entry.element.remove() }
    mounted.clear()
  }
}

// Nur relative Ziele ("/chat", "#chat") oder http(s). Der Link kann aus Nutzerdaten stammen (Socket-Ereignis):
// "javascript:…" oder "data:…" würden beim Klick Code ausführen. Der URL-Parser entscheidet wie der Browser,
// also auch bei " JaVaScript:" mit Leerzeichen. Relatives löst gegen die Platzhalter-Basis zu http: auf.
function safeHref(href: string | undefined): string | undefined {
  if (!href) return undefined
  try {
    const { protocol } = new URL(href, 'http://intern.invalid')
    return protocol === 'http:' || protocol === 'https:' ? href : undefined
  } catch {
    return undefined
  }
}

function buildToast(toast: Toast, onDismiss: () => void): HTMLElement {
  const element = document.createElement('div')
  element.className = 'toast'
  // role="alert": Screenreader lesen die Meldung vor, ohne dass der Fokus dorthin springt
  element.setAttribute('role', 'alert')

  const body = document.createElement('div')
  body.className = 'toast__body'
  const text = document.createElement('p')
  text.textContent = toast.text // textContent, nie innerHTML: der Text kann von anderen Nutzern stammen
  body.append(text)
  const href = safeHref(toast.href) // unsicheres Ziel: Meldung ohne Link
  if (href) {
    const link = document.createElement('a')
    link.href = href
    link.textContent = `${toast.linkText ?? 'Öffnen'} →`
    link.addEventListener('click', onDismiss)
    body.append(link)
  }

  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'toast__close'
  close.setAttribute('aria-label', 'Meldung schließen')
  close.textContent = '×'
  close.addEventListener('click', onDismiss)

  element.append(body, close)
  return element
}

// ---------------------------------------------------------------- Verdrahtung der Beispielseite
const toastStore = createToastStore()
mountToasts(document.getElementById('toasts')!, toastStore)

let saved = 0
document.getElementById('show-plain')!.addEventListener('click', () => {
  toastStore.show({ text: `Gespeichert (${++saved})` })
})
document.getElementById('show-link')!.addEventListener('click', () => {
  toastStore.show({ text: 'Mira hat deine Anfrage angenommen', href: '#chat', linkText: 'Zum Chat' })
})
// Auslöser kann jeder Code sein. Mit einer echten Verbindung stünde hier z. B.:
//   socket.on('request.accepted', (e) => toastStore.show({ text: `${e.name} hat angenommen`, href: `/chat/${e.id}` }))
document.getElementById('show-later')!.addEventListener('click', () => {
  setTimeout(() => toastStore.show({ text: 'Ereignis von außen (kam 1 s später)' }), 1000)
})

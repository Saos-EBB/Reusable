/*
 * Toast-Warteschlange: Store mit Liste, Komponente mit Auto-Schließen (React + zustand)
 *
 * Wozu:      Kurze Meldungen sollen von überall ausgelöst werden können, auch außerhalb von React
 *            (Socket-Handler, fetch-Wrapper). Der Store hält nur die Liste; die Komponente entscheidet über die Dauer.
 * Ablauf:    1. useToasts hält `toasts` und die Aktionen show()/dismiss(); show() vergibt eine feste ID.
 *            2. <Toasts /> steht einmal im Layout und rendert pro Eintrag ein <ToastItem key={id}>.
 *            3. Jedes ToastItem startet beim Mount einen Timer (5 s), der dismiss(id) ruft, und löscht ihn beim Unmount.
 *            4. Außerhalb von React: useToasts.getState().show({ text: '…' }).
 *            5. Ein Link wird nur gesetzt, wenn safeHref() ihn als relativ oder http(s) anerkennt.
 * Herkunft:  eigenes Projekt (privat): frontend/src/store/toast.ts, frontend/src/components/layout/Toasts.tsx;
 *            YourBrand: frontend/lib/store/toastStore.ts, frontend/components/ui/ToastNotification.tsx
 * Braucht:   react 19, zustand 5; Klassen aus toast-queue.css
 * Starten:   in ein React-Projekt legen, <Toasts /> ins Layout setzen (oder <ToastDemo /> rendern), toast-queue.css einbinden
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict und als esbuild-Bundle in headless Chromium (react-dom 19):
 *            stapeln, Schließen-Knopf, Auto-Schließen, show() von außerhalb, ältere Timer laufen beim Hinzufügen weiter
 */
import { useEffect } from 'react'
import { create } from 'zustand'

export interface Toast {
  id: number
  text: string
  href?: string
  linkText?: string
}

interface ToastState {
  toasts: Toast[]
  show: (toast: Omit<Toast, 'id'>) => void
  dismiss: (id: number) => void
}

// Zähler auf Modulebene: IDs werden nie wiederverwendet. crypto.randomUUID() ginge auch,
// braucht aber einen sicheren Kontext (https oder localhost).
let nextId = 1

// create<T>()(…) mit doppelten Klammern: nur so leitet TypeScript die Typen in set() richtig ab
export const useToasts = create<ToastState>()((set) => ({
  toasts: [],
  show: (toast) => set((s) => ({ toasts: [...s.toasts, { ...toast, id: nextId++ }] })),
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))

const AUTO_DISMISS_MS = 5000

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

function ToastItem({ toast }: { toast: Toast }) {
  // Nur die Aktion auswählen: sie ist stabil, das Element rendert also nicht bei jeder Listenänderung neu
  const dismiss = useToasts((s) => s.dismiss)

  // Der Timer hängt am Element. Abhängigkeit ist die ID, nicht das Toast-Objekt:
  // ein neues Objekt mit gleicher ID darf die 5 s nicht neu starten.
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), AUTO_DISMISS_MS)
    return () => clearTimeout(timer)
  }, [toast.id, dismiss])
  const href = safeHref(toast.href) // unsicheres Ziel: Meldung ohne Link

  return (
    <div role="alert" className="toast">
      <div className="toast__body">
        <p>{toast.text}</p>
        {href && (
          // Im Projekt die Link-Komponente des Routers nehmen (kein voller Seitenwechsel)
          <a href={href} onClick={() => dismiss(toast.id)}>
            {toast.linkText ?? 'Öffnen'} →
          </a>
        )}
      </div>
      <button type="button" className="toast__close" aria-label="Meldung schließen" onClick={() => dismiss(toast.id)}>
        ×
      </button>
    </div>
  )
}

export function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  if (toasts.length === 0) return null
  return (
    <div className="toasts" aria-label="Benachrichtigungen">
      {toasts.map((toast) => (
        // key = feste ID. Mit dem Index als key rutschen beim Schließen des ersten Toasts alle anderen
        // auf fremde Komponenten-Instanzen: der letzte verliert seinen Timer-Stand, Meldungen verschwinden falsch.
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  )
}

// Auslöser ohne React, z. B. in einem Socket-Handler. getState() liest den Store ohne Hook.
export function notifyFromOutside(text: string): void {
  useToasts.getState().show({ text })
}

// Kleine Beispielseite
export function ToastDemo() {
  const show = useToasts((s) => s.show)
  return (
    <main className="demo">
      <h1>Toasts</h1>
      <div className="demo__buttons">
        <button type="button" id="show-plain" onClick={() => show({ text: 'Gespeichert' })}>Meldung zeigen</button>
        <button type="button" id="show-link" onClick={() => show({ text: 'Mira hat deine Anfrage angenommen', href: '#chat', linkText: 'Zum Chat' })}>
          Meldung mit Link
        </button>
        <button type="button" id="show-later" onClick={() => setTimeout(() => notifyFromOutside('Ereignis von außen'), 1000)}>
          Ereignis in 1 s
        </button>
      </div>
      <Toasts />
    </main>
  )
}

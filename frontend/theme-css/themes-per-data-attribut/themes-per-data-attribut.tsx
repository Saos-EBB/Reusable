/*
  Mehrere Themes über ein data-Attribut, Variante Next.js/React: Inline-Script aus Konstanten, Knopf mit Menü

  Wozu:      Dasselbe Muster wie in der .ts, aber mit Server: das Layout baut das Inline-Script aus den
             Konstanten (nichts von Hand zu pflegen), und die Auswahl ist ein Knopf mit Klappmenü.
  Ablauf:    1. Liste der Themes, Attributname, Speicherschlüssel als Konstanten.
             2. themeInitScript(): Script-Text aus den Konstanten, jede per JSON.stringify eingesetzt.
             3. Root-Layout gibt ihn als blockierendes <script> aus; suppressHydrationWarning auf <html>.
             4. ThemeButton liest beim Mounten den aktuellen Wert aus dem DOM, nicht aus dem Speicher.
             5. Auswahl: Attribut setzen (Standard = entfernen), Kennung speichern. Kein Token wird in
                JavaScript angefasst; die Farben stehen im CSS.
             6. Das Menü hängt per Portal am <body>.
  Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: app/layout.tsx, lib/site/themes.ts, lib/site/ThemeButton.tsx
  Braucht:   next 15/16 (App Router), react 19, react-dom 19; Farben und .theme-menu aus
             themes-per-data-attribut.css
  Starten:   Layout als app/layout.tsx, ThemeButton in eine eigene Datei mit 'use client', npm run dev
  Geprüft:   ja, am 2026-11-16, aber ohne Next: mit esbuild gebündelt (react 19) und in Playwright
             (headless Chromium) geladen: Menü öffnet als Kind von <body>, Auswahl setzt Attribut und
             Speicher, Escape und Klick daneben schließen, nach Neuladen setzt das erzeugte Script das
             Attribut vor dem <body>; fremder Speicherwert wird ignoriert. Hydration in Next nicht geprüft.

  WICHTIG für Next.js: ThemeButton ist Client-Code ('use client', eigene Datei). Hier steht alles in einer
  Datei, damit das Muster an einem Stück lesbar ist.
*/

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

// ---------- lib/themes.ts (von Server und Client benutzt) ----------

export const THEMES = [
  { id: 'slate', name: 'Schiefer' },
  { id: 'night', name: 'Nacht' },
  { id: 'signal', name: 'Signal' },
] as const

export type ThemeId = (typeof THEMES)[number]['id']

const THEME_ATTR = 'data-theme'
const STORAGE_KEY = 'app-theme'
const DEFAULT_THEME: ThemeId = 'slate' // der CSS-Zustand ohne Attribut

function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value)
}

// Blockierend und inline, sonst sieht jeder Besucher mit eigener Wahl bei jedem Laden erst den Standard.
// Der gemerkte Wert wird gegen die Liste geprüft statt blind ins Attribut geschrieben: er kommt aus dem
// Speicher des Besuchers. JSON.stringify, damit aus den Konstanten sicher JS-Literale werden.
export function themeInitScript(): string {
  const ids = THEMES.map((theme) => theme.id)
  return (
    `try{var t=localStorage.getItem(${JSON.stringify(STORAGE_KEY)});` +
    `if(t!==${JSON.stringify(DEFAULT_THEME)}&&${JSON.stringify(ids)}.indexOf(t)>-1)` +
    `document.documentElement.setAttribute(${JSON.stringify(THEME_ATTR)},t)}catch(e){}`
  )
}

function setTheme(id: ThemeId): void {
  const root = document.documentElement
  if (id === DEFAULT_THEME) root.removeAttribute(THEME_ATTR)
  else root.setAttribute(THEME_ATTR, id)
  try {
    localStorage.setItem(STORAGE_KEY, id)
  } catch {
    // privater Modus: gilt bis zum Neuladen
  }
}

function readTheme(): ThemeId {
  const value = document.documentElement.getAttribute(THEME_ATTR)
  return isThemeId(value) ? value : DEFAULT_THEME
}

// ---------- app/layout.tsx (Server-Komponente) ----------

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Das Script setzt ein Attribut am <html>, das im Server-HTML fehlt: ohne die Angabe meldet React
    // beim Hydrieren einen Unterschied.
    <html lang="de" suppressHydrationWarning>
      <head>
        {/* Mit einer Content-Security-Policy braucht dieses Script einen Nonce oder Hash */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript() }} />
      </head>
      <body>{children}</body>
    </html>
  )
}

// ---------- components/ThemeButton.tsx ('use client') ----------

export function ThemeButton() {
  const [open, setOpen] = useState(false)
  // Startwert = Standard, wie auf dem Server. Der echte Wert kommt im Effekt: so stimmt das erste
  // Client-Rendern mit dem Server-HTML überein.
  const [active, setActive] = useState<ThemeId>(DEFAULT_THEME)
  const [corner, setCorner] = useState({ top: 0, right: 0 })
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Aus dem DOM, nicht aus dem Speicher: das Inline-Script war vorher dran und ist die eine Stelle, die
  // entschieden hat, was gilt (inklusive „Wert im Speicher war ungültig“).
  useEffect(() => { setActive(readTheme()) }, [])

  // Schließen bei Klick daneben und Escape. Am document, damit jeder Klick zählt. Das Menü liegt per
  // Portal außerhalb des Knopfs, darum werden beide Elemente geprüft.
  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus() // Fokus zurück, sonst steht er im Nichts
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  function choose(id: ThemeId) {
    setTheme(id)
    setActive(id)
    setOpen(false)
    // Wer Farben in JavaScript braucht (Canvas), hört auf dieses Event und liest sie neu
    document.dispatchEvent(new CustomEvent('themechange', { detail: { theme: id } }))
  }

  const current = THEMES.find((theme) => theme.id === active) ?? THEMES[0]

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          // Ecke einmal beim Aufklappen messen; das Menü ist position: fixed
          const rect = event.currentTarget.getBoundingClientRect()
          setCorner({ top: rect.bottom + 8, right: window.innerWidth - rect.right })
          setOpen((value) => !value)
        }}
      >
        Farben: {current.name}
      </button>

      {/* Warum Portal: Steht der Knopf in einem Kopf mit eigenem z-index (oder transform, filter …), bildet
          der einen Stapelkontext. Ein z-index am Menü gälte dann nur INNERHALB des Kopfs, und alles, was
          auf der Seite höher liegt, verdeckt es trotzdem. Am <body> gilt er gegen die ganze Seite.
          Dort erbt das Menü die Variablen nur, wenn sie auf :root liegen. Hängen sie an einer
          Wrapper-Klasse, muss das Menü diese Klasse selbst tragen. */}
      {open && createPortal(
        <div ref={menuRef} className="theme-menu" role="menu" aria-label="Farbthema" style={corner}>
          {THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              role="menuitemradio"
              aria-checked={theme.id === active}
              onClick={() => choose(theme.id)}
            >
              {theme.name}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  )
}

/*
  Sonder-Theme einschalten und das vorherige Theme sauber zurückholen

  Wozu:      Neben hell/dunkel gibt es einen Sonderbereich mit eigener Palette (Easter Egg, Event-Modus).
             Solange er offen ist, darf weder .dark noch .light auf <html> stehen; beim Verlassen soll genau
             das Theme zurückkommen, das vorher galt. Der Merkzettel dafür liegt am Element selbst
             (html.dataset.savedTheme), nicht in einer Variable: so überlebt er, egal welcher Code-Teil
             gerade umschaltet, und man sieht ihn im Inspektor.
  Ablauf:    1. Betreten: aktuelle Klasse (dark|light) nach data-saved-theme schreiben, falls dort noch
                nichts steht; dann dark/light entfernen und die Sonderklasse setzen.
             2. Variante wechseln (brick <-> neon): nur die Sonderklasse tauschen, Merkzettel nicht anfassen.
             3. Verlassen: Sonderklassen entfernen; NUR wenn ein Merkzettel da ist, dessen Klasse setzen
                und ihn löschen.
             4. Wechselt der Nutzer hell/dunkel, während der Bereich offen ist, ändert das nur den Merkzettel.
             5. Abmelden (Token vorhanden -> null) schließt den Bereich.
  Herkunft:  YourBrand: frontend/hooks/useHiddenZone.ts, frontend/components/HiddenInitializer.tsx,
             frontend/app/globals.css (dort als React-Effekt mit zustand-Store)
  Braucht:   nichts; Seite und Farben: theme-klassen-tausch-mit-merken.html / .css
  Starten:   npx tsc --target es2022 --module es2022 theme-klassen-tausch-mit-merken.ts
             dann theme-klassen-tausch-mit-merken.html im Browser öffnen
  Geprüft:   ja, am 2026-11-16: tsc --strict, dann mit Playwright (headless Chromium) betreten, Variante
             gewechselt, verlassen, im offenen Bereich hell/dunkel gewechselt, abgemeldet; Klassen und
             data-saved-theme nach jedem Schritt verglichen, keine Konsolenfehler

  Zwei Fehler, die das Muster vermeidet:
  - Verlassen ohne Merkzettel darf NICHTS setzen. applyZone(false) läuft auch bei jedem Seitenstart; setzte
    es dann stur "dark", hinge im hellen Modus bei jedem Laden ein zusätzliches dark an <html>.
  - Betreten darf einen vorhandenen Merkzettel nicht überschreiben. Beim Wechsel brick -> neon ist dark/light
    schon entfernt; wer dann neu „merkt“, merkt sich den Notwert statt des echten Themes.
*/

type NormalTheme = 'dark' | 'light'
type Variant = 'brick' | 'neon'

const NORMAL: readonly NormalTheme[] = ['dark', 'light']
const SPECIAL: Record<Variant, string> = { brick: 'special-brick', neon: 'special-neon' }

const root = document.documentElement

function isNormalTheme(value: string | undefined): value is NormalTheme {
  return value === 'dark' || value === 'light'
}

// Eine Funktion für beide Richtungen, mit dem gewünschten Zustand als Argument. Sie darf beliebig oft mit
// demselben Zustand aufgerufen werden (Seitenstart, erneutes Rendern), ohne dass sich etwas aufschaukelt.
function applyZone(open: boolean, variant: Variant = 'brick'): void {
  // Erst alle Sonderklassen weg: danach steht höchstens eine da, und der Variantenwechsel ist derselbe Weg
  root.classList.remove(...Object.values(SPECIAL))

  if (open) {
    if (!root.dataset.savedTheme) {
      // Aus dem DOM lesen, nicht aus einem Store: das DOM ist das, was der Besucher gerade sieht
      root.dataset.savedTheme = NORMAL.find((name) => root.classList.contains(name)) ?? 'dark'
    }
    root.classList.remove(...NORMAL)
    root.classList.add(SPECIAL[variant])
    return
  }

  const saved = root.dataset.savedTheme
  if (isNormalTheme(saved)) root.classList.add(saved) // Prüfung, weil data-Attribute jeder ändern kann
  delete root.dataset.savedTheme
}

function isZoneOpen(): boolean {
  return root.dataset.savedTheme !== undefined
}

// Der normale Umschalter muss den Sonderbereich kennen. Setzte er einfach die Klasse, stünden .light und
// .special-neon gleichzeitig am Element, und welche Palette gewinnt, hinge an der Reihenfolge im Stylesheet.
function setNormalTheme(theme: NormalTheme): void {
  if (isZoneOpen()) {
    root.dataset.savedTheme = theme // gilt ab dem Verlassen
    return
  }
  root.classList.remove(...NORMAL)
  root.classList.add(theme)
}

function currentNormalTheme(): NormalTheme {
  const saved = root.dataset.savedTheme
  if (isNormalTheme(saved)) return saved
  return root.classList.contains('light') ? 'light' : 'dark'
}

// ---------- Abmelden schließt den Bereich ----------
// Reagiert wird auf den ÜBERGANG „Token da -> null“, nicht auf „Token ist null“. Sonst schlösse sich der
// Bereich auch für Besucher, die nie angemeldet waren, und bei jedem Seitenstart, bevor die Sitzung
// wiederhergestellt ist. (In React braucht man dafür ein useRef mit dem vorigen Wert und überspringt den
// ersten Effekt-Lauf; hier liefert der Beobachter den vorigen Wert gleich mit.)
type TokenListener = (previous: string | null, next: string | null) => void

const session = {
  token: null as string | null,
  listeners: [] as TokenListener[],
  setToken(next: string | null): void {
    const previous = this.token
    this.token = next
    for (const listener of this.listeners) listener(previous, next)
  },
}

session.listeners.push((previous, next) => {
  if (previous !== null && next === null) applyZone(false)
})

// ---------- Verdrahtung mit der Demo-Seite ----------
function on(id: string, handler: () => void): void {
  document.getElementById(id)?.addEventListener('click', () => {
    handler()
    render()
  })
}

function render(): void {
  const status = document.getElementById('status')
  if (status) {
    status.textContent =
      `class="${root.className}"  data-saved-theme=${root.dataset.savedTheme ?? '(leer)'}  ` +
      `angemeldet=${session.token !== null}`
  }
}

on('enter-brick', () => applyZone(true, 'brick'))
on('enter-neon', () => applyZone(true, 'neon'))
on('leave', () => applyZone(false))
on('toggle', () => setNormalTheme(currentNormalTheme() === 'dark' ? 'light' : 'dark'))
on('login', () => session.setToken('demo-token'))
on('logout', () => session.setToken(null))

// Seitenstart: Zustand „geschlossen“ anwenden. Dank der Merkzettel-Prüfung ändert das nichts.
applyZone(false)
render()

/*
 * Dropdown und Autocomplete in React: außen klicken schließt, Suche mit Verzögerung, Menü per Portal
 *
 * Wozu:      Drei kleine Hooks bzw. Komponenten, die sich überall wiederholen: (1) „Klick daneben oder
 *            Escape schließt“, (2) Suche über eine Liste mit zwei Werten, dem sofort sichtbaren Text und der
 *            verzögert gesetzten aktiven Abfrage, (3) ein Menü, das per Portal am <body> hängt, damit es
 *            nicht in einem fremden Stapelkontext gefangen ist.
 * Ablauf:    useClickOutside: Effekt meldet mousedown/keydown am Dokument an, nur solange `active` gilt.
 *            useSearch:       onChange setzt den Text sofort, ein Timer im Ref setzt 300 ms später die
 *                             Abfrage, nach der gefiltert wird.
 *            Autocomplete:    wie useSearch, aber mit Abruf; überholte Antworten werden verworfen;
 *                             der Eingabetext folgt dem äußeren `value` (Reset).
 *            PortalMenu:      Position einmal beim Öffnen messen, Menü mit createPortal an document.body.
 * Herkunft:  YourBrand: frontend/hooks/useSearch.ts, frontend/components/ui/CityAutocomplete.tsx,
 *            frontend/components/nav/NotificationBell.tsx, frontend/components/nav/StatusPicker.tsx;
 *            b2b-cv: lib/site/ThemeButton.tsx (Escape, Position, Portal)
 * Braucht:   react, react-dom (geprüft mit 19.2).
 * Starten:   In ein React-Projekt legen und <Demo /> rendern.
 * Geprüft:   ja, am 2026-11-15: tsc --strict --jsx react-jsx, dann mit esbuild gebündelt und in Chromium
 *            (Playwright): Portal-Menü liegt über einem Bereich mit höherem z-index und schließt bei Klick
 *            daneben und Escape; schnelles Tippen löst einen Abruf aus; Auswahl per Maus und Tastatur;
 *            Reset von außen leert das Feld; die Listensuche filtert erst nach der Pause.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'

// ---- (1) außen klicken -------------------------------------------------------------------------

/**
 * Mehrere Refs, weil ein Portal-Menü im DOM nicht im Knopf-Container liegt: Knopf und Menü gelten
 * zusammen als „innen“.
 */
export function useClickOutside(refs: RefObject<HTMLElement | null>[], onOutside: () => void, active: boolean): void {
  // Die Rückruffunktion ist bei jedem Rendern neu. Über ein Ref gelesen muss der Effekt deshalb
  // nicht jedes Mal ab- und wieder anmelden.
  const callback = useRef(onOutside)
  callback.current = onOutside
  const targets = useRef(refs)
  targets.current = refs

  useEffect(() => {
    if (!active) return // nur lauschen, solange etwas offen ist
    // mousedown statt click: feuert vor dem blur eines Eingabefelds, und ein Ziehen von innen nach
    // außen (Text markieren) zählt nicht als Klick daneben.
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (!targets.current.some((ref) => ref.current?.contains(target))) callback.current()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') callback.current()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [active])
}

// ---- (2) Suche über eine vorhandene Liste ------------------------------------------------------

export function useSearch<T>(data: T[], matches: (item: T, query: string) => boolean, delayMs = 300) {
  // Zwei Werte: `query` gehört dem Eingabefeld und muss sofort folgen, sonst fühlt sich das Tippen träge
  // an. `activeQuery` bestimmt das (teure) Filtern und hinkt bewusst hinterher.
  const [query, setQuery] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  // Timer im Ref: Er überlebt das Rendern, ohne selbst eines auszulösen.
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Beim Unmount den Timer löschen, sonst setzt er State an einer entfernten Komponente.
  useEffect(() => () => clearTimeout(timer.current), [])

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const value = event.target.value
    setQuery(value)
    clearTimeout(timer.current) // vor dem Neusetzen löschen, sonst feuert jeder Tastendruck einzeln
    timer.current = setTimeout(() => setActiveQuery(value), delayMs)
  }

  const needle = activeQuery.trim().toLowerCase()
  const filtered = needle ? data.filter((item) => matches(item, needle)) : data
  return { query, handleChange, filtered }
}

// ---- (3) Autocomplete mit Abruf ----------------------------------------------------------------

interface AutocompleteProps<T> {
  /** Vom Elternteil gehaltener Wert. Wird er dort geleert (Formular-Reset), leert sich auch das Feld. */
  value: string
  search: (query: string) => Promise<T[]>
  label: (item: T) => string
  onSelect: (item: T) => void
  id: string
}

export function Autocomplete<T>({ value, search, label, onSelect, id }: AutocompleteProps<T>) {
  const [text, setText] = useState(value)
  const [results, setResults] = useState<T[]>([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const wrapper = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const requestId = useRef(0)

  // Der Eingabetext ist eigener State (man tippt Halbfertiges), der äußere Wert die Wahrheit.
  // Ändert sich der äußere Wert, zieht der Text nach.
  useEffect(() => {
    setText(value)
    if (!value) close()
  }, [value])
  useEffect(() => () => clearTimeout(timer.current), [])
  useClickOutside([wrapper], close, open)

  function close() {
    setOpen(false)
    setActive(-1)
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const query = event.target.value
    setText(query)
    setActive(-1)
    clearTimeout(timer.current)
    const mine = ++requestId.current // macht zugleich jede noch laufende Anfrage ungültig
    if (query.trim().length < 2) {
      setResults([])
      setOpen(false)
      return
    }
    timer.current = setTimeout(async () => {
      const found = await search(query.trim()).catch(() => [] as T[])
      // Antworten kommen nicht in der Reihenfolge der Anfragen an. Ohne diese Prüfung überschreibt
      // die langsame Antwort auf "be" die schnelle auf "berlin".
      if (mine !== requestId.current) return
      setResults(found)
      setOpen(found.length > 0)
    }, 300)
  }

  function choose(item: T) {
    requestId.current++
    clearTimeout(timer.current)
    setText(label(item))
    setResults([])
    close()
    onSelect(item)
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (!open) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault() // sonst springt der Textcursor
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((index) => Math.max(0, Math.min(results.length - 1, index + step)))
    } else if (event.key === 'Enter' && results[active]) {
      event.preventDefault() // das umgebende Formular nicht absenden
      choose(results[active])
    }
  }

  return (
    <div ref={wrapper} style={{ position: 'relative', display: 'inline-block' }}>
      <input
        id={id}
        value={text}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={close}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={active >= 0 ? `${id}-option-${active}` : undefined}
      />
      {open && (
        <ul id={`${id}-list`} role="listbox" style={{ position: 'absolute', top: '100%', left: 0, margin: 0, padding: 0, listStyle: 'none', background: '#fff', border: '1px solid #888', zIndex: 10 }}>
          {results.map((item, index) => (
            <li
              key={label(item)}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === active}
              // onMouseDown mit preventDefault statt onClick: Das Feld behält den Fokus, es gibt kein blur,
              // das die Liste schließt, bevor der Klick ankommt. Ein setTimeout im blur ist damit unnötig.
              onMouseDown={(event) => {
                event.preventDefault()
                choose(item)
              }}
              style={{ padding: '4px 8px', background: index === active ? '#0b5cad' : undefined, color: index === active ? '#fff' : undefined }}
            >
              {label(item)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ---- (4) Menü per Portal -----------------------------------------------------------------------

export function PortalMenu({ items, onPick }: { items: string[]; onPick: (item: string) => void }) {
  const [open, setOpen] = useState(false)
  const [corner, setCorner] = useState({ top: 0, left: 0 })
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useClickOutside([button, menu], () => setOpen(false), open)

  function toggle() {
    if (!open && button.current) {
      // Einmal beim Öffnen messen. position: fixed + Viewport-Koordinaten passen zusammen; das reicht,
      // wenn der Knopf in einem klebenden Kopf sitzt. Scrollt der Knopf mit der Seite, muss man beim
      // Scrollen schließen oder neu messen.
      const rect = button.current.getBoundingClientRect()
      setCorner({ top: rect.bottom + 4, left: rect.left })
    }
    setOpen(!open)
  }

  return (
    <>
      <button ref={button} type="button" id="menu-button" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        Menü
      </button>
      {open &&
        // Ein z-index gilt nur innerhalb des eigenen Stapelkontexts. Sitzt der Knopf in einem Kopf mit
        // eigenem z-index, transform oder filter, kann ein Menü darin nie über einen späteren Bereich mit
        // höherem z-index kommen. Am <body> hängt es außerhalb und sein z-index zählt für die ganze Seite.
        // React-Ereignisse (onClick) laufen trotzdem durch den Komponentenbaum, nicht durch den DOM-Baum.
        createPortal(
          <div ref={menu} id="portal-menu" role="menu" style={{ position: 'fixed', top: corner.top, left: corner.left, zIndex: 1000, background: '#fff', border: '1px solid #888' }}>
            {items.map((item) => (
              <button
                key={item}
                type="button"
                role="menuitem"
                style={{ display: 'block' }}
                onClick={() => {
                  onPick(item)
                  setOpen(false)
                }}
              >
                {item}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}

// ---- Demo --------------------------------------------------------------------------------------

const CITIES = ['Berlin', 'Bern', 'Bergen', 'Bremen', 'Bregenz', 'Graz', 'Linz', 'Wien', 'Zürich']
const stats = { searches: 0 }
async function searchCities(query: string): Promise<string[]> {
  stats.searches++
  await new Promise((resolve) => setTimeout(resolve, 80))
  return CITIES.filter((city) => city.toLowerCase().startsWith(query.toLowerCase()))
}

export function Demo() {
  const [city, setCity] = useState('')
  const [picked, setPicked] = useState('')
  const { query, handleChange, filtered } = useSearch(CITIES, (item, needle) => item.toLowerCase().includes(needle))
  ;(window as unknown as { searchStats: typeof stats }).searchStats = stats

  return (
    <div>
      {/* Kopf mit eigenem Stapelkontext (z-index 1), darunter ein Bereich mit z-index 5. */}
      <header style={{ position: 'relative', zIndex: 1 }}>
        <PortalMenu items={['Hell', 'Dunkel']} onPick={setPicked} /> <span id="picked">{picked}</span>
      </header>
      <section id="cover" style={{ position: 'relative', zIndex: 5, background: '#eee', padding: 8 }}>
        <Autocomplete id="city" value={city} search={searchCities} label={(item) => item} onSelect={setCity} />{' '}
        <button type="button" id="reset" onClick={() => setCity('')}>
          Zurücksetzen
        </button>{' '}
        <span id="chosen">{city}</span>
      </section>
      <input id="filter" value={query} onChange={handleChange} placeholder="Liste filtern" />
      <ul id="filtered">
        {filtered.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}

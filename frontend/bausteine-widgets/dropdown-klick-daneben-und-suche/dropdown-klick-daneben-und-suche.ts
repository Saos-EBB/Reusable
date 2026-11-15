/*
 * Dropdown und Autocomplete ohne Framework: außen klicken schließt, Suche mit Verzögerung
 *
 * Wozu:      Zwei Bausteine, die fast jede Oberfläche braucht: ein Menü, das sich schließt, wenn man
 *            daneben klickt oder Escape drückt, und ein Suchfeld mit Vorschlägen, das nicht bei jedem
 *            Tastendruck den Server fragt.
 * Ablauf:    Menü:   1. Knopf klappt auf und zu (aria-expanded).
 *                    2. Solange es offen ist, hört das Dokument auf `mousedown` und `keydown`.
 *                    3. Liegt das Ziel nicht im Container, oder kam Escape: schließen.
 *            Suche:  1. Jeder Tastendruck zeigt den Text sofort, startet aber nur einen Timer (300 ms).
 *                    2. Läuft der Timer ab, wird gesucht; ein neuer Tastendruck löscht den alten Timer.
 *                    3. Antworten zu überholten Eingaben werden verworfen.
 *                    4. Pfeiltasten wählen, Enter übernimmt, Escape und Klick daneben schließen.
 * Herkunft:  YourBrand: frontend/hooks/useSearch.ts, frontend/components/ui/CityAutocomplete.tsx,
 *            frontend/components/nav/NotificationBell.tsx, frontend/components/nav/StatusPicker.tsx
 * Braucht:   nichts. Zusammen mit dropdown-klick-daneben-und-suche.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 dropdown-klick-daneben-und-suche.ts
 *            python3 -m http.server 8080   # http://localhost:8080/dropdown-klick-daneben-und-suche.html
 *            (die erzeugte .js danach wieder löschen)
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): Menü schließt bei Klick
 *            daneben und Escape, bleibt bei Klick im Menü offen; schnelles Tippen löst eine einzige Suche aus;
 *            Auswahl per Maus und per Tastatur landet im Feld.
 */

// ---- Baustein 1: außen klicken ----------------------------------------------------------------

/**
 * Ruft `onOutside`, wenn außerhalb von `container` gedrückt wird oder Escape kommt.
 * Rückgabe: Funktion zum Abmelden. Nur anmelden, solange etwas offen ist; ein dauerhafter Listener je
 * Menü läuft sonst bei jedem Klick auf der Seite mit.
 */
export function onClickOutside(container: HTMLElement, onOutside: () => void): () => void {
  // mousedown statt click: Es feuert VOR dem blur des Eingabefelds und vor dem click. Bei `click` wäre
  // außerdem ein Ziehen von innen nach außen (Text markieren, Maus außerhalb loslassen) ein „Klick außen“.
  const onDown = (event: MouseEvent) => {
    // contains(), nicht ===: Das Ziel ist oft ein Kind (Icon im Knopf).
    if (!container.contains(event.target as Node)) onOutside()
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') onOutside()
  }
  document.addEventListener('mousedown', onDown)
  document.addEventListener('keydown', onKey)
  return () => {
    document.removeEventListener('mousedown', onDown)
    document.removeEventListener('keydown', onKey)
  }
}

export function initDropdown(container: HTMLElement): void {
  const button = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  const menu = container.querySelector<HTMLElement>('[role="menu"]')!
  let stopListening: (() => void) | null = null

  function setOpen(open: boolean): void {
    menu.hidden = !open
    button.setAttribute('aria-expanded', String(open))
    stopListening?.()
    stopListening = open ? onClickOutside(container, () => setOpen(false)) : null
  }

  // Der Knopf liegt im Container: Ein Klick darauf zählt nicht als „außen“, sonst würde mousedown
  // schließen und der folgende click sofort wieder öffnen.
  button.addEventListener('click', () => setOpen(button.getAttribute('aria-expanded') !== 'true'))
  menu.addEventListener('click', (event) => {
    const item = (event.target as HTMLElement).closest<HTMLElement>('[role="menuitem"]')
    if (!item) return
    button.textContent = item.textContent
    setOpen(false)
    button.focus() // Fokus zurück, sonst steht er nach dem Schließen im Nichts
  })
}

// ---- Baustein 2: verzögern --------------------------------------------------------------------

/** Führt `action` erst aus, wenn `ms` lang kein weiterer Aufruf kam. */
export function debounce<A extends unknown[]>(action: (...args: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const debounced = (...args: A): void => {
    clearTimeout(timer) // den alten Timer löschen, sonst feuern am Ende alle nacheinander
    timer = setTimeout(() => action(...args), ms)
  }
  debounced.cancel = () => clearTimeout(timer)
  return debounced
}

// ---- Baustein 3: Autocomplete -----------------------------------------------------------------

export interface AutocompleteOptions<T> {
  search: (query: string) => Promise<T[]>
  label: (item: T) => string
  onSelect: (item: T) => void
  delayMs?: number
  minLength?: number
}

export function initAutocomplete<T>(container: HTMLElement, options: AutocompleteOptions<T>): void {
  const input = container.querySelector<HTMLInputElement>('input')!
  const list = container.querySelector<HTMLElement>('[role="listbox"]')!
  const { search, label, onSelect, delayMs = 300, minLength = 2 } = options
  let results: T[] = []
  let active = -1
  let requestId = 0
  let stopListening: (() => void) | null = null

  function render(): void {
    list.replaceChildren(
      ...results.map((item, index) => {
        const option = document.createElement('li')
        option.id = `${list.id}-${index}`
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', String(index === active))
        option.textContent = label(item) // textContent: Suchergebnisse sind fremder Text
        return option
      }),
    )
    // Der Fokus bleibt im Eingabefeld. aria-activedescendant sagt Screenreadern, welcher Vorschlag
    // gerade gemeint ist.
    if (active >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${active}`)
    else input.removeAttribute('aria-activedescendant')
    list.children[active]?.scrollIntoView({ block: 'nearest' })
  }

  function setOpen(open: boolean): void {
    list.hidden = !open
    input.setAttribute('aria-expanded', String(open))
    stopListening?.()
    stopListening = open ? onClickOutside(container, close) : null
  }

  function close(): void {
    active = -1
    setOpen(false)
  }

  function choose(item: T): void {
    input.value = label(item)
    results = []
    requestId++ // eine noch laufende Suche darf die Liste nicht wieder öffnen
    runSearch.cancel()
    close()
    onSelect(item)
  }

  const runSearch = debounce(async (query: string) => {
    const mine = ++requestId
    let found: T[] = []
    try {
      found = await search(query)
    } catch {
      // Suche fehlgeschlagen: wie „nichts gefunden“ behandeln, das Feld bleibt benutzbar
    }
    // Antworten kommen nicht in der Reihenfolge der Anfragen zurück. Ohne diese Prüfung könnte die
    // langsame Antwort auf "be" die schnelle auf "berlin" überschreiben.
    if (mine !== requestId) return
    results = found
    active = -1
    render()
    setOpen(results.length > 0)
  }, delayMs)

  input.addEventListener('input', () => {
    const query = input.value.trim()
    if (query.length < minLength) {
      runSearch.cancel()
      requestId++
      results = []
      close()
      return
    }
    runSearch(query)
  })

  input.addEventListener('keydown', (event) => {
    if (list.hidden) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault() // sonst springt der Textcursor an Anfang oder Ende
      const step = event.key === 'ArrowDown' ? 1 : -1
      active = Math.max(0, Math.min(results.length - 1, active + step))
      render()
    } else if (event.key === 'Enter' && active >= 0) {
      event.preventDefault() // kein Absenden des umgebenden Formulars
      choose(results[active]!)
    }
    // Escape erledigt onClickOutside.
  })

  // Auswahl per Maus auf mousedown, mit preventDefault: So verliert das Eingabefeld den Fokus gar nicht
  // erst. Mit `click` käme zuerst das blur des Feldes; wer dort schließt, entfernt den Vorschlag, bevor
  // der Klick ankommt. (Die übliche Notlösung ist ein setTimeout im blur. Das hier braucht keine.)
  list.addEventListener('mousedown', (event) => {
    event.preventDefault()
    const option = (event.target as HTMLElement).closest('[role="option"]')
    const index = option ? [...list.children].indexOf(option) : -1
    if (index >= 0) choose(results[index]!)
  })

  // Mit Tab aus dem Feld heraus: schließen. Mausklicks auf die Liste lösen wegen preventDefault kein blur aus.
  input.addEventListener('blur', close)
}

// ---------------------------------------------------------------------------------------------
// Verdrahtung mit der HTML-Seite. Die „API“ ist eine feste Liste mit künstlicher Wartezeit.
// ---------------------------------------------------------------------------------------------
if (typeof document !== 'undefined') {
  const CITIES = ['Berlin', 'Bern', 'Bergen', 'Bremen', 'Bregenz', 'Graz', 'Linz', 'Wien', 'Zürich']
  const stats = { searches: 0 }
  ;(window as unknown as { searchStats: typeof stats }).searchStats = stats

  async function searchCities(query: string): Promise<string[]> {
    stats.searches++
    await new Promise((resolve) => setTimeout(resolve, 80))
    return CITIES.filter((city) => city.toLowerCase().startsWith(query.toLowerCase()))
  }

  const dropdown = document.querySelector<HTMLElement>('#status-picker')
  if (dropdown) initDropdown(dropdown)
  const autocomplete = document.querySelector<HTMLElement>('#city')
  if (autocomplete) {
    initAutocomplete(autocomplete, {
      search: searchCities,
      label: (city) => city,
      onSelect: (city) => (document.querySelector('#chosen')!.textContent = `Gewählt: ${city}`),
    })
  }
}

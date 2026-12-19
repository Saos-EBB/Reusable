/*
 * Filter, Sortierung und Seite in der URL halten (ohne Framework)
 *
 * Wozu:      Die Auswahl einer Liste (Kategorie, Sortierung, Seite) soll Neuladen, Lesezeichen, Teilen und
 *            "Zurück aus der Detailseite" überleben. Dazu ist die URL die einzige Quelle der Wahrheit:
 *            es gibt keine Variable "aktuelle Kategorie", gelesen wird immer aus location.search.
 * Ablauf:    1. readFilters() liest NUR bekannte Schlüssel aus der URL und prüft die Werte.
 *            2. update(patch) baut aus den aktuellen Parametern neue, löscht leere Werte und bei jeder
 *               Filteränderung die Seite, schreibt mit history.replaceState und ruft sync().
 *            3. sync() zeichnet die Bedienelemente aus der URL und lädt die passenden Daten.
 *            4. Antworten tragen ihre Query mit; "lädt gerade" heißt: zuletzt beantwortete Query ≠ aktuelle Query.
 *            5. popstate (Zurück/Vor) ruft ebenfalls sync().
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/shop/ShopView.tsx, frontend/app/(app)/shop/page.tsx
 * Braucht:   TypeScript 6 zum Übersetzen, sonst nichts. Gehört zu filter-in-der-url.html und filter-in-der-url.css.
 * Starten:   npx tsc --target es2022 --module es2022 filter-in-der-url.ts
 *            dann filter-in-der-url.html im Browser öffnen (die erzeugte .js nicht einchecken).
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium): Klicks ändern die URL,
 *            Filterwechsel setzt die Seite zurück, Neuladen mit ?category=...&page=2 stellt die Auswahl wieder her
 */

// Datei ohne import/export: tsc erzeugt ein klassisches Skript, das auch von file:// lädt
// (type="module" scheitert dort an CORS). Der Block hält die Namen aus dem globalen Raum heraus.
{
  type Sort = 'new' | 'price'
  interface Filters { category: string; sort: Sort; page: number }
  interface Product { id: number; title: string; category: string; priceCents: number }
  interface Page { items: Product[]; total: number }

  const PAGE_SIZE = 4
  const CATEGORIES = ['hats', 'scarves', 'toys']

  // ---------- URL lesen ----------
  // Alles in der URL kommt vom Nutzer (oder aus einem fremden Link): unbekannte Schlüssel ignorieren,
  // unbekannte Werte auf den Standard zurückführen, statt sie an die API durchzureichen.
  function readFilters(search: string): Filters {
    const p = new URLSearchParams(search)
    const category = p.get('category') ?? ''
    return {
      category: CATEGORIES.includes(category) ? category : '',
      sort: p.get('sort') === 'price' ? 'price' : 'new',
      page: Math.max(1, Math.floor(Number(p.get('page'))) || 1),
    }
  }

  // Kanonische Query: feste Reihenfolge, Standardwerte fehlen. So ist "?sort=new&page=1" dasselbe wie "",
  // und der Vergleich "geladen == aktuell" hängt nicht an der Schreibweise.
  function toQuery(f: Filters): string {
    const p = new URLSearchParams()
    if (f.category) p.set('category', f.category)
    if (f.sort !== 'new') p.set('sort', f.sort)
    if (f.page > 1) p.set('page', String(f.page))
    return p.toString()
  }

  // ---------- URL schreiben ----------
  function update(patch: Partial<Filters>): void {
    const next = { ...readFilters(location.search), ...patch }
    // Wer auf Seite 3 die Kategorie wechselt, stünde sonst auf einer Seite, die es nicht mehr gibt.
    if (!('page' in patch)) next.page = 1
    const qs = toQuery(next)
    // replaceState statt pushState: jeder Filterklick wäre sonst ein eigener Schritt im Verlauf, und
    // "Zurück" liefe erst durch alle Zwischenstände. Ruft kein popstate auf, daher sync() von Hand.
    history.replaceState(null, '', qs ? `${location.pathname}?${qs}` : location.pathname)
    sync()
  }

  // ---------- Daten (hier ein nachgeahmter Abruf, sonst fetch(`/api/products?${query}`)) ----------
  const ALL: Product[] = Array.from({ length: 14 }, (_, i) => ({
    id: i + 1,
    title: `Stück ${i + 1}`,
    category: CATEGORIES[i % CATEGORIES.length]!,
    priceCents: 900 + ((i * 370) % 2100),
  }))

  function fetchProducts(f: Filters): Promise<Page> {
    let items = ALL.filter((p) => !f.category || p.category === f.category)
    items = f.sort === 'price' ? [...items].sort((a, b) => a.priceCents - b.priceCents) : [...items].reverse()
    const page = { items: items.slice((f.page - 1) * PAGE_SIZE, f.page * PAGE_SIZE), total: items.length }
    // Die erste Kategorie antwortet absichtlich langsam, damit man überholte Antworten sehen kann.
    return new Promise((resolve) => setTimeout(() => resolve(page), f.category === CATEGORIES[0] ? 400 : 50))
  }

  // ---------- Zeichnen ----------
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
  const list = el<HTMLUListElement>('list')
  const pills = el<HTMLElement>('pills')
  const sortSelect = el<HTMLSelectElement>('sort')
  const pager = el<HTMLElement>('pager')
  const euro = (cents: number) => (cents / 100).toFixed(2).replace('.', ',') + ' €'

  // Welche Query zuletzt beantwortet wurde. Kein eigenes "loading"-Boolean: das müsste man an jeder
  // Stelle richtig setzen und zurücksetzen. Der Vergleich kann nicht hängen bleiben.
  let loadedQuery: string | null = null

  function sync(): void {
    const filters = readFilters(location.search)
    const query = toQuery(filters)

    // Bedienelemente immer aus der URL, nie aus einem gemerkten Zustand.
    for (const pill of pills.querySelectorAll<HTMLButtonElement>('button')) {
      pill.setAttribute('aria-pressed', String((pill.dataset.category ?? '') === filters.category))
    }
    sortSelect.value = filters.sort
    list.setAttribute('aria-busy', String(loadedQuery !== query))

    void fetchProducts(filters).then((page) => {
      // Überholte Antwort: Der Nutzer hat inzwischen weitergeklickt. Würde sie gezeichnet, stünde eine
      // Liste da, die nicht zur URL passt (langsame Antwort kommt nach der schnellen).
      if (toQuery(readFilters(location.search)) !== query) return
      loadedQuery = query
      list.setAttribute('aria-busy', 'false')
      list.replaceChildren(...page.items.map((p) => {
        const li = document.createElement('li')
        li.textContent = `${p.title} · ${p.category} · ${euro(p.priceCents)}`
        return li
      }))
      const pages = Math.max(1, Math.ceil(page.total / PAGE_SIZE))
      pager.replaceChildren(...Array.from({ length: pages }, (_, i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.textContent = String(i + 1)
        if (i + 1 === filters.page) b.setAttribute('aria-current', 'page')
        b.addEventListener('click', () => update({ page: i + 1 }))
        return b
      }))
    })
  }

  // ---------- Verdrahten ----------
  for (const category of ['', ...CATEGORIES]) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.category = category
    b.textContent = category || 'Alle'
    b.addEventListener('click', () => update({ category }))
    pills.append(b)
  }
  sortSelect.addEventListener('change', () => update({ sort: sortSelect.value as Sort }))
  // Zurück/Vor im Browser ändern die URL ohne unser Zutun.
  window.addEventListener('popstate', sync)
  sync()
}

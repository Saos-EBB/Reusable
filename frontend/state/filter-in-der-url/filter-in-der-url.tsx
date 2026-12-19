/*
 * Filter, Sortierung und Seite in der URL halten (Next.js App Router)
 *
 * Wozu:      Kategorie, Sortierung und Seite stehen als Query-Parameter in der URL statt in useState.
 *            Neuladen, Teilen und "Zurück aus dem Artikel" landen so wieder auf derselben Auswahl,
 *            und der Server kann die erste Seite schon passend zu den Filtern rendern.
 * Ablauf:    1. page.tsx (Server) übernimmt nur bekannte Schlüssel aus searchParams, lädt die erste Seite
 *               und gibt `initial` + `initialQuery` an die Client-Komponente (siehe Kommentar unten).
 *            2. Die Client-Komponente liest die Filter aus useSearchParams().
 *            3. update(patch) baut neue Parameter, löscht `page` bei jeder Filteränderung und ruft
 *               router.replace(url, { scroll: false }).
 *            4. Ein Effekt lädt bei jeder Änderung der Query; ein cancelled-Flag verwirft überholte Antworten.
 *            5. "Lädt" ist kein eigener State, sondern der Vergleich loadedQuery !== query.
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/shop/ShopView.tsx, frontend/app/(app)/shop/page.tsx
 * Braucht:   next 16 (next/navigation), react 19
 * Starten:   als app/products/ProductList.tsx in ein Next-Projekt legen und aus page.tsx einbinden.
 * Geprüft:   nein, nur Typen geprüft am 2026-11-15 mit
 *            tsc --noEmit --strict --jsx react-jsx --module esnext --moduleResolution bundler (next 16, react 19);
 *            dasselbe Muster läuft als Vanilla-Fassung geprüft in filter-in-der-url.ts
 */
'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

/*
 * Dazu gehört in page.tsx (Server Component):
 *
 *   const KEYS = ['category', 'sort', 'page'] as const
 *   export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
 *     const sp = await searchParams
 *     const query = new URLSearchParams()
 *     for (const k of KEYS) { const v = sp[k]; if (typeof v === 'string' && v) query.set(k, v) }   // ?x=1&x=2 wäre ein Array
 *     const initial = await loadProducts(query)          // Fehler -> null, dann lädt der Browser selbst
 *     return <ProductList initial={initial} initialQuery={query.toString()} />
 *   }
 */

const KEYS = ['category', 'sort', 'page'] as const
type FilterKey = (typeof KEYS)[number]

interface Product { id: string; title: string }
interface ProductPage { items: Product[]; total: number; limit: number; categories: string[] }

// Nur bekannte Schlüssel, in fester Reihenfolge. Zwei Gründe:
//  - fremde Parameter (utm_source, fbclid) gehen nicht an die API und lösen keinen neuen Abruf aus;
//  - Server und Browser bauen dieselbe Zeichenkette, der Vergleich mit initialQuery stimmt also auch,
//    wenn die Parameter in der Adresszeile anders sortiert sind.
function knownQuery(params: URLSearchParams): string {
  const out = new URLSearchParams()
  for (const k of KEYS) {
    const v = params.get(k)
    if (v) out.set(k, v)
  }
  return out.toString()
}

async function loadProducts(query: string): Promise<ProductPage> {
  const res = await fetch(`/api/products?${query}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as ProductPage
}

// useSearchParams() braucht eine Suspense-Grenze, sonst bricht `next build` beim statischen
// Vorrendern ab ("useSearchParams() should be wrapped in a suspense boundary").
export function ProductList(props: { initial: ProductPage | null; initialQuery: string }) {
  return (
    <Suspense fallback={null}>
      <List {...props} />
    </Suspense>
  )
}

function List({ initial, initialQuery }: { initial: ProductPage | null; initialQuery: string }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()

  const [data, setData] = useState<ProductPage | null>(initial)
  const [error, setError] = useState('')
  // Welche Query zuletzt beantwortet wurde. Weicht sie von der aktuellen ab, läuft gerade ein Abruf.
  // Ein eigenes loading-Boolean müsste man an jeder Stelle setzen und zurücksetzen; das hier kann nicht hängen bleiben.
  const [loadedQuery, setLoadedQuery] = useState<string | null>(initial ? initialQuery : null)
  const skipFirst = useRef(initial !== null)

  const query = knownQuery(params)
  const loading = loadedQuery !== query
  const category = params.get('category') ?? ''
  const page = Math.max(1, Number(params.get('page')) || 1)

  function update(patch: Partial<Record<FilterKey, string>>) {
    // Von den aktuellen Parametern ausgehen, damit fremde Parameter in der URL erhalten bleiben.
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v)
      else next.delete(k) // leerer Wert = Standard, gehört nicht in die URL
    }
    // Jede Filteränderung startet wieder auf Seite 1 (Seite 3 gibt es in der neuen Auswahl vielleicht nicht).
    if (!('page' in patch)) next.delete('page')
    const qs = next.toString()
    // replace: Filterklicks sollen den Verlauf nicht füllen. scroll: false: sonst springt die Seite
    // bei jedem Klick nach oben.
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
  }

  useEffect(() => {
    // Der Server hat genau diese Auswahl schon geliefert: ersten Abruf sparen.
    if (skipFirst.current && query === initialQuery) {
      skipFirst.current = false
      return
    }
    skipFirst.current = false

    // Klickt jemand schnell zwei Filter, kann die erste Antwort nach der zweiten eintreffen.
    // Das Cleanup des alten Effekts setzt cancelled, die alte Antwort wird dann verworfen.
    let cancelled = false
    loadProducts(query)
      .then((d) => { if (!cancelled) { setData(d); setError('') } })
      .catch((e: Error) => { if (!cancelled) setError(e.message) })
      // auch im Fehlerfall, sonst bliebe "lädt" für immer stehen
      .finally(() => { if (!cancelled) setLoadedQuery(query) })
    return () => { cancelled = true }
  }, [query, initialQuery])

  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1

  return (
    <section>
      <nav aria-label="Kategorie">
        <button type="button" aria-pressed={!category} onClick={() => update({ category: '' })}>Alle</button>
        {data?.categories.map((c) => (
          // erneuter Klick auf die gewählte Kategorie hebt sie auf
          <button key={c} type="button" aria-pressed={category === c} onClick={() => update({ category: category === c ? '' : c })}>
            {c}
          </button>
        ))}
      </nav>

      <select aria-label="Sortierung" value={params.get('sort') ?? ''} onChange={(e) => update({ sort: e.target.value })}>
        <option value="">Neueste</option>
        <option value="price">Preis</option>
      </select>

      {error && <p role="alert">{error}</p>}
      {/* Alte Liste beim Laden stehen lassen und nur abblenden: nichts springt. */}
      <ul aria-busy={loading} style={{ opacity: loading ? 0.5 : 1 }}>
        {data?.items.map((p) => <li key={p.id}>{p.title}</li>)}
      </ul>

      {pages > 1 && (
        <nav aria-label="Seiten">
          <button type="button" disabled={page <= 1} onClick={() => update({ page: page > 2 ? String(page - 1) : '' })}>Zurück</button>
          <span>{page} / {pages}</span>
          <button type="button" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>Weiter</button>
        </nav>
      )}
    </section>
  )
}

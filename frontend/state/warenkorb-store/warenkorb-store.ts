/*
 * Warenkorb im Browser: persistiert, an den Nutzer gebunden, Mengen begrenzt
 *
 * Wozu:      Der Korb soll ein Neuladen überleben (localStorage), auf einem geteilten Gerät aber nicht dem
 *            nächsten Login gezeigt werden, und niemand soll mehr hineinlegen können, als da ist.
 * Ablauf:    1. Zustand: owner (wem der Korb gehört, null = Gast) und items.
 *            2. add(): gehört der Korb nicht dem aktuellen Nutzer, fängt er leer an. Gleiche Zeile
 *               (Produkt + Variante) wird zusammengeführt, die Menge gedeckelt.
 *            3. setQuantity() klemmt auf 1 .. min(Bestand, Obergrenze).
 *            4. visibleItems() gibt für fremde Körbe eine (immer dieselbe) leere Liste zurück.
 *            5. persist schreibt nach jeder Änderung; version + migrate fangen alte Formate ab.
 * Herkunft:  eigenes Projekt (privat): frontend/lib/store/shopCartStore.ts
 * Braucht:   zustand 5 (zustand/vanilla, damit der Store auch ohne React läuft; siehe warenkorb-store.tsx)
 * Starten:   npm i zustand && node warenkorb-store.ts
 * Geprüft:   ja, am 2026-11-15 mit node warenkorb-store.ts (Node 22, zustand 5) und tsc --noEmit --strict
 */
import { createStore } from 'zustand/vanilla'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

export interface Product { id: string; title: string; priceCents: number; stock: number | null }
export interface Variant { id: string; label: string; priceCents: number; stock: number | null }

export interface CartItem {
  productId: string
  variantId: string | null // null = Produkt ohne Varianten
  title: string
  // Geld immer als ganze Cent. 0.1 + 0.2 ist in Gleitkomma nicht 0.3.
  // Der Preis hier ist NUR Anzeige: Der Checkout schickt productId/variantId/quantity, der Server
  // rechnet mit seinen eigenen Preisen. Sonst bestellt jemand per Dev-Tools für 1 Cent.
  priceCents: number
  // null = wird auf Bestellung gefertigt, also unbegrenzt
  stock: number | null
  quantity: number
}

export const CART_MAX_QUANTITY = 99

// Zeilenschlüssel: dasselbe Produkt in zwei Größen sind zwei Zeilen. Der Doppelpunkt mit leerem
// Rest für "keine Variante" hält den Schlüssel eindeutig.
export function cartKey(i: Pick<CartItem, 'productId' | 'variantId'>): string {
  return `${i.productId}:${i.variantId ?? ''}`
}

const limitOf = (stock: number | null) => Math.min(CART_MAX_QUANTITY, stock ?? CART_MAX_QUANTITY)
const clamp = (quantity: number, stock: number | null) => Math.max(1, Math.min(limitOf(stock), Math.floor(quantity) || 1))

export interface CartState {
  owner: string | null
  items: CartItem[]
  add: (product: Product, quantity: number, variant?: Variant | null) => void
  setQuantity: (key: string, quantity: number) => void
  remove: (key: string) => void
  clear: () => void
}

// Speicher und "wer ist angemeldet" werden hereingereicht: im Browser localStorage und der Auth-Store,
// im Test ein Objekt und eine Variable.
export function createCartStore(opts: { storage: () => StateStorage; currentUserId: () => string | null }) {
  return createStore<CartState>()(
    persist(
      (set, get) => ({
        owner: null,
        items: [],

        add: (product, quantity, variant = null) => {
          const owner = opts.currentUserId()
          // Fremder Korb (anderer Login am selben Gerät): nicht ergänzen, sondern neu anfangen.
          const kept = get().owner === owner ? get().items : []
          const stock = variant ? variant.stock : product.stock
          const key = cartKey({ productId: product.id, variantId: variant?.id ?? null })
          const existing = kept.find((i) => cartKey(i) === key)
          const items = existing
            ? // Bestand gleich mit auffrischen: er kann sich seit dem ersten Hinzufügen geändert haben.
              kept.map((i) => (i === existing ? { ...i, stock, quantity: clamp(i.quantity + quantity, stock) } : i))
            : [...kept, {
                productId: product.id,
                variantId: variant?.id ?? null,
                title: variant ? `${product.title} – ${variant.label}` : product.title,
                priceCents: variant ? variant.priceCents : product.priceCents,
                stock,
                quantity: clamp(quantity, stock),
              }]
          set({ owner, items })
        },

        setQuantity: (key, quantity) =>
          set({ items: get().items.map((i) => (cartKey(i) === key ? { ...i, quantity: clamp(quantity, i.stock) } : i)) }),
        remove: (key) => set({ items: get().items.filter((i) => cartKey(i) !== key) }),
        clear: () => set({ items: [] }),
      }),
      {
        name: 'demo-shop-cart', // Schlüssel in localStorage; nie umbenennen, sonst sind alle Körbe weg
        storage: createJSONStorage(opts.storage),
        // Nur Daten speichern. (persist lässt Funktionen ohnehin weg, weil JSON sie nicht kennt;
        // partialize macht es ausdrücklich.)
        partialize: (s) => ({ owner: s.owner, items: s.items }),
        // Formatwechsel: Körbe von vor der Einführung der Varianten hatten kein variantId.
        // undefined würde in cartKey zwar auch '' ergeben, aber überall sonst als "fehlt" auffallen.
        version: 1,
        migrate: (persisted) => {
          const s = persisted as { owner: string | null; items: CartItem[] }
          return { ...s, items: s.items.map((i) => ({ ...i, variantId: i.variantId ?? null })) }
        },
      },
    ),
  )
}

// EINE leere Liste für alle. Gäbe visibleItems jedes Mal `[]` zurück, wäre das für React jedes Mal
// ein neuer Wert: useSyncExternalStore/zustand rendern dann endlos neu ("getSnapshot should be cached").
export const EMPTY: CartItem[] = []

/** Korb des aktuellen Nutzers; ein fremder Korb zählt als leer (er wird beim nächsten add() ersetzt). */
export function visibleItems(state: Pick<CartState, 'owner' | 'items'>, userId: string | null): CartItem[] {
  return state.owner === userId ? state.items : EMPTY
}

export const totalCents = (items: CartItem[]) => items.reduce((sum, i) => sum + i.priceCents * i.quantity, 0)
export const formatEuro = (cents: number) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(cents / 100)

// ---------- Demo ----------
// Eigene kleine Prüf-Funktion statt node:assert, damit die .tsx diese Datei für den Browser bündeln kann.
function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`Demo fehlgeschlagen: ${what}`)
}

if (import.meta.main) {
  const disk = new Map<string, string>()
  const storage = (): StateStorage => ({
    getItem: (k) => disk.get(k) ?? null,
    setItem: (k, v) => void disk.set(k, v),
    removeItem: (k) => void disk.delete(k),
  })
  let user: string | null = 'anna'
  const cart = createCartStore({ storage, currentUserId: () => user })
  const s = () => cart.getState()

  const scarf: Product = { id: 'p1', title: 'Schal', priceCents: 2450, stock: 3 }
  const hat: Product = { id: 'p2', title: 'Mütze', priceCents: 1800, stock: null }
  const sizeM: Variant = { id: 'v1', label: 'M', priceCents: 1990, stock: 1 }

  s().add(scarf, 2)
  s().add(scarf, 2) // zusammengeführt und auf den Bestand 3 gedeckelt
  s().add(hat, 1, sizeM)
  s().add(hat, 1, sizeM) // Einzelstück bleibt bei 1
  check(s().items.length === 2, 'zwei Zeilen')
  check(s().items[0]!.quantity === 3, 'Bestand deckelt')
  check(s().items[1]!.quantity === 1 && s().items[1]!.title === 'Mütze – M', 'Variante')
  check(totalCents(s().items) === 3 * 2450 + 1990, 'Summe in Cent')

  s().setQuantity('p1:', 0)
  check(s().items[0]!.quantity === 1, 'nie unter 1')

  // persistiert: ein zweiter Store auf demselben Speicher sieht den Korb
  const reloaded = createCartStore({ storage, currentUserId: () => user })
  check(reloaded.getState().items.length === 2, 'Neuladen behält den Korb')

  // anderer Nutzer am selben Gerät: sieht nichts, und sein erstes add() ersetzt den Korb
  user = 'ben'
  check(visibleItems(s(), user) === EMPTY && visibleItems(s(), user) === visibleItems(s(), user), 'fremder Korb = dieselbe leere Liste')
  s().add(hat, 500)
  check(s().owner === 'ben' && s().items.length === 1 && s().items[0]!.quantity === CART_MAX_QUANTITY, 'neu angefangen, Obergrenze 99')

  // altes Format (Version 0, ohne variantId) wird beim Laden angehoben
  disk.set('demo-shop-cart', JSON.stringify({ state: { owner: 'ben', items: [{ productId: 'p9', title: 'Alt', priceCents: 100, stock: null, quantity: 1 }] }, version: 0 }))
  const migrated = createCartStore({ storage, currentUserId: () => user })
  check(migrated.getState().items[0]!.variantId === null, 'migrate ergänzt variantId')

  console.log('ok:', formatEuro(totalCents(s().items)))
}

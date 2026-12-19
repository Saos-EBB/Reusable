/*
 * Warenkorb im Browser: React-Teil (Hook, Mengen-Stepper, "In den Korb", Korb-Liste)
 *
 * Wozu:      Zeigt, wie Komponenten den Korb-Store aus warenkorb-store.ts benutzen, ohne endlos neu zu
 *            rendern und ohne dass ein fremder Korb aufblitzt.
 * Ablauf:    1. Der Store wird einmal mit localStorage und "wer ist angemeldet" gebaut.
 *            2. useCartItems() wählt owner und items EINZELN aus dem Store und gibt für fremde Körbe die
 *               konstante leere Liste zurück.
 *            3. QuantityStepper ist eine reine Eingabe (value/onChange/max), der Store klemmt zusätzlich.
 *            4. AddToCart merkt sich lokal, dass gerade hinzugefügt wurde, und zeigt das an.
 * Herkunft:  eigenes Projekt (privat): frontend/components/shop/Cart.tsx (QuantityStepper, AddToCart),
 *            frontend/lib/store/shopCartStore.ts (useCartItems)
 * Braucht:   react 19, react-dom 19, zustand 5; warenkorb-store.ts im selben Ordner; esbuild für die Demo
 * Starten:   npx esbuild warenkorb-store.tsx --bundle --jsx=automatic --define:import.meta.main=false --outfile=demo.js
 *            (--define schaltet die Node-Demo am Ende von warenkorb-store.ts im Bundle ab)
 *            dann eine HTML-Seite mit <div id="demo-root"></div><script src="demo.js"></script> öffnen.
 * Geprüft:   ja, am 2026-11-15 mit esbuild-Bundle in headless Chromium (Playwright): hinzufügen, Stepper bis zum
 *            Bestand, Neuladen behält den Korb, Nutzerwechsel zeigt leeren Korb; dazu tsc --noEmit --strict
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useStore } from 'zustand'
import {
  CART_MAX_QUANTITY, EMPTY, cartKey, createCartStore, formatEuro, totalCents, visibleItems,
  type CartItem, type Product,
} from './warenkorb-store.ts'

// Im Projekt käme die Nutzer-ID aus dem Auth-Store. Hier reicht ein Eintrag in localStorage.
const currentUserId = () => { try { return localStorage.getItem('demo.user') } catch { return null } }

const cartStore = createCartStore({ storage: () => localStorage, currentUserId })

export function useCartItems(userId: string | null): CartItem[] {
  // Zwei getrennte Selektoren mit stabilen Rückgaben. Ein Selektor, der ein neues Objekt baut
  // (s => ({ owner: s.owner, items: s.items })) oder filtert, liefert bei jedem Aufruf einen neuen Wert
  // und damit eine Render-Schleife.
  const owner = useStore(cartStore, (s) => s.owner)
  const items = useStore(cartStore, (s) => s.items)
  return visibleItems({ owner, items }, userId)
}

// max: Bestand, damit man nicht mehr einstellt, als da ist. Die Grenze im Store bleibt trotzdem,
// die Oberfläche ist nicht der einzige Weg dorthin.
export function QuantityStepper({ value, onChange, label, max = CART_MAX_QUANTITY }: {
  value: number; onChange: (n: number) => void; label: string; max?: number
}) {
  return (
    // role="group" + aria-label: Screenreader lesen "Menge Schal, Gruppe" statt zweier namenloser Knöpfe.
    <div role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(value - 1)} disabled={value <= 1} aria-label="weniger">−</button>
      {/* aria-live: die neue Zahl wird vorgelesen, ohne dass der Fokus den Knopf verlässt */}
      <span aria-live="polite" data-testid={`qty-${label}`}>{value}</span>
      <button type="button" onClick={() => onChange(value + 1)} disabled={value >= Math.min(max, CART_MAX_QUANTITY)} aria-label="mehr">+</button>
    </div>
  )
}

export function AddToCart({ product }: { product: Product }) {
  // Nur die Aktion auswählen: sie ändert sich nie, die Komponente rendert bei Korb-Änderungen nicht neu.
  const add = useStore(cartStore, (s) => s.add)
  const [quantity, setQuantity] = useState(1)
  const [added, setAdded] = useState(false)

  if (product.stock === 0) return <p>Ausverkauft</p>
  return (
    <div>
      {/* Einzelstück: keine Mengenwahl anbieten */}
      {product.stock !== 1 && (
        <QuantityStepper value={quantity} label={`Menge ${product.title}`} max={product.stock ?? undefined}
          onChange={(n) => { setQuantity(n); setAdded(false) }} />
      )}
      <button type="button" data-testid={`add-${product.id}`} onClick={() => { add(product, quantity); setAdded(true) }}>
        {added ? 'Im Warenkorb ✓' : `${product.title} in den Warenkorb`}
      </button>
    </div>
  )
}

export function CartList({ userId }: { userId: string | null }) {
  const items = useCartItems(userId)
  const setQuantity = useStore(cartStore, (s) => s.setQuantity)
  const remove = useStore(cartStore, (s) => s.remove)

  if (items === EMPTY || items.length === 0) return <p data-testid="empty">Der Warenkorb ist leer.</p>
  return (
    <>
      <ul>
        {items.map((i) => (
          // key = Zeilenschlüssel (Produkt + Variante), nicht der Index: beim Entfernen einer Zeile
          // behielten sonst die folgenden den lokalen Zustand der gelöschten.
          <li key={cartKey(i)}>
            {i.title} · {formatEuro(i.priceCents)}
            <QuantityStepper value={i.quantity} label={`Menge ${i.title}`} max={i.stock ?? undefined}
              onChange={(n) => setQuantity(cartKey(i), n)} />
            <button type="button" onClick={() => remove(cartKey(i))}>Entfernen</button>
          </li>
        ))}
      </ul>
      {/* Anzeige. Die verbindliche Summe rechnet der Server beim Checkout aus seinen Preisen. */}
      <p data-testid="total">Summe: {formatEuro(totalCents(items))}</p>
    </>
  )
}

// ---------- Demo ----------
const PRODUCTS: Product[] = [
  { id: 'p1', title: 'Schal', priceCents: 2450, stock: 3 },
  { id: 'p2', title: 'Mütze', priceCents: 1800, stock: 1 },
]

function Demo() {
  const [userId, setUserId] = useState(currentUserId)
  const login = (id: string | null) => {
    if (id) localStorage.setItem('demo.user', id); else localStorage.removeItem('demo.user')
    setUserId(id)
  }
  return (
    <>
      <p>Angemeldet: {userId ?? 'Gast'}{' '}
        <button type="button" data-testid="switch" onClick={() => login(userId === 'anna' ? 'ben' : 'anna')}>Nutzer wechseln</button>
      </p>
      {PRODUCTS.map((p) => <AddToCart key={p.id} product={p} />)}
      <h2>Warenkorb</h2>
      <CartList userId={userId} />
    </>
  )
}

// Hinweis für Server-Rendering (Next.js): Der Korb kommt aus localStorage. Zähler und Liste erst nach dem
// Mount zeigen, sonst passt das Server-HTML nicht zum ersten Browser-Render (siehe hydration-sicher-localstorage).
const root = typeof document !== 'undefined' ? document.getElementById('demo-root') : null
if (root) createRoot(root).render(<Demo />)

/*
 * Klebender Shop-Header und klebende Filterleiste als React-Komponenten
 *
 * Wozu:      Dasselbe Layout wie in der HTML-Fassung: Header klebt oben (mit Safe-Area), die
 *            Filterleiste klebt direkt darunter. Dazu zwei React-Eigenheiten: der Korb-Zähler kommt
 *            aus localStorage und darf erst nach dem Mount erscheinen, und die Header-Höhe wird in
 *            einem Effekt gemessen.
 * Ablauf:    1. <ShopHeader>: Marke, Textlinks, Korb-Symbol. Aktiver Link per `aria-current`.
 *            2. useMounted(): beim ersten Render false (Server und Client gleich), danach true.
 *               Erst dann wird der Zähler gezeigt.
 *            3. useHeaderHeightVar(ref): ResizeObserver schreibt `--header-total` ans <html>.
 *            4. <FilterBar>: Pills mit `aria-pressed`; der Zustand gehört der Elternkomponente.
 * Herkunft:  eigenes Projekt (privat): frontend/app/(app)/layout.tsx, frontend/app/(app)/shop/ShopView.tsx
 * Braucht:   react 19 (geprüft mit 19.x); Klassen aus sticky-header-safe-area-gestapelt.css.
 *            Das Original nutzt Tailwind (`sticky top-[calc(env(safe-area-inset-top,0px)+7.25rem)]`).
 * Starten:   In ein React-Projekt legen und einbinden, z. B.
 *              <ShopHeader links={[{ href: '/shop', label: 'Shop' }]} pathname={pathname} cartCount={n} />
 *              <FilterBar categories={cats} active={cat} onChange={setCat} />
 *            In Next.js gehört 'use client' in die erste Zeile.
 * Geprüft:   ja, am 2026-11-15: `tsc --noEmit --strict`, mit esbuild gebündelt und mit Playwright 1.63
 *            (headless Chromium, 390x844 und 1280x800) in <StrictMode> geladen: Zähler erscheint,
 *            Header und Filterleiste kleben bündig übereinander, Pill-Klick filtert; keine Konsolenfehler.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';

export interface NavLink {
  href: string;
  label: string;
}

/**
 * false beim ersten Render, true danach. Wozu: Werte aus localStorage gibt es auf dem Server nicht.
 * Rendert der Client sofort „2“ und der Server nichts, meldet React einen Hydration-Fehler.
 */
function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}

/** Schreibt die gemessene Höhe des Elements als `--header-total` ans <html> (siehe .css, .filter-bar). */
function useHeaderHeightVar(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const write = () => root.style.setProperty('--header-total', `${element.offsetHeight}px`);
    const observer = new ResizeObserver(write);
    observer.observe(element);
    write();
    return () => {
      observer.disconnect();
      root.style.removeProperty('--header-total'); // sonst bleibt ein alter Wert, wenn der Header verschwindet
    };
  }, [ref]);
}

/** Aktiv ist ein Link auch auf Unterseiten: /shop gilt für /shop/123, aber nicht für /shopping. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/');
}

export function ShopHeader({ links, pathname, cartCount }: { links: NavLink[]; pathname: string; cartCount: number }) {
  const ref = useRef<HTMLElement>(null);
  const mounted = useMounted();
  useHeaderHeightVar(ref);

  return (
    <header ref={ref} className="shop-header">
      <div className="shop-header-inner">
        <a className="shop-brand" href="/">
          Marke
        </a>
        {/* Ein einziges <nav>; ob es neben der Marke oder in einer zweiten Zeile steht, entscheidet das CSS. */}
        <nav className="shop-links" aria-label="Shop">
          {links.map((link) => (
            <a key={link.href} href={link.href} aria-current={isActive(pathname, link.href) ? 'page' : undefined}>
              {link.label}
            </a>
          ))}
        </nav>
        <div className="shop-icons">
          <a className="icon-link" href="/shop/cart" aria-label={`Warenkorb, ${mounted ? cartCount : 0} Artikel`}>
            🛍
            {mounted && cartCount > 0 && (
              <span className="cart-count" aria-hidden="true">
                {cartCount}
              </span>
            )}
          </a>
        </div>
      </div>
    </header>
  );
}

export interface Category {
  id: string;
  label: string;
}

/** Kontrollierte Komponente: `active` = '' heißt „Alle“. Ein zweiter Klick auf die aktive Pill hebt den Filter auf. */
export function FilterBar({ categories, active, onChange }: { categories: Category[]; active: string; onChange: (id: string) => void }) {
  return (
    <div className="filter-bar">
      <nav className="pills" aria-label="Kategorie">
        <button type="button" className="pill" aria-pressed={active === ''} onClick={() => onChange('')}>
          Alle
        </button>
        {categories.map((category) => (
          <button
            key={category.id}
            type="button"
            className="pill"
            aria-pressed={active === category.id}
            onClick={() => onChange(active === category.id ? '' : category.id)}
          >
            {category.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

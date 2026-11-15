/*
 * Mobile App-Hülle in React: TopNav, BottomNav und Sidebar aus einer Liste
 *
 * Wozu:      Ein Layout rendert alle drei Navigationen gleichzeitig; das CSS zeigt je nach Breite
 *            TopNav + BottomNav (Handy) oder die Sidebar (Desktop). Kein `useMediaQuery`, das beim
 *            ersten Render raten müsste und auf dem Server gar nichts weiß.
 * Ablauf:    1. <AppShell items pathname badges>: das Gerüst; `children` ist die Seite.
 *            2. <NavList>: eine Komponente für BottomNav und Sidebar, Unterschied nur per CSS.
 *            3. Aktiv: `pathname === href || pathname.startsWith(href + '/')` -> aria-current="page".
 *            4. Zähler als Badge, über 9 steht „9+“.
 * Herkunft:  YourBrand: frontend/components/nav/TopNav.tsx, BottomNav.tsx, DesktopSidebar.tsx,
 *            frontend/app/(app)/layout.tsx
 * Braucht:   react 19 (geprüft mit 19.x); Klassen aus topnav-bottomnav-mobil.css. Im Original:
 *            next/navigation (usePathname), next/link, lucide-react, Tailwind.
 * Starten:   In ein React-Projekt legen:
 *              <AppShell items={items} pathname={pathname} badges={{ '/chat': 3 }}>…Seite…</AppShell>
 *            In Next.js: 'use client' in die erste Zeile, `pathname` aus usePathname(), <a> durch <Link> ersetzen.
 * Geprüft:   ja, am 2026-11-15: `tsc --noEmit --strict`, mit esbuild gebündelt und mit Playwright 1.63
 *            (headless Chromium, 390x844 und 1280x800) in <StrictMode> geladen: Sichtbarkeit je Breite,
 *            BottomNav am unteren Rand, aktiver Punkt auf Unterseite, Badge; keine Konsolenfehler.
 */
import type { ReactNode } from 'react';

export interface NavItem {
  href: string;
  label: string;
  /** `d`-Attribut eines 24x24-SVG-Pfads. */
  icon: string;
}

/** Mit Schrägstrich prüfen: '/chat' ist auf '/chat/42' aktiv, aber nicht auf '/chatter'. */
function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/');
}

function NavList({ items, pathname, badges }: { items: NavItem[]; pathname: string; badges: Record<string, number> }) {
  return (
    <ul>
      {items.map((item) => {
        const badge = badges[item.href] ?? 0;
        return (
          <li key={item.href}>
            <a className="nav-item" href={item.href} aria-current={isActive(pathname, item.href) ? 'page' : undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={item.icon} />
              </svg>
              <span>{item.label}</span>
              {badge > 0 && (
                <span className="nav-badge" aria-label={`${badge} ungelesen`}>
                  {badge > 9 ? '9+' : badge}
                </span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function AppShell({
  items,
  pathname,
  badges = {},
  children,
}: {
  items: NavItem[];
  pathname: string;
  badges?: Record<string, number>;
  children: ReactNode;
}) {
  return (
    <div className="shell">
      {/* Desktop. Am Handy per CSS display: none, damit auch aus Tab-Kreis und Screenreader verschwunden. */}
      <aside className="sidebar">
        <nav aria-label="Seitenleiste">
          <NavList items={items} pathname={pathname} badges={badges} />
        </nav>
      </aside>

      <div className="shell-column">
        {/* Handy: klebt oben und belegt Platz, der Inhalt beginnt von selbst darunter. */}
        <header className="topnav">
          <strong>Marke</strong>
          <a className="nav-item" href="/settings" aria-label="Einstellungen">
            ⚙
          </a>
        </header>

        {/* .shell-main hat unten Abstand für die fixe BottomNav (siehe CSS). */}
        <main className="shell-main">{children}</main>
        <footer className="shell-footer">© Beispiel</footer>
      </div>

      {/* Handy: fix am unteren Rand, liegt über dem Inhalt. */}
      <nav className="bottomnav" aria-label="Untere Leiste">
        <NavList items={items} pathname={pathname} badges={badges} />
      </nav>
    </div>
  );
}

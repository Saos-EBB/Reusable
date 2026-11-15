/*
 * App-Hülle: eine Liste von Einträgen für alle Navigationen, aktiver Punkt, Zähler
 *
 * Wozu:      BottomNav (Handy) und Sidebar (Desktop) zeigen dieselben Ziele. Damit sie nie
 *            auseinanderlaufen, gibt es EINE Liste; jede Navigation wird daraus gefüllt. Der aktive
 *            Punkt wird aus dem aktuellen Pfad bestimmt, nicht von Hand gesetzt.
 * Ablauf:    1. NAV_ITEMS: href, Label, SVG-Pfad des Symbols.
 *            2. renderNav(): füllt jede Liste mit `data-nav-list`.
 *            3. isActive(pathname, href): gleich ODER Unterseite (`href + '/'`).
 *            4. Aktiver Eintrag bekommt `aria-current="page"`; daran hängt auch das CSS.
 *            5. Zähler (ungelesene Nachrichten) als kleines Badge am Eintrag.
 * Herkunft:  YourBrand: frontend/components/nav/BottomNav.tsx, TopNav.tsx, DesktopSidebar.tsx,
 *            frontend/app/(app)/layout.tsx
 * Braucht:   nichts. Geprüft mit Node 22, TypeScript 6. Gehört zu topnav-bottomnav-mobil.html und .css.
 * Starten:   npx tsc --target es2022 --module es2022 topnav-bottomnav-mobil.ts
 *            dann `python3 -m http.server` und http://localhost:8000/topnav-bottomnav-mobil.html
 *            Nur isActive mit Assertions: node topnav-bottomnav-mobil.ts
 * Geprüft:   ja, am 2026-11-15 mit `node topnav-bottomnav-mobil.ts`, `tsc --strict` und, übersetzt, mit
 *            Playwright 1.63 (headless Chromium). 390x844: TopNav und BottomNav sichtbar, Sidebar nicht;
 *            BottomNav sitzt am unteren Fensterrand; am Seitenende liegen letzte Zeile und Footer über
 *            der Leiste. 1280x800: nur die Sidebar. Beide: Klick auf „Chat“ setzt aria-current in
 *            jeder Navigation, #/chat/42 lässt „Chat“ aktiv, Badge zeigt 3; keine Konsolenfehler.
 */

export interface NavItem {
  href: string;
  label: string;
  /** `d`-Attribut eines 24x24-SVG-Pfads. Im Original kommen die Symbole aus lucide-react. */
  icon: string;
}

const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Start', icon: 'M3 11l9-8 9 8v10H3z' },
  { href: '/discover', label: 'Entdecken', icon: 'M12 3a9 9 0 100 18 9 9 0 000-18z' },
  { href: '/chat', label: 'Chat', icon: 'M4 4h16v12H9l-5 4z' },
  { href: '/profile', label: 'Profil', icon: 'M12 12a4 4 0 100-8 4 4 0 000 8zm-8 9a8 8 0 0116 0z' },
];

/**
 * Aktiv ist der Eintrag auch auf seinen Unterseiten. Der Schrägstrich ist wichtig:
 * ein bloßes startsWith('/chat') würde auch '/chatter' treffen.
 */
export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(href + '/');
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createItem(item: NavItem, pathname: string, badge: number): HTMLLIElement {
  const li = document.createElement('li');
  const link = document.createElement('a');
  link.className = 'nav-item';
  link.href = '#' + item.href;
  // aria-current statt einer Klasse `active`: Screenreader sagen „aktuelle Seite“, und das CSS hängt am selben Attribut.
  if (isActive(pathname, item.href)) link.setAttribute('aria-current', 'page');

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true'); // rein dekorativ, das Label steht daneben
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', item.icon);
  svg.append(path);

  const label = document.createElement('span');
  label.textContent = item.label; // textContent, nie innerHTML: Labels können aus Übersetzungen oder vom Server kommen
  link.append(svg, label);

  if (badge > 0) {
    const count = document.createElement('span');
    count.className = 'nav-badge';
    count.textContent = badge > 9 ? '9+' : String(badge); // Breite begrenzen
    count.setAttribute('aria-label', `${badge} ungelesen`);
    link.append(count);
  }

  li.append(link);
  return li;
}

/** Füllt alle Listen neu. Bei vier Einträgen ist Neuaufbau einfacher als gezieltes Ändern. */
export function renderNav(pathname: string, badges: Record<string, number>): void {
  for (const list of document.querySelectorAll<HTMLElement>('[data-nav-list]')) {
    list.replaceChildren(...NAV_ITEMS.map((item) => createItem(item, pathname, badges[item.href] ?? 0)));
  }
}

if (typeof document !== 'undefined') {
  // Demo-Routing über den Hash (#/chat/42). In einer echten App kommt der Pfad vom Router.
  const currentPath = (): string => location.hash.slice(1) || '/dashboard';
  const badges = { '/chat': 3 };
  const update = (): void => {
    renderNav(currentPath(), badges);
    const title = document.getElementById('page-title');
    if (title) title.textContent = currentPath();
  };
  window.addEventListener('hashchange', update);
  update();
} else {
  // ---------- Demo ohne Browser: node topnav-bottomnav-mobil.ts ----------
  const assert = (ok: boolean, what: string): void => {
    if (!ok) throw new Error('Fehlgeschlagen: ' + what);
  };
  assert(isActive('/chat', '/chat'), 'gleiche Seite');
  assert(isActive('/chat/42', '/chat'), 'Unterseite');
  assert(!isActive('/chatter', '/chat'), 'nur gleicher Wortanfang zählt nicht');
  assert(!isActive('/', '/chat'), 'Startseite');
  console.log('Alle Prüfungen bestanden.');
}

/*
 * Schwere oder interne Teile nicht ausliefern: Dev-Werkzeug per Build-Konstante, Widgets erst auf Klick
 *
 * Wozu:      Zwei Arten von Code sollen Besucher nicht herunterladen müssen:
 *            (a) Werkzeuge nur für die Entwicklung (Farbregler, Debug-Panel): gehören gar nicht ins
 *                Produktions-Bundle, auch nicht versteckt.
 *            (b) Schwere Extras (Emulator, 3D-Ansicht, Demo): erst laden, wenn jemand sie startet.
 * Ablauf:    1. Dev-Werkzeug: auf Modulebene `process.env.NODE_ENV === 'development' ? dynamic(import) : () => null`.
 *               Der Bundler ersetzt NODE_ENV beim Bauen durch einen festen Text, der unerreichbare Zweig
 *               samt import() fällt weg, das Modul wird nie gebündelt.
 *            2. Widgets: eine Registry `Kennung → dynamic(() => import(...), { ssr: false })`. Jeder
 *               Eintrag wird ein eigenes Paket (Chunk).
 *            3. LazyWidget zeigt zuerst nur einen Start-Knopf. Erst der Klick rendert die dynamische
 *               Komponente, und erst das Rendern löst den Download aus.
 *            4. ZoomArea: Mausrad-Zoom erst nach einem Klick in die Fläche aktivieren.
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/site/SiteChrome.tsx, lib/site/ProjectWidget.tsx,
 *            lib/dev/DevPaletteLoader.tsx, lib/dev/SiteDevPanel.tsx, lib/portfolio/Renderer.tsx
 * Braucht:   next 16 (next/dynamic), react 19. Dazu die eigenen Module, die hier nur geladen werden:
 *            ./DevPanel (export DevPanel), ./widgets/Clock und ./widgets/Chart (je default export).
 * Starten:   In ein Next-Projekt legen (z. B. lib/), die drei Module daneben anlegen und in einer Seite
 *            <PageShell>…<LazyWidget id="clock" label="Uhr" />…</PageShell> verwenden.
 * Geprüft:   ja, am 2026-11-15 in einer Mini-App mit Next 16.4.6: nach `next build` kommt der Code von
 *            ./DevPanel in keiner Datei unter .next/static vor; mit Playwright 1.63 (headless Chromium)
 *            gegen `next start`: der Widget-Code wird erst nach dem Klick auf „starten“ geladen, das Rad
 *            scrollt vor dem Klick die Seite und zoomt danach; mit `next dev` erscheint das Dev-Panel.
 */
'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState, type ReactNode } from 'react';

// ---------- 1. Nur in der Entwicklung ----------

// Fallstricke:
// - Der Vergleich muss wörtlich `process.env.NODE_ENV === '…'` heißen und auf Modulebene stehen.
//   Nur dieses Muster ersetzt der Bundler beim Bauen durch true/false und kann dann den toten Zweig
//   mitsamt dem import() entfernen. Ein `{isDev && <DevPanel />}` im JSX blendet das Panel zwar aus,
//   aber das Modul bleibt im Bundle (und sein Quelltext für jeden lesbar).
// - Nicht über eine eigene Variable wie NEXT_PUBLIC_SHOW_DEV steuern, die man zur Laufzeit umstellen
//   möchte: Sie wird ebenfalls beim Bauen eingesetzt, sorgt aber leicht für die Annahme, man könne
//   das Panel „in Produktion kurz einschalten“.
// - ssr: false, weil das Panel sofort document/localStorage anfasst. Das geht nur in einer
//   Client-Komponente (deshalb 'use client' oben).
const DevPanel =
  process.env.NODE_ENV === 'development'
    ? dynamic(() => import('./DevPanel').then((m) => m.DevPanel), { ssr: false })
    : () => null;

/** Rahmen der Seite. Das Dev-Panel hängt einmal hier, nicht in jeder Unterseite. */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <DevPanel />
    </>
  );
}

/*
 * Zum Dev-Panel selbst (im Original ein Regler-Brett, das CSS-Variablen live überschreibt), drei
 * Dinge, die dort wichtig waren:
 * - Überschreiben per eingefügtem <style> mit `html .theme { --farbe: … }` statt `.theme { … }`:
 *   die höhere Spezifität gewinnt unabhängig davon, in welcher Reihenfolge die Stylesheets eingehängt werden.
 * - Die Ausgangswerte der Variablen EINMAL messen und merken, bevor etwas überschrieben wird. Eine
 *   spätere Messung würde die eigenen Überschreibungen als „Standard“ zurückliefern.
 * - Weil das Verzeichnis nie ausgeliefert wird, können Prüfskripte (z. B. „keine fremden Hosts im
 *   Code“) es überspringen; das gehört dann als Kommentar an diese Stelle.
 */

// ---------- 2. Registry: Kennung → Loader ----------

// dynamic() muss auf Modulebene aufgerufen werden, mit einem wörtlichen import('…') darin. Nur so
// erkennt der Bundler die Dateien und schneidet je Eintrag ein eigenes Paket. Eine Hilfsfunktion
// wie `load(name)` mit zusammengesetztem Pfad würde nichts aufteilen.
const LOADERS = {
  clock: dynamic(() => import('./widgets/Clock'), { ssr: false, loading: () => <p role="status">Lädt …</p> }),
  chart: dynamic(() => import('./widgets/Chart'), { ssr: false, loading: () => <p role="status">Lädt …</p> }),
} as const;

export type WidgetId = keyof typeof LOADERS;

/** Für Kennungen aus Daten (CMS, JSON): prüft und verengt den Typ in einem Schritt. */
export const hasWidget = (id: string): id is WidgetId => Object.hasOwn(LOADERS, id);

// ---------- 3. Erst auf Klick ----------

export function LazyWidget({ id, label }: { id: WidgetId; label: string }) {
  const [started, setStarted] = useState(false);

  // Solange die dynamische Komponente nicht gerendert wird, lädt der Browser ihr Paket nicht.
  // Der Platzhalter hat schon die spätere Größe, damit beim Start nichts verspringt.
  if (!started) {
    return (
      <button
        type="button"
        onClick={() => setStarted(true)}
        style={{ width: '100%', aspectRatio: '16 / 10', minHeight: 200, cursor: 'pointer' }}
      >
        ▶ starten
        <br />
        <small>{label}: läuft hier auf der Seite</small>
      </button>
    );
  }
  const Widget = LOADERS[id];
  return <Widget />;
}

// ---------- 4. Mausrad erst nach Klick ----------

/**
 * Fläche, in der das Mausrad zoomt, aber erst nachdem man hineingeklickt hat.
 * Ohne diese Stufe fängt die Fläche das Rad ab, sobald der Zeiger beim Scrollen darüber gerät:
 * die Seite bleibt hängen und der Inhalt zoomt, obwohl niemand das wollte.
 */
export function ZoomArea({ children }: { children: (zoom: number) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault(); // Seite nicht mitscrollen
      setZoom((z) => Math.min(4, Math.max(0.25, z * (event.deltaY < 0 ? 1.1 : 1 / 1.1))));
    };
    // Von Hand anmelden: Reacts onWheel ist passiv, preventDefault wäre dort wirkungslos
    // (und gäbe eine Warnung in der Konsole).
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [active]);

  return (
    <div
      ref={ref}
      tabIndex={0}
      onClick={() => setActive(true)}
      // Fokus verloren (Klick woanders, Tab): das Rad gehört wieder der Seite.
      onBlur={() => setActive(false)}
      style={{ outline: active ? '2px solid currentColor' : 'none', overflow: 'hidden' }}
      aria-label={active ? 'Zoom mit dem Mausrad aktiv' : 'Klicken, um mit dem Mausrad zu zoomen'}
    >
      {children(zoom)}
    </div>
  );
}

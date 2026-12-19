/*
 * Ein geteiltes Overlay für alle Karten; schwere Widgets erst beim ersten Öffnen laden und nie neu erzeugen
 *
 * Wozu:      Viele Karten haben „mehr dazu“ (Text, Bilder, Live-Demo). Ein Overlay pro Karte bläht das
 *            DOM auf, und Live-Demos (Canvas, Terminal, Spiel) sind teuer: ihr Code soll nicht mit der
 *            Seite laden, und ihr Zustand soll Schließen und Wiederöffnen überleben.
 * Ablauf:    1. Öffner sind beliebige Elemente mit `data-card="<id>"` und `data-facet="info|demo"`.
 *               Ein einziger Klick-Listener am document findet sie (auch später eingefügte).
 *            2. Das Overlay wird beim ersten Öffnen einmal gebaut; danach wird nur sein Inhalt getauscht.
 *            3. Text-Inhalte werden jedes Mal neu in den Body gesetzt.
 *            4. Ein Widget bekommt ein eigenes, dauerhaftes Host-Element. Beim ersten Öffnen wird der
 *               Widget-Code nachgeladen und in den Host gebaut.
 *            5. Der Host wird nur BEWEGT: ins Overlay hinein und, bevor anderer Inhalt kommt, zurück in
 *               einen versteckten Container. Er wird nie gelöscht, also läuft das Widget weiter.
 * Herkunft:  eigenes Projekt (privat): src/projects/facet-overlay.ts
 * Braucht:   nichts. Geprüft mit TypeScript 6.
 * Starten:   npx tsc --target es2022 --module es2022 geteiltes-overlay-lazy-widgets.ts
 *            Eine Seite daneben legen, die nur das Skript lädt (`?demo` schaltet die Demo am Dateiende ein):
 *              <!doctype html><meta charset="utf-8"><body>
 *              <script type="module" src="geteiltes-overlay-lazy-widgets.js?demo"></script>
 *            dann `python3 -m http.server` und die Seite öffnen.
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): vor dem ersten Öffnen ist nichts geladen; Demo öffnen lädt einmal;
 *            Zähler hochklicken, schließen, Info derselben Karte und Demo einer anderen Karte öffnen,
 *            zurück zur ersten Demo: Zählerstand und DOM-Knoten sind dieselben, geladen wurde je einmal;
 *            Esc und Klick auf den Hintergrund schließen, Fokus geht an den Öffner zurück; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Reihenfolge: ERST den Host parken, DANN den Body neu füllen. `innerHTML = …` oder
 *    `replaceChildren()` zerstört sonst den Host samt laufendem Widget.
 *  - `appendChild` auf ein Element, das schon im Dokument hängt, verschiebt es. Listener, Canvas-Inhalt
 *    und Timer bleiben. Ausnahme: ein <iframe> lädt bei jedem Umhängen neu.
 *  - Schlägt das Laden fehl, die Karte wieder als „nicht gebaut“ markieren, sonst gibt es keinen zweiten Versuch.
 *  - Dieses Overlay ist ein <div>: Tab kann auf die Seite dahinter wandern. Eine echte Fokus-Falle
 *    bringt <dialog> + showModal() mit, oder man fängt Tab am ersten/letzten Element selbst ab.
 */

/** Baut das Widget in den Host. Wird pro Karte genau einmal aufgerufen. */
type Mount = (host: HTMLElement) => void | Promise<void>;

export interface Card {
  id: string;
  title: string;
  info: string;
  /**
   * Lädt den Widget-Code. Im echten Projekt ein dynamischer Import, damit der Bundler daraus einen
   * eigenen Chunk macht:  load: () => import('./widgets/terminal').then((module) => module.mount)
   */
  load?: () => Promise<Mount>;
}

export function initSharedOverlay(cards: Card[]): void {
  const byId = new Map(cards.map((card) => [card.id, card]));

  // Dauerhafte Hosts: einer pro Karte, beim ersten Gebrauch angelegt, nie entfernt.
  const hosts = new Map<string, HTMLElement>();
  const mounted = new Set<string>();
  let activeHost: HTMLElement | null = null;
  let parking: HTMLElement | null = null;

  const parkingLot = (): HTMLElement => {
    if (!parking) {
      parking = document.createElement('div');
      parking.hidden = true; // versteckt, aber im Dokument: das Widget läuft unsichtbar weiter
      document.body.append(parking);
    }
    return parking;
  };

  const hostFor = (cardId: string): HTMLElement => {
    let host = hosts.get(cardId);
    if (!host) {
      host = document.createElement('div');
      host.className = 'widget-host';
      parkingLot().append(host);
      hosts.set(cardId, host);
    }
    return host;
  };

  /** Holt den gerade gezeigten Host aus dem Overlay, bevor dessen Inhalt ersetzt wird. */
  const parkActiveHost = (): void => {
    if (activeHost) parkingLot().append(activeHost);
    activeHost = null;
  };

  let overlay: HTMLElement | null = null;
  let opener: HTMLElement | null = null;

  const close = (): void => {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    document.documentElement.classList.remove('overlay-open');
    opener?.focus();
    opener = null;
  };

  const ensureOverlay = (): HTMLElement => {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'shared-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <div class="shared-overlay-backdrop" data-close></div>
      <div class="shared-overlay-panel" role="dialog" aria-modal="true" aria-labelledby="shared-overlay-title">
        <button class="shared-overlay-close" type="button" data-close aria-label="Schließen">✕</button>
        <h2 id="shared-overlay-title"></h2>
        <div class="shared-overlay-body"></div>
      </div>`;
    document.body.append(overlay);
    overlay.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('[data-close]')) close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
    });
    return overlay;
  };

  document.addEventListener('click', (event) => {
    const trigger = (event.target as HTMLElement).closest<HTMLElement>('[data-card][data-facet]');
    const card = byId.get(trigger?.dataset.card ?? '');
    if (!trigger || !card) return;

    const element = ensureOverlay();
    const body = element.querySelector<HTMLElement>('.shared-overlay-body')!;
    element.querySelector('#shared-overlay-title')!.textContent = card.title;

    parkActiveHost(); // immer zuerst, siehe Fallstricke

    if (trigger.dataset.facet === 'demo' && card.load) {
      const host = hostFor(card.id);
      body.replaceChildren(host);
      activeHost = host;
      if (!mounted.has(card.id)) {
        mounted.add(card.id); // sofort markieren: ein zweiter Klick während des Ladens lädt nicht doppelt
        host.textContent = 'Lädt …';
        card
          .load()
          .then((mount) => {
            host.textContent = '';
            return mount(host);
          })
          .catch(() => {
            mounted.delete(card.id);
            host.textContent = 'Konnte nicht geladen werden.';
          });
      }
    } else {
      body.textContent = card.info;
    }

    // Ein Öffner im Overlay selbst tauscht nur den Inhalt: der Fokus soll später zum ersten Öffner zurück.
    if (!element.contains(trigger)) opener = trigger;
    element.hidden = false;
    document.documentElement.classList.add('overlay-open');
    element.querySelector<HTMLElement>('.shared-overlay-close')!.focus();
  });
}

// ---------- Demo (nur mit ?demo an der Skript-URL) ----------

if (new URL(import.meta.url).searchParams.has('demo')) {
  const style = document.createElement('style');
  style.textContent = `
    body { margin: 0; padding: 1rem; font: 16px/1.5 system-ui, sans-serif; }
    .shared-overlay { position: fixed; inset: 0; z-index: 200; display: grid; place-items: center; }
    .shared-overlay[hidden] { display: none; }
    .shared-overlay-backdrop { position: absolute; inset: 0; background: rgb(0 0 0 / 0.5); }
    .shared-overlay-panel { position: relative; box-sizing: border-box; width: min(32rem, 100% - 2rem);
      max-height: 90dvh; overflow-y: auto; padding: 1rem; border-radius: 0.75rem; background: #fff; }
    .shared-overlay-close { float: right; }
    html.overlay-open, html.overlay-open body { overflow: hidden; }
    /* Am Handy ein Vollbild statt eines kleinen Fensters. */
    @media (max-width: 640px) {
      .shared-overlay-panel { width: 100%; height: 100%; max-height: none; border-radius: 0; }
    }
  `;
  document.head.append(style);

  // Stellvertreter für ein schweres Widget: ein Zähler mit eigenem Zustand.
  const loads: Record<string, number> = {};
  const counterWidget = (cardId: string) => async (): Promise<Mount> => {
    loads[cardId] = (loads[cardId] ?? 0) + 1;
    document.documentElement.dataset.loads = JSON.stringify(loads);
    await new Promise((resolve) => setTimeout(resolve, 100)); // so lange bräuchte der Chunk
    return (host) => {
      const button = document.createElement('button');
      let count = 0;
      button.className = 'counter';
      button.textContent = 'Zähler: 0';
      button.addEventListener('click', () => {
        count += 1;
        button.textContent = `Zähler: ${count}`;
      });
      host.append(button);
    };
  };

  const cards: Card[] = [
    { id: 'a', title: 'Karte A', info: 'Text zu Karte A.', load: counterWidget('a') },
    { id: 'b', title: 'Karte B', info: 'Text zu Karte B.', load: counterWidget('b') },
  ];
  for (const card of cards) {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<section><h2>${card.title}</h2>
         <button type="button" data-card="${card.id}" data-facet="info">Info</button>
         <button type="button" data-card="${card.id}" data-facet="demo">Live-Demo</button></section>`,
    );
  }
  initSharedOverlay(cards);
}

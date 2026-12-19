/*
 * Overlays über den URL-Hash statt eigener Seiten oder Router
 *
 * Wozu:      Impressum, Datenschutz oder eine Detailansicht als eigene Seite heißt: Seitenwechsel,
 *            der ganze JS-Kontext (laufender Player, Scroll-Position, Zustand) ist weg. Als versteckte
 *            Panels auf derselben Seite bleibt alles stehen. Der URL-Hash sagt, welches Panel offen ist.
 *            So gehen Deep-Links und der Zurück-Knopf ohne Router.
 * Ablauf:    1. Pro Route ein verstecktes Panel bauen. Öffner ist ein normales <a href="#impressum">.
 *            2. `hashchange` ruft render(): Panel zum aktuellen Hash zeigen, alle anderen verstecken,
 *               Seiten-Scroll sperren, Titel setzen.
 *            3. Schließen: Hash per `history.replaceState` entfernen und render() selbst aufrufen.
 *            4. Einmal render() beim Start, damit ein Deep-Link (Seite mit #impressum geöffnet) sofort greift.
 *            5. Zweite Form: Routen mit Parametern (#doc/<thema>/<schritt>), deren Anzeige erst beim
 *               ersten Öffnen nachgeladen wird.
 * Herkunft:  eigenes Projekt (privat): src/legal/legal-overlay.ts, src/engineering/index.ts
 * Braucht:   nichts. Geprüft mit TypeScript 6.
 * Starten:   npx tsc --target es2022 --module es2022 overlays-ueber-url-hash.ts
 *            Eine Seite daneben legen, die nur das Skript lädt (`?demo` schaltet die Demo am Dateiende ein):
 *              <!doctype html><meta charset="utf-8"><body>
 *              <script type="module" src="overlays-ueber-url-hash.js?demo"></script>
 *            dann `python3 -m http.server` und die Seite öffnen.
 * Geprüft:   ja, am 2026-11-16 mit `tsc --strict` und, übersetzt, mit Playwright 1.63 (headless Chromium,
 *            390x844 und 1280x800): Link öffnet das Panel und sperrt den Scroll; „Zurück“-Link leert den
 *            Hash ohne neuen Verlaufseintrag und die Scroll-Position der Seite bleibt; Browser-Zurück
 *            schließt; Deep-Link öffnet direkt; #doc/setup/2 lädt die Anzeige genau einmal nach und
 *            zeigt Schritt 2; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - `replaceState` löst kein `hashchange` aus. Nach dem Schließen muss render() von Hand laufen.
 *  - Warum replaceState und nicht `location.hash = ''`: das zweite legt einen weiteren Verlaufseintrag
 *    an und lässt ein nacktes „#“ in der Adresse stehen.
 *  - Der Schließen-Link hat href="#". Ohne preventDefault springt der Browser bei einem leeren
 *    Fragment an den Seitenanfang, die Scroll-Position der Seite wäre weg.
 *  - Hashes, die keine Route sind (normale Sprungmarken wie #kontakt), müssen weiter normal funktionieren:
 *    render() schließt dann nur.
 */

export interface PanelRoute {
  hash: string;
  title: string;
  /**
   * Eigener, fester Inhalt aus dem Quelltext, wird per innerHTML eingesetzt. Der Name sagt es: nie
   * Nutzereingaben, CMS-Text oder API-Antworten hier hinein (XSS). Solche Inhalte als Text einsetzen
   * (textContent) oder vorher mit einem Sanitizer (DOMPurify) bereinigen.
   */
  trustedHtml: string;
}

/** Entfernt den Hash aus der Adresse, ohne Verlaufseintrag und ohne Sprung. */
function clearHash(): void {
  history.replaceState(null, '', location.pathname + location.search);
}

// ---------- Form 1: feste Panels (#impressum, #datenschutz) ----------

export function initHashPanels(routes: PanelRoute[]): void {
  const panels = new Map<string, HTMLElement>();
  const siteTitle = document.title;

  const render = (): void => {
    const hash = location.hash.slice(1);
    const active = panels.has(hash) ? hash : null;

    document.documentElement.classList.toggle('panel-open', active !== null);
    document.title = active ? `${routes.find((route) => route.hash === active)!.title} – ${siteTitle}` : siteTitle;

    for (const [name, panel] of panels) {
      const isActive = name === active;
      if (isActive && panel.hidden) {
        panel.hidden = false;
        panel.scrollTop = 0; // jedes Öffnen beginnt oben
        panel.focus({ preventScroll: true });
      } else if (!isActive) {
        panel.hidden = true;
      }
    }
  };

  const close = (): void => {
    clearHash();
    render();
  };

  for (const route of routes) {
    const panel = document.createElement('div');
    panel.className = 'hash-panel';
    panel.hidden = true;
    panel.tabIndex = -1; // per Skript fokussierbar, damit Tastatur und Screenreader im Panel landen
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', route.title);
    panel.innerHTML = `<article>${route.trustedHtml}<p><a class="hash-panel-back" href="#">← Zurück</a></p></article>`;
    panel.querySelector('.hash-panel-back')!.addEventListener('click', (event) => {
      event.preventDefault();
      close();
    });
    document.body.append(panel);
    panels.set(route.hash, panel);
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panels.has(location.hash.slice(1))) close();
  });
  window.addEventListener('hashchange', render);
  render();
}

// ---------- Form 2: Route mit Parametern, Anzeige wird nachgeladen ----------

export interface DocRoute {
  topic: string;
  /** 0-basiert; in der URL steht der Schritt 1-basiert, weil Menschen sie lesen. */
  step: number;
}

export function parseDocRoute(hash: string, topics: string[]): DocRoute | null {
  const match = /^#doc\/([a-z0-9-]+)(?:\/(\d+))?$/.exec(hash);
  // Unbekanntes Thema = keine Route. So öffnet ein vertippter Link kein leeres Overlay.
  if (!match || !topics.includes(match[1])) return null;
  return { topic: match[1], step: match[2] ? Math.max(0, Number(match[2]) - 1) : 0 };
}

export interface DocViewer {
  show(route: DocRoute, close: () => void): void;
  hide(): void;
}

/**
 * `load` holt die eigentliche Anzeige, im echten Projekt `() => import('./viewer')`: ein eigener Chunk,
 * den nur lädt, wer das Overlay öffnet. Diese Datei hier bleibt der kleine Router.
 */
export function initDocOverlay(topics: string[], load: () => Promise<DocViewer>): void {
  let viewer: Promise<DocViewer> | null = null;
  let isOpen = false;

  const render = async (): Promise<void> => {
    const route = parseDocRoute(location.hash, topics);
    if (route) {
      isOpen = true;
      viewer ??= load(); // das Promise merken, nicht das Ergebnis: zwei schnelle Aufrufe laden nur einmal
      (await viewer).show(route, close);
    } else if (isOpen) {
      isOpen = false;
      (await viewer!).hide();
    }
  };

  const close = (): void => {
    clearHash();
    void render();
  };

  window.addEventListener('hashchange', () => void render());
  void render();
}

// ---------- Demo (nur mit ?demo an der Skript-URL) ----------

if (new URL(import.meta.url).searchParams.has('demo')) {
  document.title = 'Demo';
  const style = document.createElement('style');
  style.textContent = `
    body { margin: 0; padding: 1rem; font: 16px/1.5 system-ui, sans-serif; }
    .filler { height: 200vh; }
    /* Das Panel deckt die Seite ab und scrollt selbst. */
    .hash-panel { position: fixed; inset: 0; z-index: 100; overflow-y: auto; padding: 1rem; background: #fff; }
    .hash-panel[hidden] { display: none; }
    html.panel-open, html.panel-open body { overflow: hidden; }
  `;
  document.head.append(style);

  document.body.insertAdjacentHTML(
    'afterbegin',
    `<h1>Startseite</h1>
     <p class="filler">Viel Inhalt.</p>
     <nav><a href="#impressum">Impressum</a> · <a href="#datenschutz">Datenschutz</a> ·
          <a href="#doc/setup/2">Anleitung, Schritt 2</a> · <a id="kontakt" href="#kontakt">Sprungmarke</a></nav>`,
  );

  initHashPanels([
    { hash: 'impressum', title: 'Impressum', trustedHtml: '<h2>Impressum</h2><p>Max Mustermann, Musterstraße 1.</p>' },
    { hash: 'datenschutz', title: 'Datenschutz', trustedHtml: '<h2>Datenschutz</h2><p>Hier steht die Erklärung.</p>' },
  ]);

  let loads = 0;
  initDocOverlay(['setup'], async () => {
    loads += 1;
    document.documentElement.dataset.viewerLoads = String(loads);
    const box = document.createElement('div');
    box.className = 'hash-panel';
    box.id = 'doc-viewer';
    box.hidden = true;
    document.body.append(box);
    return {
      show(route, close) {
        box.replaceChildren(`Thema ${route.topic}, Schritt ${route.step + 1} `);
        const button = document.createElement('button');
        button.textContent = 'Schließen';
        button.addEventListener('click', close);
        box.append(button);
        box.hidden = false;
      },
      hide() {
        box.hidden = true;
      },
    };
  });
}

/*
 * Aktiven Nav-Link per IntersectionObserver setzen (Scrollspy)
 *
 * Wozu:      Auf einem One-Pager soll der Nav-Link der Sektion hervorgehoben sein, die man gerade
 *            liest. Ohne Scroll-Handler und ohne Positionen auszurechnen: der Browser meldet selbst,
 *            wenn eine Sektion ein schmales Band in der Bildschirmmitte berührt.
 * Ablauf:    1. Alle Nav-Links mit `href="#..."` einsammeln, daraus die Sektionen ableiten.
 *               Die Links sind die einzige Quelle; es gibt keine zweite Liste, die man pflegen muss.
 *            2. Ein IntersectionObserver mit rootMargin '-40% 0px -55% 0px': das Fenster wird oben um
 *               40 % und unten um 55 % verkleinert, übrig bleibt ein Band von 5 % Höhe knapp über der Mitte.
 *            3. Schneidet eine Sektion das Band, wird ihr Link aktiv und alle anderen inaktiv.
 * Herkunft:  eigenes Projekt (privat): js/main.js (setupNavActive)
 * Braucht:   nichts (IntersectionObserver gibt es in allen aktuellen Browsern).
 *            Gehört zu scrollspy-aktiver-nav-link.html und .css.
 * Starten:   scrollspy-aktiver-nav-link.html im Browser öffnen (Doppelklick reicht, kein Server nötig).
 * Geprüft:   ja, am 2026-11-15 mit Playwright 1.63 (headless Chromium, 390x844 und 1280x800): beim Laden
 *            ist „Start“ aktiv, nach Scrollen zu „Projekte“ nur dieser Link, Klick auf „Kontakt“
 *            aktiviert „Kontakt“; immer genau ein Link mit aria-current; keine Konsolenfehler.
 *
 * Fallstricke:
 *  - Das Band muss schmal sein. Bei einem hohen Band schneiden zwei Sektionen gleichzeitig, und es
 *    gewinnt, wer zuletzt gemeldet wurde.
 *  - Der Callback meldet nur ÄNDERUNGEN. Verlässt eine Sektion das Band, kommt ein Eintrag mit
 *    isIntersecting = false; der wird ignoriert, damit der letzte Link aktiv bleibt, bis die
 *    nächste Sektion übernimmt (Lücken zwischen Sektionen lassen sonst die Markierung flackern).
 *  - Eine letzte Sektion, die kürzer als etwa das halbe Fenster ist, erreicht das Band nie, weil die
 *    Seite vorher zu Ende ist. Abhilfe: ihr eine Mindesthöhe geben (hier min-height im CSS) oder das
 *    Band tiefer legen.
 *  - Ein fester Header verdeckt Sprungziele: `scroll-margin-top` an den Sektionen setzen (siehe CSS).
 */

function setupScrollSpy(linkSelector) {
  const links = Array.from(document.querySelectorAll(linkSelector));

  // href -> Sektion. getElementById statt querySelector(href): ein href wie "#1-abschnitt" oder
  // "https://…" wäre als CSS-Selektor ungültig und würde eine Ausnahme werfen.
  const linkBySection = new Map();
  for (const link of links) {
    const href = link.getAttribute('href') ?? '';
    if (!href.startsWith('#')) continue;
    // decodeURIComponent wirft bei kaputter %-Folge (href="#100%"): Link überspringen, Rest bleibt intakt.
    let id;
    try { id = decodeURIComponent(href.slice(1)); } catch { continue; }
    const section = document.getElementById(id);
    if (section) linkBySection.set(section, link);
  }
  if (linkBySection.size === 0) return;

  function activate(activeLink) {
    for (const link of linkBySection.values()) {
      const isActive = link === activeLink;
      link.classList.toggle('is-active', isActive);
      // aria-current sagt auch Screenreadern, wo man ist; die Klasse allein ist nur Farbe.
      if (isActive) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) activate(linkBySection.get(entry.target));
      }
    },
    // Reihenfolge wie bei margin: oben rechts unten links. Negative Werte verkleinern das Fenster.
    { rootMargin: '-40% 0px -55% 0px' },
  );

  for (const section of linkBySection.keys()) observer.observe(section);
}

setupScrollSpy('.nav-link');

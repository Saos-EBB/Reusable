/*
 * Header und Footer als Rand-Leisten, die nur am Seitenrand oder bei Maus an der Kante erscheinen (Vanilla-TS)
 *
 * Wozu:      Fixe Leisten verdecken auf einer langen Scroll-Seite dauerhaft Inhalt. Hier sind sie
 *            unsichtbar und erscheinen auf zwei Wegen; einer genügt:
 *            (a) der Scroll-Fortschritt liegt in den ersten bzw. letzten 10 % der Seite,
 *            (b) der Zeiger steht nahe der oberen bzw. unteren Kante des FENSTERS, egal wo man gerade ist.
 * Ablauf:    1. Zwei Eingaben werden gemerkt bzw. gelesen: Scroll-Fortschritt (0..1) und Zeigerhöhe.
 *            2. `render()` rechnet daraus zwei Wahrheitswerte und setzt die Klasse `is-visible`.
 *            3. `render()` läuft bei jedem `scroll` und jedem `pointermove`.
 *            4. Verlässt der Zeiger das Fenster, wird seine Höhe vergessen.
 *            Das Ein- und Ausblenden selbst ist CSS.
 * Herkunft:  eigenes Projekt (privat): src/scroll/edge-nav.ts, src/timings.ts (`TIMINGS.edgeNav`); auch
 *            eigenes Projekt (privat)/frontend/kev-dev. Im Original kommt der Fortschritt aus dem `scroll`-Ereignis
 *            von Lenis; hier aus dem des Fensters.
 * Braucht:   nichts zur Laufzeit; TypeScript zum Übersetzen. Gehört zu rand-leisten-header-footer.html
 * Starten:   npx tsc --target es2022 rand-leisten-header-footer.ts
 *            erzeugt rand-leisten-header-footer.js, das die HTML-Datei einbindet. Dann die HTML öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc 6.0 (--strict) und Playwright/Chromium über die HTML-Datei.
 */

// Schwellen an einer Stelle statt als Zahlen im Code verstreut.
const EDGE_NAV = {
  edge: 0.1, // Anteil der gesamten Scroll-Strecke, der als „am Seitenrand“ gilt
  hoverZone: 90, // px ab Fensterkante, in denen der Zeiger die Leiste hervorholt
} as const

function initEdgeNav(header: HTMLElement, footer: HTMLElement): void {
  // -1 = „noch kein Zeiger gesehen“. Auf reinen Touch-Geräten gibt es nie ein pointermove ohne
  // Berührung; der Wert bleibt -1, die Zeiger-Regeln greifen nie und allein die Scrollposition
  // entscheidet. Mit 0 als Startwert stünde der Zeiger scheinbar an der Oberkante und der Header
  // ginge nie weg.
  let pointerY = -1

  function scrollProgress(): number {
    const limit = document.documentElement.scrollHeight - window.innerHeight
    // Seite passt ganz ins Fenster: nicht durch 0 teilen. NaN würde beide Vergleiche unten falsch
    // machen und beide Leisten für immer verstecken.
    if (limit <= 0) return 0
    return Math.min(1, Math.max(0, window.scrollY / limit))
  }

  function render(): void {
    const progress = scrollProgress()
    const scrollable = document.documentElement.scrollHeight > window.innerHeight
    const nearTop = pointerY >= 0 && pointerY <= EDGE_NAV.hoverZone
    const nearBottom = pointerY >= 0 && pointerY >= window.innerHeight - EDGE_NAV.hoverZone

    // Solange Zeiger oder Tastaturfokus IN der Leiste sind, bleibt sie offen. Sonst klappt ein Menü,
    // das unter die Hover-Zone hinausragt, unter dem Zeiger weg.
    const inHeader = header.matches(':hover, :focus-within')
    const inFooter = footer.matches(':hover, :focus-within')

    // Eine einzige Stelle entscheidet. Die Handler unten ändern nur Eingaben und rufen render();
    // keiner schaltet selbst Klassen, sonst arbeiten zwei Regeln gegeneinander.
    header.classList.toggle('is-visible', progress <= EDGE_NAV.edge || nearTop || inHeader)
    footer.classList.toggle('is-visible', !scrollable || progress >= 1 - EDGE_NAV.edge || nearBottom || inFooter)
  }

  // Gibt es schon eine Scroll-Quelle (Smooth-Scroll-Bibliothek), deren Ereignis benutzen statt eines
  // zweiten Listeners: Zwei Quellen liefern leicht versetzte Werte.
  window.addEventListener('scroll', render, { passive: true })
  window.addEventListener('resize', render, { passive: true })

  window.addEventListener(
    'pointermove',
    (event) => {
      // Finger zählen nicht als „Zeiger an der Kante“: Sonst holte jedes Wischen am oberen Rand
      // die Leiste hervor und sie bliebe stehen, weil nach dem Loslassen kein Ereignis mehr kommt.
      if (event.pointerType === 'touch') return
      pointerY = event.clientY
      render()
    },
    { passive: true },
  )

  // `pointerout` feuert bei jedem Wechsel zwischen Elementen. Nur wenn es kein Ziel gibt
  // (`relatedTarget === null`), hat der Zeiger das ganze Fenster verlassen. Ohne das bliebe die
  // letzte Position gemerkt und die Leiste stünde offen, nachdem die Maus oben hinausgefahren ist.
  document.addEventListener('pointerout', (event) => {
    if (!event.relatedTarget) {
      pointerY = -1
      render()
    }
  })

  // Fokus per Tastatur ändert weder Scroll noch Zeiger, soll die Regel `:focus-within` aber auslösen.
  document.addEventListener('focusin', render)
  document.addEventListener('focusout', render)

  render()
}

const edgeHeader = document.querySelector<HTMLElement>('.site-header')
const edgeFooter = document.querySelector<HTMLElement>('.site-footer')
if (edgeHeader && edgeFooter) initEdgeNav(edgeHeader, edgeFooter)

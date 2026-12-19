/*
 * Inhalte als Daten: `type` wählt den Renderer (Registry)
 *
 * Wozu:      Eine Präsentation (oder jede Seite aus gleichartigen Blöcken) soll durch Daten wachsen, nicht
 *            durch Code. Eine Folie ist ein Objekt; ihr Feld `type` bestimmt, welche Funktion sie zeichnet.
 *            Neue Folie = ein Objekt mehr. Neuer Folientyp = ein Renderer plus ein Eintrag in der Registry.
 * Ablauf:    1. Datentypen: jede Folienart ist ein Objekt mit festem `type` und eigenen Feldern.
 *            2. Registry: Objekt `type → Renderer`. Der Renderer füllt den Folienkörper und darf eine
 *               Aufräumfunktion zurückgeben (Timer, Listener).
 *            3. Zweite Registry für Mobil mit nur den Typen, die dort anders aussehen; fehlt ein Typ,
 *               gilt der Desktop-Renderer.
 *            4. show(): Aufräumfunktion der alten Folie rufen, Renderer nachschlagen, zeichnen,
 *               Position je Deck merken.
 *            5. Renderer, die zu anderen Folien springen, tun das über das Platzhalter-Objekt `nav`,
 *               das der Einstieg füllt.
 * Herkunft:  eigenes Projekt (privat): src/types.ts, src/slides/index.ts, src/slides/nav.ts, src/memory.ts,
 *            src/mobile/bodies.ts, src/desktop.ts
 * Braucht:   nichts. Geprüft mit Node 22 (führt .ts direkt aus) und TypeScript 6.
 * Starten:   node inhalte-als-daten-renderer-registry.ts
 * Geprüft:   ja, am 2026-11-15 mit `node inhalte-als-daten-renderer-registry.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node`
 *            (mit @types/node)
 */

// ---------- 1. Daten ----------

interface SlideBase {
  title: string;
  note?: string; // Sprechernotiz, von keinem Renderer gezeichnet
}
interface CoverSlide extends SlideBase { type: 'cover'; claim: string }
interface PointsSlide extends SlideBase { type: 'points'; items: string[] }
interface TableSlide extends SlideBase { type: 'table'; head: string[]; rows: string[][] }
interface TickerSlide extends SlideBase { type: 'ticker'; everyMs: number }

// Das Original typisiert lose (`type: string; [field: string]: any`): schnell zu schreiben, aber ein
// Tippfehler in `type` oder ein fehlendes Feld fällt erst im Browser auf. Mit einer Union über `type`
// prüft der Compiler die Daten und weiß im Renderer, welche Felder es gibt.
type Slide = CoverSlide | PointsSlide | TableSlide | TickerSlide;

interface Deck {
  id: string;
  slides: Slide[];
}

// ---------- 2. Renderer und Registry ----------

// Nur das, was Renderer wirklich brauchen. Ein HTMLElement erfüllt das von selbst; so laufen
// die Renderer auch ohne Browser (Tests, Vorab-Rendern).
interface Target {
  innerHTML: string;
}

type Cleanup = () => void;
type Renderer<S extends Slide> = (body: Target, slide: S, deck: Deck) => void | Cleanup;

// Abgebildeter Typ: für JEDEN Wert von Slide['type'] muss ein Renderer mit genau dem passenden
// Folientyp da sein. Wer die Union erweitert und die Registry vergisst, bekommt einen Compilerfehler.
type Registry = { [K in Slide['type']]: Renderer<Extract<Slide, { type: K }>> };

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Platzhalter: Renderer rufen nav.go(), ohne den Einstieg zu importieren (der wiederum die Renderer
// importiert; das wäre ein Kreis). Der Einstieg ersetzt die leeren Funktionen beim Start.
const nav = {
  go: (_index: number): void => {},
};

const cover: Renderer<CoverSlide> = (body, slide, deck) => {
  // Die Agenda entsteht aus den Daten des Decks; sie kann nie von den Folien abweichen.
  const agenda = deck.slides
    .slice(1)
    .map((s, i) => `<li><button data-go="${i + 1}">${esc(s.title)}</button></li>`)
    .join('');
  body.innerHTML = `<h1>${esc(slide.title)}</h1><p>${esc(slide.claim)}</p><ol>${agenda}</ol>`;
  // Im Browser würden hier Klick-Listener an [data-go] gehängt, die nav.go(index) rufen.
};

const points: Renderer<PointsSlide> = (body, slide) => {
  body.innerHTML = `<h2>${esc(slide.title)}</h2><ul>${slide.items.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
};

const table: Renderer<TableSlide> = (body, slide) => {
  const head = slide.head.map((h) => `<th>${esc(h)}</th>`).join('');
  const rows = slide.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  body.innerHTML = `<h2>${esc(slide.title)}</h2><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
};

// Ein Renderer mit laufendem Zustand: er MUSS eine Aufräumfunktion zurückgeben, sonst tickt der
// Timer weiter, während längst eine andere Folie zu sehen ist, und überschreibt deren Inhalt.
const ticker: Renderer<TickerSlide> = (body, slide) => {
  let count = 0;
  const draw = (): void => {
    body.innerHTML = `<h2>${esc(slide.title)}</h2><output>${count}</output>`;
  };
  draw();
  const timer = setInterval(() => {
    count += 1;
    draw();
  }, slide.everyMs);
  return () => clearInterval(timer);
};

const RENDER: Registry = { cover, points, table, ticker };

// ---------- 3. Mobil: eigenes Muster nur, wo nötig ----------

// Partial: nicht jeder Typ braucht eine Mobil-Fassung. Eine breite Tabelle wird zu Karten,
// alles andere nimmt den Desktop-Renderer.
const RENDER_MOBILE: Partial<Registry> = {
  table: (body, slide) => {
    const cards = slide.rows
      .map((r) => `<dl>${r.map((c, i) => `<dt>${esc(slide.head[i] ?? '')}</dt><dd>${esc(c)}</dd>`).join('')}</dl>`)
      .join('');
    body.innerHTML = `<h2>${esc(slide.title)}</h2>${cards}`;
  },
};

// Die eine Stelle, an der die Zuordnung type → Renderer aufgelöst wird. TypeScript kann nicht
// beweisen, dass RENDER[slide.type] zu genau dieser Folie gehört (korrelierte Unions), daher der
// Cast. Die Zusicherung liefert der Typ `Registry` oben.
function rendererFor(slide: Slide, mobile: boolean): Renderer<Slide> {
  const own = mobile ? RENDER_MOBILE[slide.type] : undefined;
  return (own ?? RENDER[slide.type]) as Renderer<Slide>;
}

// ---------- 4. Zuletzt gesehene Folie je Deck ----------

interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function createMemory(store: KeyValueStore | undefined, key = 'deck-positions') {
  let positions: Record<string, number> = {};
  // localStorage kann fehlen oder werfen (privater Modus, gesperrte Cookies) und der Inhalt kann
  // kaputt sein. In allen Fällen: leer anfangen statt abstürzen.
  try {
    positions = JSON.parse(store?.getItem(key) ?? '{}') ?? {};
  } catch {
    /* startet leer */
  }
  return {
    last: (deckId: string): number => positions[deckId] ?? 0,
    remember(deckId: string, index: number): void {
      if (positions[deckId] === index) return;
      positions[deckId] = index;
      try {
        store?.setItem(key, JSON.stringify(positions));
      } catch {
        /* dann eben nur bis zum Neuladen gemerkt */
      }
    },
  };
}

// ---------- 5. Der Einstieg: zeigt Folien und füllt `nav` ----------

function createPresenter(deck: Deck, body: Target, options: { mobile?: boolean; store?: KeyValueStore } = {}) {
  const memory = createMemory(options.store);
  let cleanup: void | Cleanup;
  let current = -1;

  function show(index: number): void {
    const slide = deck.slides[index];
    if (!slide) return; // gemerkte Position kann nach dem Kürzen eines Decks ins Leere zeigen
    cleanup?.(); // erst die alte Folie abräumen, dann zeichnen
    cleanup = rendererFor(slide, options.mobile ?? false)(body, slide, deck);
    current = index;
    memory.remember(deck.id, index);
  }

  nav.go = show;
  show(memory.last(deck.id));

  return {
    show,
    next: () => show(current + 1),
    current: () => current,
    dispose: () => cleanup?.(),
  };
}

// ---------- Demo ----------

import assert from 'node:assert/strict';

const deck: Deck = {
  id: 'demo',
  slides: [
    { type: 'cover', title: 'Bestellsystem', claim: 'Drei Dienste, eine Datenbank' },
    { type: 'points', title: 'Ziele', items: ['Schnell', 'Nachvollziehbar <immer>'] },
    { type: 'table', title: 'Kosten', head: ['Posten', 'Euro'], rows: [['Server', '20'], ['Domain', '1']] },
    { type: 'ticker', title: 'Live', everyMs: 10 },
  ],
};

// Ersatz für localStorage und ein DOM-Element, damit die Demo in Node läuft.
const fakeStorage = new Map<string, string>();
const store: KeyValueStore = {
  getItem: (k) => fakeStorage.get(k) ?? null,
  setItem: (k, v) => void fakeStorage.set(k, v),
};
const body: Target = { innerHTML: '' };

async function main(): Promise<void> {
  const presenter = createPresenter(deck, body, { store });
  assert.match(body.innerHTML, /<h1>Bestellsystem<\/h1>/);
  assert.match(body.innerHTML, /data-go="2">Kosten/, 'Agenda kommt aus den Daten');

  presenter.next();
  assert.match(body.innerHTML, /Nachvollziehbar &lt;immer&gt;/, 'Daten werden maskiert');

  nav.go(2); // so springt ein Renderer, ohne den Presenter zu kennen
  assert.match(body.innerHTML, /<table>/);

  // Mobil: Tabelle hat ein eigenes Muster, Punkte fallen auf den Desktop-Renderer zurück.
  const mobileBody: Target = { innerHTML: '' };
  const mobile = createPresenter(deck, mobileBody, { mobile: true, store });
  assert.equal(mobile.current(), 2, 'gemerkte Position wird wieder geöffnet');
  assert.match(mobileBody.innerHTML, /<dl><dt>Posten<\/dt><dd>Server<\/dd>/);
  mobile.show(1);
  assert.match(mobileBody.innerHTML, /<ul>/);

  // Aufräumen: nach dem Wechsel weg von der Ticker-Folie darf nichts mehr überschrieben werden.
  presenter.show(3);
  await new Promise((r) => setTimeout(r, 35));
  assert.match(body.innerHTML, /<output>[1-9]/, 'Ticker läuft');
  presenter.show(1);
  const frozen = body.innerHTML;
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(body.innerHTML, frozen, 'Timer der alten Folie wurde gestoppt');

  // Kaputter Speicherinhalt führt nicht zum Absturz.
  fakeStorage.set('deck-positions', '{kaputt');
  assert.equal(createMemory(store).last('demo'), 0);

  console.log('ok: Registry, Mobil-Rückfall, Aufräumen, gemerkte Position');
}

// Kein Top-Level-await: die Datei soll auch ohne package.json mit "type": "module" laufen.
main();

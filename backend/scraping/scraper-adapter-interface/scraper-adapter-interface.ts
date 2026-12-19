/*
 * Scraper-Adapter-Interface mit Registry im Code
 *
 * Wozu:      Mehrere Portale liefern dieselbe Art Daten, aber jedes auf anderem Weg (HTML, eingebetteter
 *            Zustand, Browser nötig). Der Runner soll davon nichts wissen. Jedes Portal ist deshalb ein
 *            Objekt mit derselben Form; eine JSON-Konfiguration schaltet Portale nur ein oder aus und
 *            liefert die Suchanfragen.
 * Ablauf:    1. Interface ScraperAdapter: name, kind ('fetch' | 'browser'), querySchema, scrape(options).
 *            2. Registry im Code: Name → Adapter.
 *            3. Konfiguration (aus JSON): je Name { enabled, queries }. Geprüft gegen querySchema.
 *            4. Runner: nimmt die eingeschalteten Namen, ruft scrape() auf, reicht Callbacks und das
 *               keep-Prädikat durch. Browser-Adapter laufen nacheinander, fetch-Adapter parallel.
 *            5. Ein Fehler in einem Adapter landet in dessen Ergebnis, die anderen laufen weiter.
 * Herkunft:  eigenes Projekt (privat): scrapers/interface.ts, lib/scrape-setup.ts; eigenes Projekt (privat): scrapers/interface.ts,
 *            scrapers/registry.ts; eigenes Projekt (privat)/tools/scrape-to-mail: scrapers/interface.ts, lib/sources.ts
 * Braucht:   nichts (die echten Adapter nutzen fetch bzw. playwright)
 * Starten:   node scraper-adapter-interface.ts
 * Geprüft:   ja, am 2026-11-15 mit node scraper-adapter-interface.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Die Registry wird bewusst NICHT aus der JSON-Datei abgeleitet: ein Portal braucht einen Adapter, und
 *   den kann keine JSON-Datei mitbringen. Die Datei konfiguriert nur, was im Code steht; ein
 *   unbekannter Name ist ein Konfigurationsfehler, kein neues Portal.
 * - querySchema ist ein Pflichtfeld. Ein Adapter ohne Schema kompiliert nicht, also kann die
 *   Einstellungsseite für jedes Portal ein Formular bauen.
 * - Eine Suchanfrage bleibt ein loser Record<string, string>. So kommt sie aus der Datei; ein strenger
 *   Typ würde nur vortäuschen, dass die Datei geprüft wäre. Geprüft wird zur Laufzeit an der Grenze.
 * - `kind` gibt es nur für den Scheduler: jeder Browser-Adapter startet ein Chromium. Mehrere davon
 *   gleichzeitig kosten viel RAM und machen Timeouts wahrscheinlicher.
 * - `keep` filtert schon im Adapter, vor dem teuren Detail-Abruf, nicht erst am Ende.
 */
import assert from 'node:assert/strict';

// --- Vertrag ----------------------------------------------------------------------------------

export interface ScrapedItem { source: string; url: string; title: string; location?: string }

export type SourceQuery = Record<string, string>;

export interface QueryField {
  key: string;
  label: string;
  required: boolean;
  // Wie der Wert verwendet wird: als Pfadsegment, wörtlich als Suchtext oder als Zahl.
  format: 'slug' | 'text' | 'number';
}

export interface ScrapeOptions {
  queries: SourceQuery[];
  keep?: (item: ScrapedItem) => boolean;
  onProgress?: (current: number, total: number) => void;
  onUnitDone?: (items: ScrapedItem[]) => void; // eine fertige Seite/ein fertiger Block
}

export interface ScraperAdapter {
  name: string;
  kind: 'fetch' | 'browser';
  querySchema: QueryField[];
  scrape(options: ScrapeOptions): Promise<ScrapedItem[]>;
}

// Prüfung an der Grenze: Pflichtfelder da, keine unbekannten Schlüssel, Zahlen sind Zahlen.
export function queryErrors(schema: QueryField[], query: SourceQuery): string[] {
  const errors: string[] = [];
  for (const f of schema) {
    const value = query[f.key]?.trim();
    if (!value) { if (f.required) errors.push(`${f.label} fehlt`); continue; }
    if (f.format === 'number' && !/^\d+$/.test(value)) errors.push(`${f.label} muss eine Zahl sein`);
  }
  for (const key of Object.keys(query)) {
    if (!schema.some((f) => f.key === key)) errors.push(`unbekanntes Feld "${key}"`);
  }
  return errors;
}

// --- Zwei Adapter (hier Attrappen; echte holen Seiten per fetch bzw. Playwright) ---------------

let browsersOpen = 0, maxBrowsersOpen = 0; // nur für die Demo

const portalA: ScraperAdapter = {
  name: 'portal-a',
  kind: 'fetch',
  querySchema: [
    { key: 'keyword', label: 'Suchbegriff', required: true, format: 'slug' },
    { key: 'city', label: 'Ort', required: false, format: 'slug' },
  ],
  async scrape({ queries, keep = () => true, onProgress, onUnitDone }) {
    const found: ScrapedItem[] = [];
    for (const [i, q] of queries.entries()) {
      onProgress?.(i + 1, queries.length);
      const page = ['Wien', 'Linz'].map((city, n) =>
        ({ source: 'portal-a', url: `http://localhost/a/${q.keyword}/${n}`, title: `${q.keyword} ${n}`, location: city })).filter(keep);
      onUnitDone?.(page);
      found.push(...page);
    }
    return found;
  },
};

const browserPortal = (name: string, fail = false): ScraperAdapter => ({
  name,
  kind: 'browser',
  querySchema: [{ key: 'q', label: 'Suche', required: true, format: 'text' }],
  async scrape({ queries, keep = () => true }) {
    maxBrowsersOpen = Math.max(maxBrowsersOpen, ++browsersOpen);
    try {
      await new Promise((r) => setTimeout(r, 20));
      if (fail) throw new Error('Seite hat ihr Layout geändert');
      return queries.map((q) => ({ source: name, url: `http://localhost/${name}/${q.q}`, title: q.q, location: 'Linz' })).filter(keep);
    } finally {
      browsersOpen--;
    }
  },
});

// --- Registry und Konfiguration ---------------------------------------------------------------

export const adapterRegistry: Record<string, ScraperAdapter> = {
  'portal-a': portalA,
  'portal-b': browserPortal('portal-b'),
  'portal-c': browserPortal('portal-c', true),
};

// So sieht config/sources.json aus.
type SourcesConfig = Record<string, { enabled: boolean; queries: SourceQuery[] }>;

// --- Runner: kennt nur das Interface ----------------------------------------------------------

export interface SourceOutcome { name: string; items: ScrapedItem[]; error?: string }

export async function runScrape(
  config: SourcesConfig,
  registry: Record<string, ScraperAdapter>,
  keep?: (item: ScrapedItem) => boolean,
  onProgress?: (name: string, current: number, total: number) => void,
): Promise<SourceOutcome[]> {
  const enabled = Object.entries(config).filter(([, c]) => c.enabled);
  for (const [name, c] of enabled) {
    const adapter = registry[name];
    if (!adapter) throw new Error(`Konfiguration nennt unbekanntes Portal "${name}"`);
    for (const q of c.queries) {
      const errors = queryErrors(adapter.querySchema, q);
      if (errors.length) throw new Error(`${name}: ${errors.join(', ')}`);
    }
  }

  const runOne = async (name: string): Promise<SourceOutcome> => {
    try {
      const items = await registry[name].scrape({
        queries: config[name].queries, keep,
        onProgress: (current, total) => onProgress?.(name, current, total),
      });
      return { name, items };
    } catch (err) {
      return { name, items: [], error: (err as Error).message }; // ein Portal kaputt ≠ Lauf kaputt
    }
  };

  const names = enabled.map(([name]) => name);
  const fetchRuns = names.filter((n) => registry[n].kind === 'fetch').map(runOne); // parallel
  const browserOutcomes: SourceOutcome[] = [];
  for (const n of names.filter((n) => registry[n].kind === 'browser')) browserOutcomes.push(await runOne(n)); // nacheinander
  return [...await Promise.all(fetchRuns), ...browserOutcomes];
}

// --- Demo -------------------------------------------------------------------------------------

const config: SourcesConfig = {
  'portal-a': { enabled: true, queries: [{ keyword: 'developer' }, { keyword: 'support', city: 'linz' }] },
  'portal-b': { enabled: true, queries: [{ q: 'typescript' }] },
  'portal-c': { enabled: true, queries: [{ q: 'node' }] },
};
const progress: string[] = [];
const outcomes = await runScrape(config, adapterRegistry, (item) => item.location === 'Linz',
  (name, current, total) => progress.push(`${name} ${current}/${total}`));

assert.deepEqual(outcomes.map((o) => [o.name, o.items.length, o.error ?? null]), [
  ['portal-a', 2, null],                           // 4 gefunden, keep lässt nur Linz durch
  ['portal-b', 1, null],
  ['portal-c', 0, 'Seite hat ihr Layout geändert'], // Fehler bleibt bei diesem Portal
]);
assert.deepEqual(progress, ['portal-a 1/2', 'portal-a 2/2']);
assert.equal(maxBrowsersOpen, 1, 'Browser-Adapter liefen nie gleichzeitig');

// Ausgeschaltet heißt: läuft nicht. Unbekannt oder falsch ausgefüllt heißt: Fehler vor dem Start.
assert.equal((await runScrape({ 'portal-a': { enabled: false, queries: [] } }, adapterRegistry)).length, 0);
await assert.rejects(() => runScrape({ 'portal-x': { enabled: true, queries: [] } }, adapterRegistry), /unbekanntes Portal/);
await assert.rejects(() => runScrape({ 'portal-a': { enabled: true, queries: [{ city: 'wien', page: '2' }] } }, adapterRegistry),
  /Suchbegriff fehlt, unbekanntes Feld "page"/);

console.log('ok: Runner kennt nur das Interface, Registry im Code, Konfiguration schaltet nur');

/*
 * Eingebetteten Seitenzustand lesen (Vue-State, Remix-Context, JSON-LD) und die __name-Falle bei Playwright
 *
 * Wozu:      Viele Seiten liefern ihre Daten schon strukturiert mit: als JavaScript-Zuweisung im HTML, als
 *            Hydration-Zustand in einem window-Global oder als JSON-LD für Suchmaschinen. Das zu lesen
 *            ist stabiler als CSS-Selektoren, die bei jedem Redesign brechen.
 * Ablauf:    Weg A, Zuweisung im HTML (z. B. window.VUE_INITIAL_STATE = {...}):
 *              1. Position der Zuweisung suchen, bis zum nächsten </script> ausschneiden, JSON.parse.
 *            Weg B, JSON-LD:
 *              1. Alle <script type="application/ld+json"> einsammeln, einzeln parsen.
 *              2. Den Block mit dem gesuchten @type nehmen, kaputte Blöcke überspringen.
 *            Weg C, Hydration-Zustand im Browser (Remix / React Router):
 *              1. Seite mit Playwright laden (domcontentloaded reicht).
 *              2. Pollen: bekannte Global-Namen zuerst, dann jeder window["__*"] mit .state.loaderData.
 *              3. Gefunden: Objekt per page.evaluate herausholen. Timeout: Diagnose ausgeben, dann werfen.
 *            Die Parser sind reine Funktionen (HTML bzw. Objekt rein, Daten raus) und werden gegen
 *            gespeicherte Beispielseiten getestet, nicht gegen das Netz.
 * Herkunft:  eigenes Projekt (privat): scrapers/karriere-at.ts (extractVueState), scrapers/devjobs-at.ts,
 *            scrapers/jobs-at.ts; eigenes Projekt (privat)/tools/scrape-to-mail: scrapers/devjobs-at.ts
 * Braucht:   Weg A und B: nichts. Weg C: playwright 1.x mit Chromium; geprüft mit 1.63
 * Starten:   node eingebettete-seitendaten-statt-dom.ts   (Demo-Seiten kommen von localhost)
 * Geprüft:   ja, am 2026-11-15 mit node eingebettete-seitendaten-statt-dom.ts (Node 22.23, playwright 1.63,
 *            Chromium headless) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Die __name-Falle: page.evaluate(fn) schickt nicht die Funktion, sondern ihren QUELLTEXT in den
 *   Browser, einen anderen JavaScript-Realm. Läuft das Skript über tsx/esbuild, wird jede benannte
 *   Hilfsfunktion im Callback (const isState = (v) => …) zu __name((v) => …, "isState") umgeschrieben.
 *   Diesen Helfer gibt es nur in Node. Im Browser: "ReferenceError: __name is not defined". Deshalb im
 *   Callback KEINE benannten Hilfsfunktionen definieren, Prüfungen notfalls inline wiederholen.
 *   Aus demselben Grund kann der Callback keine Variablen von außen benutzen: alles als Argument übergeben.
 * - Der Name des Globals wurde im Original schon einmal umbenannt. Der generische Scan übersteht das.
 * - Großzügiges Timeout (im Original 45 s): Hydration dauert unter Last deutlich länger als lokal.
 * - Bei Timeout nicht blind werfen: Titel und vorhandene __-Globals ausgeben. Dann sieht man sofort, ob
 *   der Name sich geändert hat (Liste ergänzen) oder ob es nur zu langsam war (Timeout erhöhen).
 * - Weg A per indexOf reicht nur, wenn im Script-Block genau eine Zuweisung steht und im JSON kein
 *   "</script>" vorkommt. Sonst braucht es Klammerzählen.
 * - Parser schlucken Fehler und liefern "nichts" (null / leere Liste). Ein kaputter Eintrag soll nicht
 *   den ganzen Lauf beenden.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';

// --- Weg A: Zuweisung im HTML ausschneiden -----------------------------------------------------

export function extractAssignedState(html: string, variable: string): unknown {
  const start = html.indexOf(variable);
  if (start === -1) return null;
  const end = html.indexOf('</script>', start);
  if (end === -1) return null;
  const json = html.slice(start + variable.length, end).trim()
    .replace(/^=\s*/, '')
    .replace(/;\s*$/, '');
  try { return JSON.parse(json); } catch { return null; }
}

// --- Weg B: JSON-LD ----------------------------------------------------------------------------

export function extractJsonLd(html: string, type: string): Record<string, unknown> | null {
  const blocks = html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, raw] of blocks) {
    let data: unknown;
    try { data = JSON.parse(raw.trim()); } catch { continue; } // ein kaputter Block darf die anderen nicht kosten
    // Manche Seiten liefern ein Array von Objekten in einem Block.
    for (const entry of Array.isArray(data) ? data : [data]) {
      if (entry && typeof entry === 'object' && (entry as Record<string, unknown>)['@type'] === type) {
        return entry as Record<string, unknown>;
      }
    }
  }
  return null;
}

// --- Weg C: Hydration-Zustand aus window-Globals -----------------------------------------------

// Bekannte Namen, damit der Normalfall schnell trifft. Danach wird generisch gesucht.
const KNOWN_STATE_KEYS = ['__reactRouterContext', '__remixContext'];

async function findStateKey(page: Page, knownKeys: string[]): Promise<string | null> {
  // Callback ohne benannte Hilfsfunktionen und ohne Zugriff nach außen, siehe Kopfkommentar.
  return page.evaluate((keys: string[]) => {
    for (const k of keys) {
      const v = (window as any)[k];
      if (typeof v === 'object' && v !== null && v.state?.loaderData != null) return k;
    }
    for (const k of Object.keys(window)) {
      if (!k.startsWith('__')) continue;
      const v = (window as any)[k];
      if (typeof v === 'object' && v !== null && v.state?.loaderData != null) return k;
    }
    return null;
  }, knownKeys);
}

async function diagnose(page: Page): Promise<string> {
  try {
    const title = await page.title();
    const globals = await page.evaluate(() => Object.keys(window).filter((k) => k.startsWith('__')));
    return `title="${title}", __-Globals=${JSON.stringify(globals)}`;
  } catch (err) {
    return `Diagnose fehlgeschlagen: ${(err as Error).message}`;
  }
}

export async function waitForHydrationState(page: Page, timeoutMs = 45_000): Promise<unknown> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const key = await findStateKey(page, KNOWN_STATE_KEYS);
    if (key) return page.evaluate((k: string) => (window as any)[k], key); // muss JSON-serialisierbar sein
    await new Promise<void>((r) => setTimeout(r, 200));
  }
  throw new Error(`kein Global mit .state.loaderData gefunden (Timeout). ${await diagnose(page)}`);
}

// Reiner Parser über das herausgeholte Objekt: ohne Browser testbar.
export interface Listing { title: string; company: string; url: string }

export function parseListings(context: unknown, baseUrl: string): Listing[] {
  try {
    const items: unknown[] = (context as any)?.state?.loaderData?.['routes/jobs']?.jobs ?? [];
    return items.flatMap((item) => {
      const j = item as { title?: string; company?: { name?: string }; slug?: string };
      if (!j?.title || !j.company?.name || !j.slug) return []; // unvollständigen Eintrag überspringen
      return [{ title: j.title, company: j.company.name, url: `${baseUrl}/job/${j.slug}` }];
    });
  } catch {
    return [];
  }
}

// --- Demo -------------------------------------------------------------------------------------

// Weg A und B gegen Beispiel-HTML (im Projekt: gespeicherte Dateien unter test/fixtures/).
const vueFixture = `<html><body><div id="app"></div>
<script>window.VUE_INITIAL_STATE = {"search":{"items":[{"title":"Entwickler:in","id":17}]}};</script>
<script src="/app.js"></script></body></html>`;
const vueState = extractAssignedState(vueFixture, 'window.VUE_INITIAL_STATE') as { search: { items: { id: number }[] } };
assert.equal(vueState.search.items[0].id, 17);
assert.equal(extractAssignedState('<html></html>', 'window.VUE_INITIAL_STATE'), null);
assert.equal(extractAssignedState('<script>window.VUE_INITIAL_STATE = {kaputt;</script>', 'window.VUE_INITIAL_STATE'), null);

const ldFixture = `<head>
<script type="application/ld+json">{"@type":"BreadcrumbList","itemListElement":[]}</script>
<script type="application/ld+json">{ nicht einmal JSON </script>
<script type="application/ld+json">
  {"@context":"https://schema.org","@type":"JobPosting","title":"Support Engineer",
   "hiringOrganization":{"name":"Beispiel GmbH"},"datePosted":"2026-01-15"}
</script></head>`;
const posting = extractJsonLd(ldFixture, 'JobPosting');
assert.equal(posting?.title, 'Support Engineer');
assert.equal((posting?.hiringOrganization as { name: string }).name, 'Beispiel GmbH');
assert.equal(extractJsonLd(ldFixture, 'Product'), null);

assert.deepEqual(
  parseListings({ state: { loaderData: { 'routes/jobs': { jobs: [
    { title: 'Dev', company: { name: 'Acme' }, slug: 'dev-1' },
    { title: 'ohne Firma', slug: 'x' },
  ] } } } }, 'http://localhost'),
  [{ title: 'Dev', company: 'Acme', url: 'http://localhost/job/dev-1' }]);
assert.deepEqual(parseListings(null, 'http://localhost'), []);

// Weg C gegen drei lokale Seiten: bekannter Name (verzögert gesetzt), umbenannter Name, gar kein Zustand.
const state = JSON.stringify({ state: { loaderData: { 'routes/jobs': { jobs: [{ title: 'Dev', company: { name: 'Acme' }, slug: 'dev-1' }] } } } });
const pages: Record<string, string> = {
  '/known': `<title>Jobs</title><script>setTimeout(() => { window.__reactRouterContext = ${state}; }, 300);</script>`,
  '/renamed': `<title>Jobs</title><script>window.__somethingNew = ${state}; window.__other = { a: 1 };</script>`,
  '/empty': `<title>Wartungsseite</title><script>window.__other = { a: 1 };</script>`,
};
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>${pages[req.url ?? ''] ?? ''}`);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { chromium } = await import('playwright'); // erst hier: Weg A und B brauchen kein Playwright
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();

  await page.goto(`${base}/known`, { waitUntil: 'domcontentloaded' });
  assert.equal(parseListings(await waitForHydrationState(page, 5_000), base).length, 1, 'Poll wartet auf die Hydration');

  await page.goto(`${base}/renamed`, { waitUntil: 'domcontentloaded' });
  assert.equal(parseListings(await waitForHydrationState(page, 5_000), base).length, 1, 'generischer Scan findet den neuen Namen');

  await page.goto(`${base}/empty`, { waitUntil: 'domcontentloaded' });
  await assert.rejects(() => waitForHydrationState(page, 600),
    /Timeout.*title="Wartungsseite".*"__other"/, 'Fehlermeldung trägt die Diagnose');

  // Die __name-Falle nachgestellt: so sieht der Callback aus, nachdem esbuild/tsx ihn umgeschrieben hat.
  const asBundled = `(() => { const isState = __name((v) => v != null, "isState"); return isState(window.__other); })()`;
  await assert.rejects(() => page.evaluate(asBundled), /__name is not defined/);
} finally {
  await browser.close();
  server.close();
}

console.log('ok: Zustand aus HTML-Zuweisung, JSON-LD und window-Global gelesen; __name-Falle nachgestellt');

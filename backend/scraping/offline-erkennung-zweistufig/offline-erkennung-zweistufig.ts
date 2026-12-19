/*
 * Verschwundene Einträge erkennen: billige Kandidatenwahl, teure Bestätigung, dreiwertiges Urteil
 *
 * Wozu:      Ein Bestand aus gescrapten Einträgen soll aufgeräumt werden, wenn die Quelle einen Eintrag
 *            entfernt hat. "Im letzten Lauf nicht mehr gefunden" ist dafür ein zu schwaches Signal
 *            (Suchanfrage geändert, Eintrag auf Seite 5 gerutscht). Jeden Eintrag einzeln nachzuprüfen
 *            ist zu teuer und provoziert Sperren. Das Muster kombiniert beides.
 * Ablauf:    1. Stufe 1 (gratis): Kandidat ist, was im Lauf nicht gesehen wurde, noch archivierbar ist
 *               und aus einer Quelle stammt, die in diesem Lauf erfolgreich lief.
 *            2. Älteste zuerst, hart gedeckelt (z. B. 25 pro Lauf), Pause zwischen den Abrufen.
 *            3. Stufe 2 (ein Abruf je Kandidat): Urteil offline | online | unknown.
 *            4. Nur ein geprüftes "offline" archiviert. "unknown" lässt den Eintrag in Ruhe.
 *            5. Taucht ein archivierter Eintrag wieder auf, wird sein Vorzustand abgeleitet, nicht gespeichert.
 * Herkunft:  eigenes Projekt (privat): lib/offline-check.ts, lib/scrape-runner.ts (archiviereOffline), test/offline-check.test.ts
 * Braucht:   nichts
 * Starten:   node offline-erkennung-zweistufig.ts
 * Geprüft:   ja, am 2026-11-15 mit node offline-erkennung-zweistufig.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Die Fehlerkosten sind ungleich: ein fälschlich archivierter Eintrag verschwindet still und ist
 *   verpasst; ein zu spät archivierter steht nur einen Lauf länger da. Im Zweifel also "unknown".
 * - Nur 404 und 410 heißen überall "weg". 403 ist Bot-Schutz, 429 Drosselung, 5xx und Timeout sagen
 *   etwas über die Verbindung, nichts über den Eintrag. Ein als "offline" gelesenes 429 würde bei
 *   jedem Lauf reihenweise lebende Einträge archivieren.
 * - Quellenspezifische Marker nur dort eintragen, wo sie nachgemessen sind (hier: Quelle leitet tote
 *   Einträge mit 200 auf eine Suchseite um). Verglichen wird die ID aus der URL, nicht die ganze URL:
 *   eine angehängte Query macht einen lebenden Eintrag sonst "offline".
 * - Quellen, die im Lauf ausgefallen sind, dürfen nichts archivieren: von ihnen wurde ja nichts gesehen.
 * - "Älteste zuerst" hat einen Preis: ein alter, dauerhaft lebender Eintrag belegt seinen Platz im
 *   Deckel Lauf für Lauf.
 * - checkOnline drosselt nicht selbst. Deckel und Pause liegen an EINER Stelle, beim Aufrufer.
 */
import assert from 'node:assert/strict';

export type OnlineVerdict = 'offline' | 'online' | 'unknown';

export interface PageResult { ok: boolean; status: number; html: string; finalUrl: string }
export type PageFetcher = (url: string) => Promise<PageResult>; // injizierbar: Tests gehen nicht ins Netz

// --- Stufe 2: ein Abruf, ein Urteil -----------------------------------------------------------

const GONE = new Set([404, 410]);

function listingId(url: string): string | null {
  return /\/jobs\/(\d+)(?:[/?#]|$)/.exec(url)?.[1] ?? null;
}

// Marker je Quelle. Was hier fehlt, bekommt kein geratenes Muster, sondern "unknown".
const MARKERS: Record<string, (res: PageResult, url: string) => OnlineVerdict> = {
  'portal-a': (res, url) => {
    const id = listingId(url);
    if (id == null) return 'unknown';
    return listingId(res.finalUrl) === id ? 'online' : 'offline';
  },
};

export async function checkOnline(item: { source: string; url: string }, fetcher: PageFetcher): Promise<OnlineVerdict> {
  const res = await fetcher(item.url);
  if (GONE.has(res.status)) return 'offline';
  if (!res.ok) return 'unknown';
  return MARKERS[item.source]?.(res, item.url) ?? 'unknown';
}

// --- Stufe 1 und der Durchgang ----------------------------------------------------------------

type Status = 'new' | 'triaged' | 'applied' | 'offline';
export interface StoredItem {
  id: string; source: string; url: string; status: Status;
  scrapedAt: string;      // ISO-Zeit, zum Sortieren
  rating?: string | null; // wird beim Sichten gesetzt
}

// Nur diese Zustände werden archiviert. Später steckt eigene Arbeit im Eintrag; den räumt man nicht
// weg, nur weil die Quelle ihn entfernt hat.
const ARCHIVABLE = new Set<Status>(['new', 'triaged']);

// Rückweg aus dem Archiv ohne gespeicherten Vorzustand: archiviert werden nur 'new' und 'triaged',
// und die beiden unterscheidet genau das Feld, das beim Sichten gesetzt wird. Stimmt nur, solange
// ARCHIVABLE so bleibt.
export function restoredStatus(item: StoredItem): Status {
  return item.rating == null ? 'new' : 'triaged';
}

export interface OfflinePassOptions {
  known: StoredItem[];          // Bestand vor dem Lauf
  seenIds: Set<string>;         // in diesem Lauf wiedergefunden
  succeededSources: Set<string>;
  check: (item: StoredItem) => Promise<OnlineVerdict>;
  archive: (id: string) => Promise<void>;
  maxChecks?: number;
  pauseMs?: number;
}

export async function archiveOffline(opts: OfflinePassOptions): Promise<number> {
  const candidates = opts.known
    .filter((i) => ARCHIVABLE.has(i.status) && !opts.seenIds.has(i.id) && opts.succeededSources.has(i.source))
    .sort((a, b) => a.scrapedAt.localeCompare(b.scrapedAt))
    .slice(0, opts.maxChecks ?? 25);

  let archived = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (await opts.check(candidates[i]) === 'offline') {
      await opts.archive(candidates[i].id);
      archived++;
    }
    const pause = opts.pauseMs ?? 1000;
    if (i < candidates.length - 1 && pause > 0) await new Promise((r) => setTimeout(r, pause));
  }
  return archived;
}

// --- Demo -------------------------------------------------------------------------------------

const page = (status: number, finalUrl: string): PageResult => ({ ok: status >= 200 && status < 300, status, html: '', finalUrl });
const fake = (res: PageResult): PageFetcher => async () => res;
const a = { source: 'portal-a', url: 'http://localhost/jobs/1001' };
const b = { source: 'portal-b', url: 'http://localhost/b/77' };

// Urteile
assert.equal(await checkOnline(a, fake(page(404, a.url))), 'offline');
assert.equal(await checkOnline(b, fake(page(410, b.url))), 'offline');
for (const status of [403, 429, 500, 0]) {
  assert.equal(await checkOnline(a, fake(page(status, a.url))), 'unknown', `Status ${status} ist keine Aussage`);
}
assert.equal(await checkOnline(a, fake(page(200, 'http://localhost/jobs/search'))), 'offline', 'Marker: auf Suchseite umgeleitet');
assert.equal(await checkOnline(a, fake(page(200, a.url + '?ref=mail'))), 'online', 'Vergleich über die ID, nicht die ganze URL');
assert.equal(await checkOnline(b, fake(page(200, b.url))), 'unknown', 'Quelle ohne Marker: 200 beweist nichts');

// Durchgang
const item = (id: string, source: string, status: Status, day: number): StoredItem =>
  ({ id, source, status, url: `http://localhost/${id}`, scrapedAt: `2026-01-${String(day).padStart(2, '0')}` });
const known = [
  item('old-gone', 'portal-a', 'new', 1),
  item('old-alive', 'portal-a', 'triaged', 2),
  item('throttled', 'portal-a', 'new', 3),
  item('over-cap', 'portal-a', 'new', 9),       // jünger als der Deckel erlaubt
  item('seen', 'portal-a', 'new', 1),           // im Lauf wiedergefunden
  item('applied', 'portal-a', 'applied', 1),    // eigene Arbeit drin
  item('failed-src', 'portal-b', 'new', 1),     // Quelle lief nicht
];
const verdicts: Record<string, OnlineVerdict> = { 'old-gone': 'offline', 'old-alive': 'online', 'throttled': 'unknown', 'over-cap': 'offline' };
const checked: string[] = [];
const archivedIds: string[] = [];
const n = await archiveOffline({
  known,
  seenIds: new Set(['seen']),
  succeededSources: new Set(['portal-a']),
  check: async (i) => { checked.push(i.id); return verdicts[i.id]; },
  archive: async (id) => { archivedIds.push(id); },
  maxChecks: 3,
  pauseMs: 0,
});
assert.deepEqual(checked, ['old-gone', 'old-alive', 'throttled'], 'nur Kandidaten, älteste zuerst, gedeckelt');
assert.deepEqual(archivedIds, ['old-gone'], 'nur das geprüfte "offline" archiviert');
assert.equal(n, 1);

// Rückweg
assert.equal(restoredStatus({ ...known[0], status: 'offline' }), 'new');
assert.equal(restoredStatus({ ...known[1], status: 'offline', rating: 'good' }), 'triaged');

console.log('ok: Kandidaten billig gewählt, einzeln bestätigt, im Zweifel nichts archiviert');

/*
 * Detail-Abrufe in Serie: bei 429 sofort aufhören, Basisdaten behalten, in Blöcken melden
 *
 * Wozu:      Nach der Suche liegt pro Treffer nur ein Basis-Datensatz vor (Titel, Link). Die Details
 *            kommen von je einer weiteren Seite. Diese Schleife holt sie nacheinander und verliert dabei
 *            nie einen Treffer: ein kaputter Abruf kostet nur die Details dieses einen Eintrags, und
 *            sobald die Gegenseite drosselt (HTTP 429), wird für den Rest gar nicht mehr angefragt.
 * Ablauf:    1. Pro Kandidat: Fortschritt melden, fetchDetail aufrufen.
 *            2. Wirft fetchDetail einen normalen Fehler: Basis-Datensatz behalten, weitermachen.
 *            3. Wirft es RateLimitedError: Merker setzen, alle weiteren Details überspringen.
 *            4. Jedes Ergebnis (mit oder ohne Details) in einen Batcher geben, der feste Blöcke meldet.
 *            5. Am Ende flush(), damit der letzte, unvollständige Block nicht verloren geht.
 * Herkunft:  eigenes Projekt (privat): lib/scrape-detail.ts, lib/grid-batch.ts, test/scrape-detail.test.ts
 * Braucht:   nichts
 * Starten:   node detail-phase-mit-rate-limit-abbruch.ts
 * Geprüft:   ja, am 2026-11-15 mit node detail-phase-mit-rate-limit-abbruch.ts (Node 22.23) und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Eigene Error-Klasse als Signal, damit die Schleife "gedrosselt" von "diese eine Seite ist kaputt"
 *   unterscheiden kann. Im Projekt nachgemessen: nach dem ersten 429 kam auf jede weitere Seite
 *   ebenfalls 429. Weitermachen bringt nichts und verlängert nur die Sperre.
 * - Auch die übersprungenen Einträge laufen durch Fortschritt und Batcher. Sonst bleibt die
 *   Fortschrittsanzeige stehen und die Blöcke stimmen nicht mit der Trefferzahl überein.
 * - flush() am Ende nicht vergessen.
 * - Die Pause zwischen zwei Abrufen gehört in fetchDetail des jeweiligen Portals, nicht hierher:
 *   jedes Portal verträgt ein anderes Tempo.
 */
import assert from 'node:assert/strict';

export interface Item { url: string; title: string; description?: string }

// Wer fetchDetail schreibt, wirft diesen Fehler bei HTTP 429.
export class RateLimitedError extends Error {}

// Sammelt Einträge und meldet sie in Blöcken fester Größe.
export function createBatcher<T>(size: number, onBatch?: (items: T[]) => void) {
  let buffer: T[] = [];
  function flush(): void {
    if (buffer.length === 0) return;
    onBatch?.(buffer);
    buffer = [];
  }
  function push(item: T): void {
    buffer.push(item);
    if (buffer.length >= size) flush();
  }
  return { push, flush };
}

export interface DetailPhaseOptions {
  fetchDetail: (item: Item) => Promise<Item>;
  onProgress?: (current: number, total: number) => void;
  onBatch?: (items: Item[]) => void;
  batchSize?: number;
  log?: (message: string) => void;
}

export async function runDetailPhase(candidates: Item[], opts: DetailPhaseOptions): Promise<Item[]> {
  const total = candidates.length;
  const results: Item[] = [];
  const batcher = opts.batchSize ? createBatcher(opts.batchSize, opts.onBatch) : null;
  let throttled = false;

  for (let i = 0; i < total; i++) {
    const base = candidates[i];
    opts.onProgress?.(i + 1, total);
    let result = base; // Ausgangslage: ohne Details ist der Eintrag trotzdem brauchbar
    if (!throttled) {
      try {
        result = await opts.fetchDetail(base);
      } catch (err) {
        if (err instanceof RateLimitedError) {
          throttled = true;
          opts.log?.(`gedrosselt (${err.message}), restliche ${total - i} Details übersprungen`);
        } else {
          opts.log?.(`Detail fehlgeschlagen: ${base.url}`);
        }
      }
    }
    results.push(result);
    batcher?.push(result);
  }
  batcher?.flush();
  return results;
}

// --- Demo -------------------------------------------------------------------------------------

const candidates: Item[] = Array.from({ length: 7 }, (_, i) => ({ url: `http://localhost/item/${i + 1}`, title: `Eintrag ${i + 1}` }));
const requested: string[] = [];
const batches: number[] = [];
const progress: number[] = [];
const logs: string[] = [];

// Eintrag 2 ist kaputt, ab Eintrag 5 drosselt die Gegenseite.
const results = await runDetailPhase(candidates, {
  async fetchDetail(item) {
    requested.push(item.url);
    const n = Number(item.url.split('/').pop());
    if (n === 2) throw new Error('Parser: Feld fehlt');
    if (n >= 5) throw new RateLimitedError('HTTP 429');
    return { ...item, description: `Details zu ${item.title}` };
  },
  onProgress: (current) => progress.push(current),
  onBatch: (items) => batches.push(items.length),
  batchSize: 3,
  log: (m) => logs.push(m),
});

assert.equal(results.length, 7, 'kein Treffer geht verloren');
assert.deepEqual(results.map((r) => r.description !== undefined), [true, false, true, true, false, false, false]);
assert.equal(requested.length, 5, 'nach dem ersten 429 wird nicht weiter angefragt (Einträge 6 und 7 nie)');
assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7], 'Fortschritt läuft trotzdem bis zum Ende');
assert.deepEqual(batches, [3, 3, 1], 'der letzte, unvollständige Block kommt durch flush()');
assert.equal(logs.length, 2);
assert.match(logs[1], /restliche 3 Details übersprungen/);

console.log('ok: kaputte Seite kostet einen Eintrag die Details, 429 beendet alle weiteren Abrufe');

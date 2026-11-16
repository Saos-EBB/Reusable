/*
 * Live-Tests gegen echte APIs, automatisch übersprungen, wenn nicht erreichbar
 *
 * Wozu:      Ein Adapter für eine fremde API lässt sich nur gegen die echte API wirklich prüfen
 *            (stimmt die URL, die Feldnamen, das Datumsformat noch?). Solche Tests dürfen den
 *            normalen Testlauf aber nicht rot machen, wenn man offline ist oder die API gerade
 *            nicht läuft. Lösung: vor der Suite einmal anklopfen und sonst alles überspringen.
 * Ablauf:    1. Top-Level-`await`: eine billige Anfrage an die API, Ergebnis ist true/false.
 *            2. `describe.skipIf(!reachable)` meldet die Tests als übersprungen statt als Fehler.
 *            3. Die Tests prüfen Formen (Feld vorhanden, Link zeigt auf die richtige Domain),
 *               keine konkreten Inhalte, denn die ändern sich bei einer Live-Quelle ständig.
 * Herkunft:  ReleaseWatcher: src/sources/anilist.test.ts
 * Braucht:   Bun (geprüft mit 1.4.4). Als Ziel dient hier
 *            ein lokaler Server; die Adresse kommt aus LIVE_API_URL (Standard http://localhost:4010).
 * Starten:   bun test ./live-api-tests-ueberspringen.ts
 *            Mit Gegenstelle (zweites Terminal), die auf /search?q=… ein JSON-Array liefert, z. B.:
 *            bun -e 'Bun.serve({port:4010,fetch:()=>Response.json([{id:1,title:"Demo",url:"http://localhost:4010/item/1",airDate:"2026-01-01"}])})'
 * Geprüft:   ja, am 2026-11-16 mit bun test ./live-api-tests-ueberspringen.ts, einmal ohne Server
 *            (2 skip, 0 fail) und einmal mit dem lokalen Server oben (2 pass)
 */
import { describe, expect, test } from 'bun:test';

const BASE_URL = process.env.LIVE_API_URL ?? 'http://localhost:4010';

// ------------------------------------------------ Code unter Test (gekürzt)

type SearchHit = { id: number; title: string; url: string; airDate: string | null };

async function search(query: string): Promise<SearchHit[]> {
  const res = await fetch(`${BASE_URL}/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error(`search failed: ${res.status}`);
  return (await res.json()) as SearchHit[];
}

// ------------------------------------------------------- Erreichbarkeit prüfen

async function apiReachable(): Promise<boolean> {
  try {
    // Jede Antwort zählt als „erreichbar", auch 401 oder 500: dann SOLLEN die Tests laufen und
    // den Fehler zeigen. Nur „keine Verbindung" (fetch wirft) führt zum Überspringen.
    // Ohne Zeitlimit hängt der ganze Testlauf, wenn eine Firewall Pakete still verwirft.
    await fetch(BASE_URL, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

// Top-Level-await: muss vor `describe` fertig sein, weil describe die Tests sofort registriert.
// In einem `beforeAll` wäre es zu spät, dort lässt sich nicht mehr überspringen.
const reachable = await apiReachable();

// Braucht die API einen Schlüssel, gehört er in dieselbe Bedingung:
//   describe.skipIf(!reachable || !process.env.API_KEY)
// vitest kennt `describe.skipIf` ebenfalls; bei node:test: `describe(name, { skip: !reachable }, …)`.
// Fallstrick: übersprungen heißt nicht geprüft. In der CI sieht ein Lauf mit 0 ausgeführten
// Live-Tests grün aus; die Zahl der Skips im Auge behalten oder dort die Erreichbarkeit erzwingen.
describe.skipIf(!reachable)('search source (live)', () => {
  test('returns hits with a link to the source', async () => {
    const hits = await search('demo');
    expect(hits.length).toBeGreaterThan(0);
    // Form statt Inhalt: nicht `toBe('Demo')`, sondern „hat einen Titel, Link zeigt auf den Dienst".
    expect(hits[0]?.title).toBeTruthy();
    expect(hits[0]?.url).toContain(new URL(BASE_URL).host);
  });

  test('gives every hit a parseable date or null', async () => {
    for (const hit of await search('demo')) {
      if (hit.airDate !== null) expect(Number.isNaN(Date.parse(hit.airDate))).toBe(false);
    }
  });
});

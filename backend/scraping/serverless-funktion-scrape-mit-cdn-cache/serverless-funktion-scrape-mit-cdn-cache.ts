/*
 * Serverless-Funktion, die fremde Daten holt, parst und per CDN-Cache aktuell hält
 *
 * Wozu:      Die eigene Seite soll Daten einer fremden Seite zeigen (hier: ein Aktivitätskalender als
 *            HTML-Fragment), ohne dass der Browser des Besuchers je mit der fremden Domain spricht
 *            (Datenschutz, kein CORS, kein Token im Client). Das CDN vor der Funktion cached die Antwort,
 *            dadurch bleibt sie ohne Redeploy aktuell und die Quelle wird höchstens einmal pro Stunde gefragt.
 * Ablauf:    1. Route `GET /api/activity` (Web-Standard-Signatur: keine Argumente nötig, gibt `Response` zurück).
 *            2. Serverseitig das HTML der Quelle holen; bei HTTP-Fehler `null`.
 *            3. Per Regex Tageszellen (Datum, Stufe, id) und Tooltips (Zähler, per `for`-Attribut an die id
 *               gebunden) herauslesen. Findet der Parser keine Zelle (Markup geändert), gibt er `null` zurück.
 *            4. `null` oder Ausnahme -> 502 ohne Cache-Header; sonst JSON mit
 *               `cache-control: public, max-age=0, s-maxage=3600, stale-while-revalidate=86400`.
 *            5. Der Client holt `/api/activity` von der eigenen Domain und versteckt den Block, wenn es nicht klappt.
 * Herkunft:  eigenes Projekt (privat): api/contributions.ts, api/_contributions.ts, src/contact/github-graph.ts
 * Braucht:   nichts (Node >= 18 wegen globalem fetch/Response; geprüft mit Node 22). Im Betrieb: Vercel-Laufzeit.
 * Starten:   node serverless-funktion-scrape-mit-cdn-cache.ts
 * Geprüft:   ja, am 2026-11-15 mit node serverless-funktion-scrape-mit-cdn-cache.ts (Demo gegen lokalen Server)
 *            und tsc --noEmit --strict
 *
 * Aufteilung im echten Projekt (hier in einer Datei, weil das Nachschlagewerk eine Datei pro Sprache hat):
 *   api/activity.ts    -> nur `export async function GET()`; jede Datei in api/ wird zur Route.
 *   api/_activity.ts   -> fetchActivity + parseActivity. Der führende Unterstrich verhindert, dass Vercel die
 *                         Datei selbst zur Route macht. So kann auch der lokale Dev-Server sie importieren.
 *   Import in der Funktion mit `.js`-Endung (`from "./_activity.js"`), obwohl die Datei `.ts` heißt:
 *   Vercel übersetzt nach ESM, und Node löst ESM-Importe nur mit Endung auf.
 */

import { createServer } from "node:http";
import assert from "node:assert/strict";

export type ActivityDay = { date: string; level: number; count: number };
export type Activity = { total: number; days: ActivityDay[] };

// Quelle als Konstante bzw. Umgebungsvariable, nie aus der Anfrage des Besuchers: sonst wird die
// Funktion zum offenen Proxy (SSRF).
const SOURCE_URL = process.env.ACTIVITY_SOURCE_URL ?? "https://example.com/users/demo/activity";

export async function fetchActivity(url = SOURCE_URL): Promise<Activity | null> {
  const res = await fetch(url, {
    // Ehrlicher User-Agent: der Betreiber der Quelle soll sehen, wer fragt.
    headers: { "user-agent": "example.com activity graph", accept: "text/html" },
    // Ohne Zeitlimit hängt die Funktion bis zum Plattform-Timeout und kostet die ganze Zeit.
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  return parseActivity(await res.text());
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

// Regex statt HTML-Parser: das Fragment ist klein und maschinell erzeugt, und die Funktion bleibt ohne
// Abhängigkeit (schneller Kaltstart). Preis: bricht bei Markup-Änderung. Deshalb gibt es genau EIN
// Fehlersignal (`null`), das bis in die Oberfläche durchgereicht wird, statt halber Daten.
export function parseActivity(html: string): Activity | null {
  // Die Zähler stehen nicht an der Zelle, sondern im Tooltip-Text ("3 contributions on …",
  // "No contributions on …"); der Tooltip zeigt per for="<id>" auf seine Zelle.
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/<tool-tip\b([^>]*)>([^<]*)<\/tool-tip>/g)) {
    const id = attr(m[1], "for");
    const n = m[2].trim().match(/^([\d,.]+)\s+contribution/);
    // Tausendertrenner entfernen ("1,234"), sonst liest parseInt nur die 1.
    if (id) counts.set(id, n ? parseInt(n[1].replace(/[,.]/g, ""), 10) : 0);
  }

  const days: ActivityDay[] = [];
  for (const m of html.matchAll(/<td\b[^>]*\sdata-date="[^"]*"[^>]*>/g)) {
    const date = attr(m[0], "data-date");
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const level = Number(attr(m[0], "data-level") ?? 0);
    const id = attr(m[0], "id");
    days.push({
      date,
      // Fremde Werte klemmen: der Client benutzt die Stufe als CSS-Auswahl (data-l="0".."4").
      level: Number.isFinite(level) ? Math.min(4, Math.max(0, level)) : 0,
      count: (id && counts.get(id)) || 0,
    });
  }
  if (days.length === 0) return null;

  // Die Quelle liefert zeilenweise nach Wochentag, nicht chronologisch. ISO-Datum sortiert als Text richtig.
  days.sort((a, b) => a.date.localeCompare(b.date));
  return { total: days.reduce((sum, d) => sum + d.count, 0), days };
}

// Die Route. Vercel (und andere Plattformen mit Web-Standard-Handlern) rufen den Export mit dem Namen der
// HTTP-Methode auf; ein Request-Argument ist optional.
export async function GET(): Promise<Response> {
  const data = await fetchActivity().catch(() => null);
  // Fehler bewusst OHNE cache-control: sonst hält das CDN die Fehlerantwort eine Stunde fest.
  if (!data) return new Response("Activity unavailable", { status: 502 });
  return Response.json(data, {
    headers: {
      // max-age=0:                   der Browser fragt jedes Mal das CDN (kein alter Stand im Browser-Cache).
      // s-maxage=3600:               das CDN hält die Antwort eine Stunde für frisch, die Funktion läuft nicht.
      // stale-while-revalidate=86400: danach liefert das CDN noch einen Tag lang sofort die alte Kopie und
      //                              frischt im Hintergrund auf. Kein Besucher wartet auf die fremde Seite.
      "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}

/*
 * Client-Seite (Browser), sinngemäß:
 *   const res = await fetch("/api/activity").catch(() => null);
 *   const data = res?.ok ? await res.json().catch(() => null) : null;
 *   if (!data?.days.length) { block.hidden = true; return; }   // lieber nichts als ein leerer Rahmen
 *   // Raster wie im Original: Spalte = Woche, Zeile = Wochentag. Der erste Tag sitzt nicht in Zeile 0,
 *   // deshalb um seinen Wochentag versetzen (UTC, sonst verschiebt die Zeitzone des Besuchers das Raster):
 *   const offset = new Date(`${data.days[0].date}T00:00:00Z`).getUTCDay();
 *   // Tag i -> x = floor((i + offset) / 7), y = (i + offset) % 7
 */

// ---------------------------------------------------------------- Demo
async function demo(): Promise<void> {
  const fragment = `
    <table><tr>
      <td class="day" data-date="2026-01-02" id="d-2" data-level="9"></td>
      <td class="day" data-date="2026-01-01" id="d-1" data-level="2"></td>
      <td class="day" data-date="kaputt" id="d-x" data-level="1"></td>
    </tr></table>
    <tool-tip for="d-1" class="x">1,234 contributions on January 1st.</tool-tip>
    <tool-tip for="d-2">No contributions on January 2nd.</tool-tip>`;

  // Reiner Parser: sortiert, klemmt die Stufe, liest Tausender, verwirft das kaputte Datum.
  assert.deepEqual(parseActivity(fragment), {
    total: 1234,
    days: [
      { date: "2026-01-01", level: 2, count: 1234 },
      { date: "2026-01-02", level: 4, count: 0 },
    ],
  });
  assert.equal(parseActivity("<div>neues Markup ohne Zellen</div>"), null);

  // Ganze Route gegen eine lokale Attrappe der fremden Seite.
  let mode: "ok" | "changed" | "down" = "ok";
  const upstream = createServer((_req, res) => {
    if (mode === "down") { res.writeHead(500).end(); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(mode === "ok" ? fragment : "<p>redesign</p>");
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const addr = upstream.address();
  assert(addr && typeof addr === "object");
  const url = `http://127.0.0.1:${addr.port}/activity`;
  // GET() liest SOURCE_URL fest; für die Demo dieselbe Logik mit lokaler URL nachbauen.
  const route = async () => {
    const data = await fetchActivity(url).catch(() => null);
    if (!data) return new Response("Activity unavailable", { status: 502 });
    return Response.json(data, { headers: { "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400" } });
  };
  try {
    const ok = await route();
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control") ?? "", /s-maxage=3600, stale-while-revalidate=86400/);
    assert.equal(((await ok.json()) as Activity).total, 1234);

    for (mode of ["changed", "down"] as const) {
      const bad = await route();
      assert.equal(bad.status, 502);
      assert.equal(bad.headers.get("cache-control"), null, "Fehler dürfen nicht gecached werden");
    }
  } finally {
    upstream.close();
  }
  console.log("ok: Parser, 200 mit CDN-Cache-Header, 502 ohne Cache bei geändertem Markup und Ausfall");
}

// Nur beim direkten Start laufen lassen, nicht wenn die Plattform die Datei als Route lädt.
if (process.argv[1]?.endsWith("serverless-funktion-scrape-mit-cdn-cache.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

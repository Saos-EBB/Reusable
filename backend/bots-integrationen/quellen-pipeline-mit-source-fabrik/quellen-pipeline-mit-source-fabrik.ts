/*
 * Pipeline fetch → analyze → format → deliver mit Quellen aus einer Fabrikfunktion
 *
 * Wozu:      Ein Kommando holt Neuigkeiten aus verschiedenen Quellen, lässt sie teuer aufbereiten (z. B. von einem
 *            LLM) und liefert das Ergebnis aus. Quellen sollen austauschbar sein, und zehn Quellen gegen dieselbe
 *            API sollen nicht zehn Dateien brauchen.
 * Ablauf:    1. Alle Quellen erfüllen ein Interface (key, displayName, fetchLatest) und liefern Rohdaten.
 *            2. Eine Fabrikfunktion baut gleichartige Quellen aus (key, Name, ID); eine Map registriert alle.
 *            3. Das Kommando läuft die Stufen nacheinander: fetch → analyze → format → deliver.
 *            4. Jede Stufe hat ihre eigene Fehlerbehandlung: Quelle weg = Abbruch, ein Eintrag misslingt = weiter.
 *            5. Das teure Analyse-Ergebnis wird pro „quelle:url“ in einer Map gecacht.
 *            6. Hilfetext und Fehlermeldung leiten die Liste der Quellen aus der Map ab.
 * Herkunft:  eigenes Projekt (privat)/tools/discord-bot: src/commands/patchnotes/index.ts, registry.ts, types.ts, cache.ts,
 *            sources/steam.ts (Fabrik), sources/lol.ts, sources/wow.ts (einzeln geschriebene Quellen)
 * Braucht:   nichts außer Node 22 (fetch eingebaut). Im Original zusätzlich discord.js und cheerio.
 * Starten:   node quellen-pipeline-mit-source-fabrik.ts
 * Geprüft:   ja, am 2026-11-15 mit node quellen-pipeline-mit-source-fabrik.ts (lokaler Attrappen-Server statt News-API)
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";

// ---------- Vertrag zwischen den Stufen ----------

export interface RawItem {
  source: string;
  title: string;
  url: string;
  publishedAt: Date;
  rawText: string;
}

export interface NewsSource {
  key: string;          // was der Nutzer tippt
  displayName: string;  // was in Meldungen steht
  fetchLatest(count: number): Promise<RawItem[]>;
}

// ---------- Stufe 1: fetch (Fabrik) ----------

// Auszeichnung der API entfernen, bevor der Text weitergeht. Reihenfolge wichtig: erst die Tags mit
// Argument ([url=...]), dann die allgemeinen, sonst bleibt der Argumentteil stehen.
function stripMarkup(text: string): string {
  return text
    .replace(/\{IMAGE\}\S*/g, "")
    .replace(/\[url=[^\]]*\]/gi, "")
    .replace(/\[\/?[a-z*=0-9 ]+\]/gi, "")
    .trim();
}

interface ApiItem { title: string; url: string; contents: string; date: number; feed_type: number }

// Eine Funktion, viele Quellen: alles, was sich zwischen den Quellen unterscheidet, ist Parameter.
// Quellen mit ganz anderer Technik (HTML-Scraper) schreibt man von Hand; sie erfüllen nur dasselbe Interface.
export function makeFeedSource(apiBase: string, key: string, displayName: string, appId: number): NewsSource {
  return {
    key,
    displayName,
    async fetchLatest(count) {
      // Mehr holen als gewünscht: Die API kann nicht nach Art filtern, also wird danach gefiltert.
      // Ohne den Faktor blieben nach dem Filter oft zu wenige oder gar keine Einträge übrig.
      const res = await fetch(`${apiBase}?appid=${appId}&count=${count * 5}`);
      if (!res.ok) throw new Error(`feed HTTP ${res.status} for ${key}`);
      const data = (await res.json()) as { items: ApiItem[] };
      return data.items
        .filter((item) => item.feed_type === 1) // nur offizielle Meldungen
        .slice(0, count)
        .map((item) => ({
          source: key,
          title: item.title,
          url: item.url,
          publishedAt: new Date(item.date * 1000), // API liefert Unix-Sekunden, Date will Millisekunden
          rawText: stripMarkup(item.contents),
        }));
    },
  };
}

// Die Registry. Neue Quelle = eine Zeile hier; Kommando und Hilfe ändern sich nicht.
export function buildRegistry(apiBase: string): Map<string, NewsSource> {
  return new Map<string, NewsSource>(
    [
      makeFeedSource(apiBase, "alpha", "Alpha Game", 100),
      makeFeedSource(apiBase, "beta", "Beta Game", 200),
      makeFeedSource(apiBase, "down", "Offline Game", 503),
    ].map((s) => [s.key, s]),
  );
}

// ---------- Stufe 2: analyze (teuer) + Cache ----------

export interface Summary { headline: string; points: string[] }
export type Analyzer = (rawText: string) => Promise<Summary>;

// Bewusst nur eine Map ohne Ablauf: Ein veröffentlichter Beitrag ändert sich nicht, und ein Neustart
// leert den Cache. Schlüssel aus Quelle UND URL, falls zwei Quellen dieselbe URL liefern.
// Erst wenn die Analyse Geld kostet oder der Prozess lange lebt, lohnt TTL oder Speichern auf Platte.
const summaryCache = new Map<string, Summary>();

// ---------- Stufe 3: format ----------

export function format(item: RawItem, summary: Summary): string {
  const day = item.publishedAt.toISOString().slice(0, 10);
  return [`${summary.headline} (${day})`, ...summary.points.map((p) => `- ${p}`), item.url].join("\n");
}

// ---------- Kommando: die Stufen verketten ----------

export interface Channel { reply(text: string): Promise<void>; deliver(blocks: string[]): Promise<void> }

export function helpText(sources: Map<string, NewsSource>): string {
  return `news <quelle> [last|last3] — Quellen: ${[...sources.keys()].join(", ")}`;
}

export async function newsCommand(
  input: string,
  sources: Map<string, NewsSource>,
  analyze: Analyzer,
  channel: Channel,
): Promise<void> {
  const [, key, scope = "last"] = input.trim().toLowerCase().split(/\s+/);
  const source = key ? sources.get(key) : undefined;
  if (!source) return channel.reply(`Unbekannte Quelle. Verfügbar: ${[...sources.keys()].join(", ")}`);

  // Sofort antworten, bevor die langsamen Stufen laufen. Sonst sieht es aus, als reagiere der Bot nicht.
  await channel.reply(`Hole ${source.displayName} ...`);

  // Fehlerklasse 1: Quelle nicht erreichbar. Ohne Rohdaten gibt es nichts zu tun, also abbrechen.
  let items: RawItem[];
  try {
    items = await source.fetchLatest(scope === "last3" ? 3 : 1);
  } catch (err) {
    console.error(`[news] fetch failed for ${source.key}:`, (err as Error).message);
    return channel.reply(`Quelle ${source.displayName} gerade nicht erreichbar.`);
  }
  if (items.length === 0) return channel.reply(`Nichts gefunden für ${source.displayName}.`);

  const blocks: string[] = [];
  for (const item of items) {
    const cacheKey = `${item.source}:${item.url}`;
    let summary = summaryCache.get(cacheKey);
    if (!summary) {
      // Fehlerklasse 2: Analyse eines einzelnen Eintrags misslingt. Melden und mit dem nächsten weitermachen.
      // Fehlschläge werden nicht gecacht, der nächste Aufruf versucht es erneut.
      try {
        summary = await analyze(item.rawText);
        summaryCache.set(cacheKey, summary);
      } catch {
        await channel.reply(`Analyse für "${item.title}" fehlgeschlagen.`);
        continue;
      }
    }
    blocks.push(format(item, summary));
  }
  if (blocks.length > 0) await channel.deliver(blocks);
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  // Attrappe der News-API: liefert gemischt offizielle (feed_type 1) und fremde Meldungen.
  const server = createServer((req, res) => {
    const q = new URL(req.url!, "http://localhost").searchParams;
    if (q.get("appid") === "503") return void res.writeHead(503).end();
    const items: ApiItem[] = Array.from({ length: Number(q.get("count")) }, (_, i) => ({
      title: `Update ${i}`,
      url: `http://localhost/news/${q.get("appid")}/${i}`,
      contents: i === 2 ? "BROKEN" : `[b]Fix[/b] for [url=http://localhost/x]bug ${i}[/url] {IMAGE}/a.png`,
      date: 1_700_000_000 + i,
      feed_type: i % 2, // jede zweite ist offiziell
    }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ items }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sources = buildRegistry(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

  let analyzeCalls = 0;
  const analyze: Analyzer = async (text) => {
    analyzeCalls++;
    if (text === "BROKEN") throw new Error("model failed");
    return { headline: "Kurzfassung", points: [text] };
  };
  const replies: string[] = [];
  const delivered: string[][] = [];
  const channel: Channel = {
    reply: async (t) => void replies.push(t),
    deliver: async (b) => void delivered.push(b),
  };

  assert.match(helpText(sources), /alpha, beta, down/);

  await newsCommand("news alpha last3", sources, analyze, channel);
  assert.equal(delivered[0]!.length, 3);                      // drei offizielle trotz Filter (count * 5 geholt)
  assert.match(delivered[0]![0]!, /- Fix for bug 1\n/);        // Auszeichnung entfernt
  assert.match(delivered[0]![0]!, /\(2023-11-14\)/);           // Sekunden richtig umgerechnet
  assert.equal(analyzeCalls, 3);

  await newsCommand("news alpha last3", sources, analyze, channel);
  assert.equal(analyzeCalls, 3);                              // zweiter Lauf kommt aus dem Cache

  await newsCommand("news down", sources, analyze, channel);
  assert.equal(replies.at(-1), "Quelle Offline Game gerade nicht erreichbar.");

  await newsCommand("news gamma", sources, analyze, channel);
  assert.equal(replies.at(-1), "Unbekannte Quelle. Verfügbar: alpha, beta, down");

  server.close();
  console.log("ok");
}

demo();

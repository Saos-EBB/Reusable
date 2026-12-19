/*
 * Server-Sent Events ohne Library: Kanal mit Client-Set und broadcast
 *
 * Wozu:      Der Server will dem Browser laufend Fortschritt melden (lange Läufe, Dashboards). Für eine Richtung
 *            Server → Browser reicht SSE: eine normale HTTP-Antwort, die offen bleibt. Kein WebSocket, keine
 *            Library, und der Browser verbindet sich mit EventSource von selbst neu.
 * Ablauf:    1. attachSseClient: drei Header senden, die Response NICHT beenden, in ein Set eintragen,
 *               bei `close` des Requests wieder austragen.
 *            2. broadcast: `data: <json>\n\n` an jede Response im Set schreiben.
 *            3. Browser: new EventSource(url); onmessage parst JSON und hängt es an den State an.
 *            4. Aufräumen im Browser: es.close(), sonst verbindet er sich ewig neu.
 * Herkunft:  eigenes Projekt (privat): scripts/routes/sse-channel.ts, ui/components/grid.tsx (useGridStream, appendGridRow)
 *            Variante mit benannten Events: sse-kanal-im-node-http-server.js (aus eigenes Projekt (privat))
 * Braucht:   nichts außer Node 22 (node:http, fetch).
 * Starten:   node sse-kanal-im-node-http-server.ts
 * Geprüft:   ja, am 2026-11-15 mit node sse-kanal-im-node-http-server.ts (Server und lesender Client im selben
 *            Prozess; der React-Hook im Kommentar wurde nicht ausgeführt)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";

// ---------- Server ----------

export interface SseChannel<T> {
  clients: Set<ServerResponse>;
  broadcast(payload: T): void;
}

export function createSseChannel<T>(): SseChannel<T> {
  const clients = new Set<ServerResponse>();
  return {
    clients,
    broadcast(payload) {
      // Das Protokoll: Zeile "data: ...", dann eine LEERE Zeile als Ende des Events. Fehlt das zweite \n,
      // sammelt der Browser weiter und meldet nie etwas. JSON.stringify erzeugt keine Zeilenumbrüche,
      // deshalb genügt eine einzige data-Zeile.
      const frame = `data: ${JSON.stringify(payload)}\n\n`;
      for (const client of clients) client.write(frame);
    },
  };
}

export function attachSseClient(req: IncomingMessage, res: ServerResponse, channel: SseChannel<unknown>): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8", // daran erkennt EventSource den Stream
    "Cache-Control": "no-cache",                        // kein Proxy/Browser soll den Stream puffern
    Connection: "keep-alive",
  });
  // Header sofort senden. Ohne einen ersten Schreibvorgang hält Node sie zurück, und der Browser bleibt
  // bis zum ersten Event im Zustand "connecting". Eine Zeile, die mit ":" beginnt, ist ein Kommentar.
  res.write(":ok\n\n");
  channel.clients.add(res);
  // close feuert bei Tab zu, Netz weg und es.close(). Ohne das Austragen schreibt broadcast für immer
  // in tote Verbindungen und das Set wächst.
  req.on("close", () => channel.clients.delete(res));
}

// Bewusst NICHT enthalten: ein Snapshot beim (Wieder-)Verbinden. Wer mittendrin dazukommt, sieht nur
// Events ab diesem Moment. Für ein Einzelnutzer-Werkzeug reicht das; den Gesamtstand liefert daneben eine
// normale Status-Route. Für mehrere Nutzer: beim Anhängen zuerst den aktuellen Stand schreiben.

// ---------- Payload: „eine Einheit ist fertig“ statt Prozentzahlen ----------

export interface RowEvent {
  row: string;      // Schlüssel der Zeile
  items: string[];  // was in dieser Einheit fertig wurde
  live?: boolean;   // true: Die Zeile wächst noch; ein späteres Event mit gleicher `row` ersetzt sie
}

// Reiner Reducer für den Client-State. Gleiche Zeile nochmal = ersetzen, sonst anhängen.
export function appendRow(rows: RowEvent[], event: RowEvent): RowEvent[] {
  const index = rows.findIndex((r) => r.row === event.row);
  return index === -1 ? [...rows, event] : rows.map((r, i) => (i === index ? event : r));
}

/*
 * Browser-Seite als React-Hook (nicht Teil der Demo):
 *
 *   function useRowStream(url: string, setRows: React.Dispatch<React.SetStateAction<RowEvent[]>>): void {
 *     useEffect(() => {
 *       const es = new EventSource(url);
 *       // Funktionale Form von setState: Der Handler wird einmal angelegt und sähe sonst nur den
 *       // State vom Zeitpunkt des Mountens.
 *       es.onmessage = (e) => setRows((prev) => appendRow(prev, JSON.parse(e.data) as RowEvent));
 *       return () => es.close();   // ohne close verbindet sich EventSource nach dem Unmount weiter neu
 *     }, [url]);
 *   }
 *
 * Fallstrick: Über HTTP/1.1 erlaubt der Browser nur 6 Verbindungen pro Host. Jeder offene EventSource
 * belegt eine davon; mehrere Streams pro Seite also über einen Kanal bündeln.
 */

// ---------- Demo ----------

// Liest einen SSE-Stream mit fetch und liefert die data-Nutzlasten (Node hat kein EventSource ohne Flag).
async function* readSse(url: string, signal: AbortSignal): AsyncGenerator<string> {
  const response = await fetch(url, { signal });
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  let buffer = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (frame.startsWith("data: ")) yield frame.slice(6); // Kommentare (":ok") überspringen
    }
  }
}

async function demo(): Promise<void> {
  const channel = createSseChannel<RowEvent>();
  const server = createServer((req, res) => {
    if (req.url === "/events") return attachSseClient(req, res, channel);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;

  const abort = new AbortController();
  const stream = readSse(url, abort.signal);
  const first = stream.next();                       // startet die Verbindung
  while (channel.clients.size === 0) await new Promise((r) => setTimeout(r, 10));

  channel.broadcast({ row: "page-1", items: ["a"], live: true });
  channel.broadcast({ row: "page-1", items: ["a", "b"] });   // dieselbe Zeile, gewachsen
  channel.broadcast({ row: "page-2", items: ["c"] });

  let rows: RowEvent[] = [];
  rows = appendRow(rows, JSON.parse((await first).value as string));
  rows = appendRow(rows, JSON.parse((await stream.next()).value as string));
  rows = appendRow(rows, JSON.parse((await stream.next()).value as string));
  assert.deepEqual(rows, [{ row: "page-1", items: ["a", "b"] }, { row: "page-2", items: ["c"] }]);

  // Client geht: Der Server trägt ihn aus.
  abort.abort();
  await stream.next().catch(() => {});
  while (channel.clients.size > 0) await new Promise((r) => setTimeout(r, 10));

  server.close();
  console.log("ok");
}

demo();

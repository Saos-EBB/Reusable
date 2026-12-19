/*
 * HTTP/1.1-Antwort inkrementell erkennen: Content-Length, chunked, bis Verbindungsende
 *
 * Wozu:      Ein Client liest von einem Socket immer nur Stücke. Nach jedem Stück muss er wissen:
 *            Ist die Antwort schon vollständig, fehlt noch etwas, oder ist das kein HTTP?
 *            Dazu Statuscode und ob die Verbindung wiederverwendet werden darf (keep-alive).
 * Ablauf:    1. Header-Ende (Leerzeile) suchen; fehlt es, ist die Antwort unvollständig
 *               (oder kaputt, wenn der Puffer schon über dem Limit liegt).
 *            2. Statuszeile prüfen: "HTTP/x.y <dreistelliger Code>".
 *            3. Header zeilenweise lesen, Namen kleinschreiben, Content-Length,
 *               Transfer-Encoding und Connection merken.
 *            4. Body-Ende bestimmen: 1xx außer 101 sind Zwischenantworten (100 Continue) -> überspringen und
 *               die echte Antwort dahinter prüfen; 101/204/304 haben keinen Body -> fertig; chunked -> Chunks ablaufen;
 *               Content-Length -> Bytes zählen; sonst endet der Body erst mit dem Verbindungsende.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/worker.cpp (parse_response), dort C++
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node http-antwort-parser-inkrementell.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node http-antwort-parser-inkrementell.ts
 */

type ParseResult =
  | { state: "incomplete" | "broken" }
  | { state: "complete" | "incomplete"; status: number; keepAlive: boolean };

// Ohne Limit würde ein Server, der nie eine Leerzeile schickt, den Puffer endlos wachsen lassen.
const MAX_HEADER_BYTES = 16 * 1024;
// Auch der Body braucht eine Obergrenze: Content-Length und Chunk-Größen kommen vom Server. Ohne Limit bliebe ein
// Chunk "ffffffff" ewig "incomplete" und der Puffer wüchse, bis der Speicher voll ist.
const MAX_BODY_BYTES = 64 * 1024 * 1024;

/**
 * @param input alles bisher Gelesene als "latin1"-String (socket.setEncoding("latin1") oder
 *              buffer.toString("latin1")). Wichtig: Content-Length und Chunk-Größen zählen Bytes.
 *              Bei utf8 wäre ein Umlaut ein Zeichen, aber zwei Bytes, und die Rechnung ginge schief.
 * @param eof   der Server hat die Verbindung geschlossen
 */
function parseResponse(input: string, eof: boolean): ParseResult {
  const headEnd = input.indexOf("\r\n\r\n");
  if (headEnd === -1) return { state: input.length > MAX_HEADER_BYTES ? "broken" : "incomplete" };

  const [statusLine = "", ...headerLines] = input.slice(0, headEnd).split("\r\n");
  const match = /^HTTP\/(\d\.\d) (\d{3})( |$)/.exec(statusLine);
  if (!match) return { state: "broken" };
  const status = Number(match[2]);
  // HTTP/1.0 schließt standardmäßig nach jeder Antwort, HTTP/1.1 hält offen.
  let keepAlive = match[1] !== "1.0";

  let contentLength: number | undefined;
  let chunked = false;
  for (const line of headerLines) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    // Header-Namen sind unabhängig von Groß-/Kleinschreibung.
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim().toLowerCase();
    if (name === "content-length") {
      // Number("") wäre 0 und parseInt("5x") wäre 5, deshalb vorher das Muster prüfen (höchstens 15 Stellen).
      if (!/^\d{1,15}$/.test(value)) return { state: "broken" };
      const length = Number(value);
      // Zwei verschiedene Werte sind ein Angriff (Request/Response-Smuggling) oder ein Fehler: ablehnen.
      if (contentLength !== undefined && contentLength !== length) return { state: "broken" };
      if (length > MAX_BODY_BYTES) return { state: "broken" };
      contentLength = length;
    } else if (name === "transfer-encoding") {
      chunked = value.includes("chunked");
    } else if (name === "connection") {
      if (value.includes("close")) keepAlive = false;
      else if (value.includes("keep-alive")) keepAlive = true;
    }
  }

  const body = headEnd + 4;
  // Diese Statuscodes haben nie einen Body, egal was Content-Length behauptet.
  // (Gilt auch für Antworten auf HEAD; das weiß aber nur der Aufrufer.)
  if (status === 101 || status === 204 || status === 304) return { state: "complete", status, keepAlive };
  // Andere 1xx (100 Continue, 103 Early Hints) sind nur Zwischenantworten: die eigentliche Antwort folgt
  // dahinter. Als "complete" gemeldet, würde der Aufrufer sie bei keep-alive als neue Antwort lesen.
  if (status < 200) return parseResponse(input.slice(body), eof);

  if (chunked) {
    // hat Vorrang vor Content-Length
    // <Größe hex>[;Erweiterung]\r\n<Daten>\r\n ... 0\r\n[Trailer-Zeilen]\r\n
    let pos = body;
    let total = 0;
    for (;;) {
      const eol = input.indexOf("\r\n", pos);
      if (eol === -1) return { state: "incomplete", status, keepAlive };
      const sizeText = input.slice(pos, eol).split(";")[0]!.trim();
      if (!/^[0-9a-f]{1,8}$/i.test(sizeText)) return { state: "broken" };
      const size = parseInt(sizeText, 16);
      total += size;
      if (size > MAX_BODY_BYTES || total > MAX_BODY_BYTES) return { state: "broken" };
      if (size === 0) {
        // Ab dem \r\n der 0-Zeile suchen, damit "0\r\n\r\n" (ohne Trailer) ebenfalls passt.
        const done = input.indexOf("\r\n\r\n", eol) !== -1;
        return { state: done ? "complete" : "incomplete", status, keepAlive };
      }
      pos = eol + 2 + size + 2; // Daten + abschließendes \r\n
      if (input.length < pos) return { state: "incomplete", status, keepAlive };
    }
  }

  if (contentLength !== undefined) {
    return { state: input.length - body >= contentLength ? "complete" : "incomplete", status, keepAlive };
  }

  // Weder Länge noch chunked: der Body reicht bis zum Verbindungsende. Die Verbindung ist danach
  // zwangsläufig zu, also nie keep-alive, auch wenn der Header etwas anderes sagt.
  return { state: eof ? "complete" : "incomplete", status, keepAlive: false };
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
const state = (input: string, eof = false) => parseResponse(input, eof).state;

const ok = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello";

// So wird es benutzt: nach jedem gelesenen Stück erneut den ganzen Puffer prüfen.
let buffer = "";
let calls = 0;
for (const piece of ok.match(/.{1,7}/gs)!) {
  buffer += piece;
  calls++;
  if (state(buffer) === "complete") break;
}
check(calls === Math.ceil(ok.length / 7), "erst mit dem letzten Stück fertig");

const first = parseResponse(ok, false);
check(first.state === "complete" && "status" in first && first.status === 200 && first.keepAlive, "200 keep-alive");
check(state("HTTP/1.1 200 OK\r\nContent-Le") === "incomplete", "Header noch offen");

const chunkedResponse =
  "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nA;x=1\r\n0123456789\r\n0\r\n\r\n";
check(state(chunkedResponse) === "complete", "chunked fertig");
check(state(chunkedResponse.slice(0, -2)) === "incomplete", "chunked ohne Schluss-Leerzeile");
check(state("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n") === "broken", "Chunk-Größe kein Hex");

check(state("HTTP/1.1 204 No Content\r\n\r\n") === "complete", "204 ohne Body");
check(state("HTTP/1.1 304 Not Modified\r\nContent-Length: 99\r\n\r\n") === "complete", "304 ohne Body");

// Ohne Längenangabe entscheidet erst das Verbindungsende.
const untilEof = "HTTP/1.0 200 OK\r\n\r\nabc";
check(state(untilEof) === "incomplete", "wartet auf EOF");
const atEof = parseResponse(untilEof, true);
check(atEof.state === "complete" && "keepAlive" in atEof && !atEof.keepAlive, "EOF beendet, kein keep-alive");

const closing = parseResponse("HTTP/1.1 200 OK\r\nCONNECTION:  Close \r\nContent-Length: 0\r\n\r\n", false);
check("keepAlive" in closing && !closing.keepAlive, "Connection: close");
const kept = parseResponse("HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n", false);
check("keepAlive" in kept && kept.keepAlive, "1.0 mit keep-alive");

// 1xx ist nur eine Zwischenantwort: erst die Antwort dahinter entscheidet.
check(state("HTTP/1.1 100 Continue\r\n\r\n") === "incomplete", "100 allein ist nicht fertig");
const afterContinue = parseResponse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi", false);
check(afterContinue.state === "complete" && "status" in afterContinue && afterContinue.status === 200, "100, dann 200");
check(state("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh") === "incomplete", "100, dann 200 unvollständig");
check(state("HTTP/1.1 101 Switching Protocols\r\n\r\n") === "complete", "101 endet HTTP");
// Body-Grenzen und widersprüchliche Content-Length.
check(state("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffff\r\n") === "broken", "Chunk über dem Limit");
check(state("HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n") === "broken", "Content-Length über dem Limit");
check(state("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 50\r\n\r\n") === "broken", "widersprüchliche Content-Length");
check(state("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi") === "complete", "gleiche Content-Length doppelt");

check(state("SMTP ready\r\n\r\n") === "broken", "kein HTTP");
check(state("HTTP/1.1 200 OK\r\nContent-Length: 5x\r\n\r\n") === "broken", "Länge keine Zahl");
check(state("HTTP/1.1 200 OK\r\n" + "x".repeat(MAX_HEADER_BYTES)) === "broken", "Header zu groß");

console.log("ok");

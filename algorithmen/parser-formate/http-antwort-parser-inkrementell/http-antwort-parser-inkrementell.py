"""
HTTP/1.1-Antwort inkrementell erkennen: Content-Length, chunked, bis Verbindungsende

Wozu:      Ein Client liest von einem Socket immer nur Stücke. Nach jedem Stück muss er wissen:
           Ist die Antwort schon vollständig, fehlt noch etwas, oder ist das kein HTTP?
           Dazu Statuscode und ob die Verbindung wiederverwendet werden darf (keep-alive).
Ablauf:    1. Header-Ende (Leerzeile) suchen; fehlt es, ist die Antwort unvollständig
              (oder kaputt, wenn der Puffer schon über dem Limit liegt).
           2. Statuszeile prüfen: "HTTP/x.y <dreistelliger Code>".
           3. Header zeilenweise lesen, Namen kleinschreiben, Content-Length,
              Transfer-Encoding und Connection merken.
           4. Body-Ende bestimmen: 1xx außer 101 sind Zwischenantworten (100 Continue) -> überspringen und
              die echte Antwort dahinter prüfen; 101/204/304 haben keinen Body -> fertig; chunked -> Chunks ablaufen;
              Content-Length -> Bytes zählen; sonst endet der Body erst mit dem Verbindungsende.
Herkunft:  eigenes Projekt (privat): engine/cpp/src/worker.cpp (parse_response), dort C++
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 http-antwort-parser-inkrementell.py
Geprüft:   ja, am 2026-11-15 mit python3 http-antwort-parser-inkrementell.py
"""
import re
from dataclasses import dataclass
from typing import Literal

# Ohne Limit würde ein Server, der nie eine Leerzeile schickt, den Puffer endlos wachsen lassen.
MAX_HEADER_BYTES = 16 * 1024
# Auch der Body braucht eine Obergrenze: Content-Length und Chunk-Größen kommen vom Server.
MAX_BODY_BYTES = 64 * 1024 * 1024

STATUS_LINE = re.compile(rb"HTTP/(\d\.\d) (\d{3})( |$)")


@dataclass
class ParseResult:
    state: Literal["complete", "incomplete", "broken"]
    status: int = 0           # nur gültig, sobald der Header vollständig ist
    keep_alive: bool = False  # ebenso


def parse_response(data: bytes, eof: bool) -> ParseResult:
    """data: alles bisher Gelesene als bytes (nicht str: Längen im Protokoll zählen Bytes).
    eof: der Server hat die Verbindung geschlossen."""
    head_end = data.find(b"\r\n\r\n")
    if head_end == -1:
        return ParseResult("broken" if len(data) > MAX_HEADER_BYTES else "incomplete")

    status_line, *header_lines = data[:head_end].split(b"\r\n")
    match = STATUS_LINE.match(status_line)
    if not match:
        return ParseResult("broken")
    status = int(match[2])
    # HTTP/1.0 schließt standardmäßig nach jeder Antwort, HTTP/1.1 hält offen.
    keep_alive = match[1] != b"1.0"

    content_length: int | None = None
    chunked = False
    for line in header_lines:
        name, colon, value = line.partition(b":")
        if not colon:
            continue
        # Header-Namen sind unabhängig von Groß-/Kleinschreibung.
        name, value = name.strip().lower(), value.strip().lower()
        if name == b"content-length":
            if not value.isdigit() or len(value) > 15:  # int() würde auch "+5" oder " 5 " annehmen
                return ParseResult("broken")
            length = int(value)
            # Zwei verschiedene Werte sind ein Angriff (Smuggling) oder ein Fehler: ablehnen.
            if (content_length is not None and content_length != length) or length > MAX_BODY_BYTES:
                return ParseResult("broken")
            content_length = length
        elif name == b"transfer-encoding":
            chunked = b"chunked" in value
        elif name == b"connection":
            if b"close" in value:
                keep_alive = False
            elif b"keep-alive" in value:
                keep_alive = True

    body = head_end + 4
    # Diese Statuscodes haben nie einen Body, egal was Content-Length behauptet.
    # (Gilt auch für Antworten auf HEAD; das weiß aber nur der Aufrufer.)
    if status in (101, 204, 304):
        return ParseResult("complete", status, keep_alive)
    # Andere 1xx (100 Continue, 103 Early Hints) sind nur Zwischenantworten: die echte Antwort folgt dahinter.
    if status < 200:
        return parse_response(data[body:], eof)

    if chunked:  # hat Vorrang vor Content-Length
        # <Größe hex>[;Erweiterung]\r\n<Daten>\r\n ... 0\r\n[Trailer-Zeilen]\r\n
        pos = body
        total = 0
        while True:
            eol = data.find(b"\r\n", pos)
            if eol == -1:
                return ParseResult("incomplete", status, keep_alive)
            size_text = data[pos:eol].split(b";")[0].strip()
            if not re.fullmatch(rb"[0-9a-fA-F]{1,8}", size_text):
                return ParseResult("broken")
            size = int(size_text, 16)
            total += size
            if size > MAX_BODY_BYTES or total > MAX_BODY_BYTES:
                return ParseResult("broken")
            if size == 0:
                # Ab dem \r\n der 0-Zeile suchen, damit "0\r\n\r\n" (ohne Trailer) ebenfalls passt.
                done = data.find(b"\r\n\r\n", eol) != -1
                return ParseResult("complete" if done else "incomplete", status, keep_alive)
            pos = eol + 2 + size + 2  # Daten + abschließendes \r\n
            if len(data) < pos:
                return ParseResult("incomplete", status, keep_alive)

    if content_length is not None:
        done = len(data) - body >= content_length
        return ParseResult("complete" if done else "incomplete", status, keep_alive)

    # Weder Länge noch chunked: der Body reicht bis zum Verbindungsende. Die Verbindung ist danach
    # zwangsläufig zu, also nie keep-alive, auch wenn der Header etwas anderes sagt.
    return ParseResult("complete" if eof else "incomplete", status, False)


if __name__ == "__main__":
    ok = b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello"

    # So wird es benutzt: nach jedem gelesenen Stück erneut den ganzen Puffer prüfen.
    buffer = b""
    calls = 0
    for start in range(0, len(ok), 7):
        buffer += ok[start:start + 7]
        calls += 1
        if parse_response(buffer, False).state == "complete":
            break
    assert buffer == ok and calls == 7

    assert parse_response(ok, False) == ParseResult("complete", 200, True)
    assert parse_response(b"HTTP/1.1 200 OK\r\nContent-Le", False).state == "incomplete"

    chunked_response = (b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
                        b"5\r\nhello\r\nA;x=1\r\n0123456789\r\n0\r\n\r\n")
    assert parse_response(chunked_response, False).state == "complete"
    assert parse_response(chunked_response[:-2], False).state == "incomplete"
    assert parse_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n", False).state == "broken"

    assert parse_response(b"HTTP/1.1 204 No Content\r\n\r\n", False).state == "complete"
    assert parse_response(b"HTTP/1.1 304 Not Modified\r\nContent-Length: 99\r\n\r\n", False).state == "complete"

    # Ohne Längenangabe entscheidet erst das Verbindungsende.
    until_eof = b"HTTP/1.0 200 OK\r\n\r\nabc"
    assert parse_response(until_eof, False).state == "incomplete"
    assert parse_response(until_eof, True) == ParseResult("complete", 200, False)

    assert not parse_response(b"HTTP/1.1 200 OK\r\nCONNECTION:  Close \r\nContent-Length: 0\r\n\r\n", False).keep_alive
    assert parse_response(b"HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n", False).keep_alive

    # 1xx ist nur eine Zwischenantwort: erst die Antwort dahinter entscheidet.
    assert parse_response(b"HTTP/1.1 100 Continue\r\n\r\n", False).state == "incomplete"
    after = parse_response(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi", False)
    assert after == ParseResult("complete", 200, True)
    assert parse_response(b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh", False).state == "incomplete"
    assert parse_response(b"HTTP/1.1 101 Switching Protocols\r\n\r\n", False).state == "complete"
    # Body-Grenzen und widersprüchliche Content-Length.
    assert parse_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffff\r\n", False).state == "broken"
    assert parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n", False).state == "broken"
    assert parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 50\r\n\r\n", False).state == "broken"
    assert parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi", False).state == "complete"

    assert parse_response(b"SMTP ready\r\n\r\n", False).state == "broken"
    assert parse_response(b"HTTP/1.1 200 OK\r\nContent-Length: 5x\r\n\r\n", False).state == "broken"
    assert parse_response(b"HTTP/1.1 200 OK\r\n" + b"x" * MAX_HEADER_BYTES, False).state == "broken"

    print("ok")

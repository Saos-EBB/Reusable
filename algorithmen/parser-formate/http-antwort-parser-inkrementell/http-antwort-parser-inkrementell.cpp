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
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/worker.cpp (parse_response, lower_trim)
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o parser http-antwort-parser-inkrementell.cpp && ./parser
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <cassert>
#include <cctype>
#include <charconv>
#include <cstdio>
#include <string>
#include <string_view>

enum class ParseState { Complete, Incomplete, Broken };

struct ParseResult {
    ParseState state = ParseState::Incomplete;
    int status = 0;          // nur gültig, sobald der Header vollständig ist
    bool keep_alive = false; // ebenso
};

// Ohne Limit würde ein Server, der nie eine Leerzeile schickt, den Puffer endlos wachsen lassen.
constexpr size_t kMaxHeaderBytes = 16 * 1024;
// Auch der Body braucht eine Obergrenze: Content-Length und Chunk-Größen kommen vom Server. Ohne sie
// läuft size + 2 bei riesigen Chunk-Größen über (size_t) und die Prüfung "Daten schon da?" liest daneben.
constexpr size_t kMaxBodyBytes = 64u * 1024 * 1024;

static std::string lower_trim(std::string_view s) {
    size_t b = s.find_first_not_of(" \t");
    if (b == std::string_view::npos) return "";
    size_t e = s.find_last_not_of(" \t");
    std::string out(s.substr(b, e - b + 1));
    // unsigned char: tolower mit negativem char ist undefiniertes Verhalten.
    for (char& ch : out) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    return out;
}

// Ganze Zahl ohne Vorzeichen; der gesamte Text muss Ziffern der Basis sein.
// (strtol/atoi würden "12abc" stillschweigend als 12 lesen.)
static bool parse_number(std::string_view s, int base, size_t& out) {
    auto [end, ec] = std::from_chars(s.data(), s.data() + s.size(), out, base);
    return ec == std::errc() && end == s.data() + s.size() && !s.empty();
}

// in:  alles, was bisher von der Verbindung gelesen wurde (ab Beginn der Antwort).
// eof: der Server hat die Verbindung geschlossen.
ParseResult parse_response(std::string_view in, bool eof) {
    ParseResult r;
    size_t head_end = in.find("\r\n\r\n");
    if (head_end == std::string_view::npos) {
        r.state = in.size() > kMaxHeaderBytes ? ParseState::Broken : ParseState::Incomplete;
        return r;
    }
    r.state = ParseState::Broken; // ab hier: alles, was nicht ausdrücklich passt, ist kaputt

    // Statuszeile: "HTTP/1.1 200 OK"
    size_t line_end = in.find("\r\n");
    std::string_view line = in.substr(0, line_end);
    size_t sp = line.find(' ');
    if (line.substr(0, 5) != "HTTP/" || sp == std::string_view::npos || line.size() < sp + 4) return r;
    size_t code = 0;
    if (!parse_number(line.substr(sp + 1, 3), 10, code) || code < 100) return r;
    r.status = static_cast<int>(code);
    // HTTP/1.0 schließt standardmäßig nach jeder Antwort, HTTP/1.1 hält offen.
    r.keep_alive = line.substr(0, 8) != "HTTP/1.0";

    bool has_length = false, chunked = false;
    size_t content_length = 0;
    for (size_t pos = line_end + 2; pos < head_end + 2;) {
        size_t eol = in.find("\r\n", pos);
        std::string_view header = in.substr(pos, eol - pos);
        pos = eol + 2;
        size_t colon = header.find(':');
        if (colon == std::string_view::npos) continue;
        // Header-Namen sind unabhängig von Groß-/Kleinschreibung, die Werte hier ebenfalls.
        std::string name = lower_trim(header.substr(0, colon));
        std::string value = lower_trim(header.substr(colon + 1));
        if (name == "content-length") {
            size_t length = 0;
            if (!parse_number(value, 10, length) || length > kMaxBodyBytes) return r;
            // Zwei verschiedene Werte sind ein Angriff (Smuggling) oder ein Fehler: ablehnen.
            if (has_length && length != content_length) return r;
            content_length = length;
            has_length = true;
        } else if (name == "transfer-encoding") {
            chunked = value.find("chunked") != std::string::npos;
        } else if (name == "connection") {
            if (value.find("close") != std::string::npos) r.keep_alive = false;
            else if (value.find("keep-alive") != std::string::npos) r.keep_alive = true;
        }
    }

    size_t body = head_end + 4;
    // Diese Statuscodes haben nie einen Body, egal was Content-Length behauptet.
    // (Gilt auch für Antworten auf HEAD; das weiß aber nur der Aufrufer.)
    if (r.status == 101 || r.status == 204 || r.status == 304) {
        r.state = ParseState::Complete;
        return r;
    }
    // Andere 1xx (100 Continue, 103 Early Hints) sind nur Zwischenantworten: die echte Antwort folgt dahinter.
    if (r.status < 200) return parse_response(in.substr(body), eof);

    if (chunked) { // hat Vorrang vor Content-Length
        // <Größe hex>[;Erweiterung]\r\n<Daten>\r\n ... 0\r\n[Trailer-Zeilen]\r\n
        size_t p = body;
        size_t total = 0;
        for (;;) {
            size_t eol = in.find("\r\n", p);
            if (eol == std::string_view::npos) { r.state = ParseState::Incomplete; return r; }
            std::string_view size_text = in.substr(p, eol - p);
            size_text = size_text.substr(0, size_text.find(';'));
            size_t size = 0;
            if (!parse_number(lower_trim(size_text), 16, size)) return r;
            if (size > kMaxBodyBytes || (total += size) > kMaxBodyBytes) return r;  // r.state ist hier noch Broken
            if (size == 0) {
                // Nach dem 0-Chunk folgen optionale Trailer und eine Leerzeile. Ab dem \r\n der
                // 0-Zeile suchen, damit "0\r\n\r\n" (ohne Trailer) ebenfalls gefunden wird.
                bool done = in.find("\r\n\r\n", eol) != std::string_view::npos;
                r.state = done ? ParseState::Complete : ParseState::Incomplete;
                return r;
            }
            p = eol + 2;
            if (in.size() - p < size + 2) { r.state = ParseState::Incomplete; return r; } // Daten + \r\n
            p += size + 2;
        }
    }

    if (has_length) {
        r.state = in.size() - body >= content_length ? ParseState::Complete : ParseState::Incomplete;
        return r;
    }

    // Weder Länge noch chunked: der Body reicht bis zum Verbindungsende. Die Verbindung ist danach
    // zwangsläufig zu, also nie keep-alive, auch wenn der Header etwas anderes sagt.
    r.keep_alive = false;
    r.state = eof ? ParseState::Complete : ParseState::Incomplete;
    return r;
}

int main() {
    using S = ParseState;
    const std::string ok = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello";

    // So wird es benutzt: nach jedem gelesenen Stück erneut den ganzen Puffer prüfen.
    std::string buffer;
    int calls_until_done = 0;
    for (char ch : ok) {
        buffer += ch;
        ++calls_until_done;
        if (parse_response(buffer, false).state == S::Complete) break;
    }
    assert(calls_until_done == static_cast<int>(ok.size()));

    ParseResult r = parse_response(ok, false);
    assert(r.state == S::Complete && r.status == 200 && r.keep_alive);
    assert(parse_response("HTTP/1.1 200 OK\r\nContent-Le", false).state == S::Incomplete);

    const std::string chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nA;x=1\r\n0123456789\r\n0\r\n\r\n";
    assert(parse_response(chunked, false).state == S::Complete);
    assert(parse_response(chunked.substr(0, chunked.size() - 2), false).state == S::Incomplete);
    assert(parse_response("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n", false).state == S::Broken);

    assert(parse_response("HTTP/1.1 204 No Content\r\n\r\n", false).state == S::Complete);
    assert(parse_response("HTTP/1.1 304 Not Modified\r\nContent-Length: 99\r\n\r\n", false).state == S::Complete);

    // Ohne Längenangabe entscheidet erst das Verbindungsende.
    const std::string until_eof = "HTTP/1.0 200 OK\r\n\r\nabc";
    assert(parse_response(until_eof, false).state == S::Incomplete);
    r = parse_response(until_eof, true);
    assert(r.state == S::Complete && !r.keep_alive);

    assert(!parse_response("HTTP/1.1 200 OK\r\nCONNECTION:  Close \r\nContent-Length: 0\r\n\r\n", false).keep_alive);
    assert(parse_response("HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n", false).keep_alive);

    // 1xx ist nur eine Zwischenantwort: erst die Antwort dahinter entscheidet.
    assert(parse_response("HTTP/1.1 100 Continue\r\n\r\n", false).state == S::Incomplete);
    ParseResult after = parse_response("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi", false);
    assert(after.state == S::Complete && after.status == 200 && after.keep_alive);
    assert(parse_response("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh", false).state == S::Incomplete);
    assert(parse_response("HTTP/1.1 101 Switching Protocols\r\n\r\n", false).state == S::Complete);
    // Body-Grenzen und widersprüchliche Content-Length.
    assert(parse_response("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffffffffffff\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4000001\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 50\r\n\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi", false).state == S::Complete);

    assert(parse_response("SMTP ready\r\n\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\nContent-Length: 5x\r\n\r\n", false).state == S::Broken);
    assert(parse_response("HTTP/1.1 200 OK\r\n" + std::string(kMaxHeaderBytes, 'x'), false).state == S::Broken);

    std::puts("ok");
}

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
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java HttpResponseParser.java
 * Geprüft:   ja, am 2026-11-15 mit java HttpResponseParser.java
 */
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class HttpResponseParser {

    enum State { COMPLETE, INCOMPLETE, BROKEN }

    /** status und keepAlive sind nur gültig, sobald der Header vollständig ist. */
    record Result(State state, int status, boolean keepAlive) {
        static Result of(State state) { return new Result(state, 0, false); }
    }

    // Ohne Limit würde ein Server, der nie eine Leerzeile schickt, den Puffer endlos wachsen lassen.
    static final int MAX_HEADER_BYTES = 16 * 1024;
    // Auch der Body braucht eine Obergrenze: Content-Length und Chunk-Größen kommen vom Server.
    static final long MAX_BODY_BYTES = 64L * 1024 * 1024;

    private static final Pattern STATUS_LINE = Pattern.compile("^HTTP/(\\d\\.\\d) (\\d{3})( |$)");

    /**
     * @param data alles, was bisher von der Verbindung gelesen wurde
     * @param eof  der Server hat die Verbindung geschlossen
     */
    static Result parse(byte[] data, boolean eof) {
        // ISO-8859-1 bildet jedes Byte auf genau ein Zeichen ab. So stimmen String-Positionen mit
        // Byte-Positionen überein; bei UTF-8 wären Content-Length und Chunk-Größen falsch gezählt.
        String in = new String(data, StandardCharsets.ISO_8859_1);

        int headEnd = in.indexOf("\r\n\r\n");
        if (headEnd == -1) return Result.of(in.length() > MAX_HEADER_BYTES ? State.BROKEN : State.INCOMPLETE);

        String[] lines = in.substring(0, headEnd).split("\r\n");
        Matcher m = STATUS_LINE.matcher(lines[0]);
        if (!m.find()) return Result.of(State.BROKEN);
        int status = Integer.parseInt(m.group(2));
        // HTTP/1.0 schließt standardmäßig nach jeder Antwort, HTTP/1.1 hält offen.
        boolean keepAlive = !m.group(1).equals("1.0");

        long contentLength = -1;
        boolean chunked = false;
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon == -1) continue;
            // Header-Namen sind unabhängig von Groß-/Kleinschreibung. Locale.ROOT, weil toLowerCase()
            // sonst von der Systemsprache abhängt (türkisch: "I" wird zu "ı").
            String name = lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String value = lines[i].substring(colon + 1).trim().toLowerCase(Locale.ROOT);
            switch (name) {
                case "content-length" -> {
                    if (!value.matches("\\d{1,18}")) return Result.of(State.BROKEN);
                    long length = Long.parseLong(value);
                    // Zwei verschiedene Werte sind ein Angriff (Smuggling) oder ein Fehler: ablehnen.
                    if ((contentLength >= 0 && contentLength != length) || length > MAX_BODY_BYTES) return Result.of(State.BROKEN);
                    contentLength = length;
                }
                case "transfer-encoding" -> chunked = value.contains("chunked");
                case "connection" -> {
                    if (value.contains("close")) keepAlive = false;
                    else if (value.contains("keep-alive")) keepAlive = true;
                }
                default -> { }
            }
        }

        int body = headEnd + 4;
        // Diese Statuscodes haben nie einen Body, egal was Content-Length behauptet.
        // (Gilt auch für Antworten auf HEAD; das weiß aber nur der Aufrufer.)
        if (status == 101 || status == 204 || status == 304) return new Result(State.COMPLETE, status, keepAlive);
        // Andere 1xx (100 Continue, 103 Early Hints) sind nur Zwischenantworten: die echte Antwort folgt dahinter.
        if (status < 200) return parse(java.util.Arrays.copyOfRange(data, body, data.length), eof);

        if (chunked) { // hat Vorrang vor Content-Length
            // <Größe hex>[;Erweiterung]\r\n<Daten>\r\n ... 0\r\n[Trailer-Zeilen]\r\n
            long pos = body;
            long total = 0;
            while (true) {
                int eol = in.indexOf("\r\n", (int) pos);
                if (eol == -1) return new Result(State.INCOMPLETE, status, keepAlive);
                String sizeText = in.substring((int) pos, eol).split(";")[0].trim();
                if (!sizeText.matches("[0-9a-fA-F]{1,7}")) return Result.of(State.BROKEN);
                int size = Integer.parseInt(sizeText, 16);
                total += size;
                if (size > MAX_BODY_BYTES || total > MAX_BODY_BYTES) return Result.of(State.BROKEN);
                if (size == 0) {
                    // Ab dem \r\n der 0-Zeile suchen, damit "0\r\n\r\n" (ohne Trailer) ebenfalls passt.
                    boolean done = in.indexOf("\r\n\r\n", eol) != -1;
                    return new Result(done ? State.COMPLETE : State.INCOMPLETE, status, keepAlive);
                }
                pos = eol + 2L + size + 2; // Daten + abschließendes \r\n
                if (in.length() < pos) return new Result(State.INCOMPLETE, status, keepAlive);
            }
        }

        if (contentLength >= 0) {
            boolean done = in.length() - body >= contentLength;
            return new Result(done ? State.COMPLETE : State.INCOMPLETE, status, keepAlive);
        }

        // Weder Länge noch chunked: der Body reicht bis zum Verbindungsende. Die Verbindung ist
        // danach zwangsläufig zu, also nie keep-alive, auch wenn der Header etwas anderes sagt.
        return new Result(eof ? State.COMPLETE : State.INCOMPLETE, status, false);
    }

    // ---- Demo ----
    static Result parse(String text, boolean eof) {
        return parse(text.getBytes(StandardCharsets.ISO_8859_1), eof);
    }

    // Eigene Prüf-Funktion statt "assert": das Schlüsselwort ist ohne "java -ea" wirkungslos.
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        String ok = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello";

        // So wird es benutzt: nach jedem gelesenen Stück erneut den ganzen Puffer prüfen.
        int calls = 0;
        for (int end = 7; ; end += 7) {
            calls++;
            if (parse(ok.substring(0, Math.min(end, ok.length())), false).state() == State.COMPLETE) break;
        }
        check(calls == 7, "erst mit dem letzten Stück fertig");

        check(parse(ok, false).equals(new Result(State.COMPLETE, 200, true)), "200 keep-alive");
        check(parse("HTTP/1.1 200 OK\r\nContent-Le", false).state() == State.INCOMPLETE, "Header noch offen");

        String chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nA;x=1\r\n0123456789\r\n0\r\n\r\n";
        check(parse(chunked, false).state() == State.COMPLETE, "chunked fertig");
        check(parse(chunked.substring(0, chunked.length() - 2), false).state() == State.INCOMPLETE, "chunked ohne Schluss");
        check(parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n", false).state() == State.BROKEN, "kein Hex");

        check(parse("HTTP/1.1 204 No Content\r\n\r\n", false).state() == State.COMPLETE, "204 ohne Body");
        check(parse("HTTP/1.1 304 Not Modified\r\nContent-Length: 99\r\n\r\n", false).state() == State.COMPLETE, "304 ohne Body");

        // Ohne Längenangabe entscheidet erst das Verbindungsende.
        String untilEof = "HTTP/1.0 200 OK\r\n\r\nabc";
        check(parse(untilEof, false).state() == State.INCOMPLETE, "wartet auf EOF");
        check(parse(untilEof, true).equals(new Result(State.COMPLETE, 200, false)), "EOF beendet, kein keep-alive");

        check(!parse("HTTP/1.1 200 OK\r\nCONNECTION:  Close \r\nContent-Length: 0\r\n\r\n", false).keepAlive(), "close");
        check(parse("HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n", false).keepAlive(), "1.0 keep-alive");

        // 1xx ist nur eine Zwischenantwort: erst die Antwort dahinter entscheidet.
        check(parse("HTTP/1.1 100 Continue\r\n\r\n", false).state() == State.INCOMPLETE, "100 allein ist nicht fertig");
        check(parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi", false)
                .equals(new Result(State.COMPLETE, 200, true)), "100, dann 200");
        check(parse("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nh", false).state() == State.INCOMPLETE, "100, dann 200 unvollständig");
        check(parse("HTTP/1.1 101 Switching Protocols\r\n\r\n", false).state() == State.COMPLETE, "101 endet HTTP");
        // Body-Grenzen und widersprüchliche Content-Length.
        check(parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffff\r\n", false).state() == State.BROKEN, "Chunk über dem Limit");
        check(parse("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4000001\r\n", false).state() == State.BROKEN, "Chunk über 64 MiB");
        check(parse("HTTP/1.1 200 OK\r\nContent-Length: 99999999999\r\n\r\n", false).state() == State.BROKEN, "Content-Length über dem Limit");
        check(parse("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 50\r\n\r\n", false).state() == State.BROKEN, "widersprüchliche Content-Length");
        check(parse("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 2\r\n\r\nhi", false).state() == State.COMPLETE, "gleiche Content-Length doppelt");

        check(parse("SMTP ready\r\n\r\n", false).state() == State.BROKEN, "kein HTTP");
        check(parse("HTTP/1.1 200 OK\r\nContent-Length: 5x\r\n\r\n", false).state() == State.BROKEN, "Länge keine Zahl");
        check(parse("HTTP/1.1 200 OK\r\n" + "x".repeat(MAX_HEADER_BYTES), false).state() == State.BROKEN, "Header zu groß");

        System.out.println("ok");
    }
}

/*
 * HTTP-Range-Anfragen (RFC 9110): ein Bereich, 206/416, Rest ignorieren, mit Mini-Server aus dem JDK
 * Wozu:      Audio und Video im Browser springen per "Range: bytes=…". Ohne 206 lässt sich nicht spulen
 *            (Safari spielt dann oft gar nicht). Der Parser soll Unsinn nicht mit 500 beantworten.
 * Ablauf:    1. parseRange(header, total) ist eine reine Funktion. Ergebnis: NO_RANGE (ganzer Inhalt, 200),
 *               UNSATISFIABLE (416, Content-Range nennt nur die Größe: bytes, Stern, /N) oder {von, bis}, beide einschließlich.
 *            2. Genau ein Bereich: "a-b", "a-" (bis zum Ende), "-n" (die letzten n Bytes). Ein Ende hinter der
 *               Datei wird auf total-1 gekappt. Ein Anfang hinter der Datei ist 416.
 *            3. Andere Einheit, mehrere Bereiche, b < a, kaputte Syntax: ignorieren, also 200 mit allem. Das
 *               erlaubt RFC 9110 ausdrücklich und erspart multipart/byteranges.
 *            4. Zu große Zahlen werfen keine NumberFormatException, sie zählen als "hinter dem Ende".
 *            5. Der Server prüft die ID kanonisch, öffnet erst den Stream und setzt danach die Header.
 *               Fehlt die Datei, ist noch eine saubere 404 möglich statt halb gesendeter 200-Header.
 * Grenzen:   UUID.fromString akzeptiert auch "1-1-1-1-1" (füllt mit Nullen auf). Deshalb der Vergleich mit
 *            toString(), sonst gibt es mehrere URLs für dieselbe Datei. If-Range/ETag fehlen hier: Ändert sich
 *            eine Datei unter derselben ID, kann ein Client Stücke zweier Fassungen zusammensetzen. Gut für
 *            unveränderliche Dateien (Upload = neue ID).
 * Herkunft:  YourBrand.Java: mod-media/src/main/java/yb/mod/media/MediaServing.java (serve, parseId, parseRange),
 *            Tests mod-media/.../MediaSpecTest.java und MagicBytesTest.java. Dort Javalin, Postgres und
 *            Rechteprüfung, hier com.sun.net.httpserver mit Dateien im Speicher.
 * Braucht:   nichts (JDK: com.sun.net.httpserver, java.net.http), geprüft mit JDK 25
 * Starten:   java -ea RangeRequests.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea RangeRequests.java
 */
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

public class RangeRequests {

    static final long[] NO_RANGE = null;
    static final long[] UNSATISFIABLE = new long[0];

    static long[] parseRange(String header, long total) {
        if (header == null) return NO_RANGE;
        int eq = header.indexOf('=');
        if (eq < 0 || !"bytes".equalsIgnoreCase(header.substring(0, eq).strip())) return NO_RANGE;
        String spec = header.substring(eq + 1).strip();
        if (spec.contains(",")) return NO_RANGE; // mehrere Bereiche: ganz liefern statt multipart
        int dash = spec.indexOf('-');
        if (dash < 0) return NO_RANGE;
        String first = spec.substring(0, dash), last = spec.substring(dash + 1);
        if ((first.isEmpty() && last.isEmpty()) || !digits(first) || !digits(last)) return NO_RANGE;
        long a = first.isEmpty() ? -1 : number(first);
        long b = last.isEmpty() ? -1 : number(last);
        if (a < 0) { // Suffix: die letzten b Bytes
            if (b == 0 || total == 0) return UNSATISFIABLE;
            return new long[]{total - Math.min(b, total), total - 1};
        }
        if (a >= total) return UNSATISFIABLE;
        if (b >= 0 && b < a) return NO_RANGE;
        return new long[]{a, b < 0 ? total - 1 : Math.min(b, total - 1)};
    }

    static boolean digits(String s) {
        for (int i = 0; i < s.length(); i++) if (s.charAt(i) < '0' || s.charAt(i) > '9') return false;
        return true; // auch kein "+" oder "-", die Long.parseLong annehmen würde
    }

    static long number(String s) {
        try { return Long.parseLong(s); } catch (NumberFormatException e) { return Long.MAX_VALUE; }
    }

    /** Nur die kanonische Schreibweise, sonst null (→ 404). */
    static UUID parseId(String raw) {
        try {
            UUID id = UUID.fromString(raw);
            return id.toString().equals(raw.toLowerCase(Locale.ROOT)) ? id : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Stellvertreter für Datei-Storage: Größe aus der "DB", Inhalt eventuell verschwunden. */
    record Stored(long bytes, byte[] content) {
        InputStream open() throws IOException {
            if (content == null) throw new FileNotFoundException();
            return new ByteArrayInputStream(content);
        }
    }

    static void serve(HttpExchange ex, Map<UUID, Stored> files) throws IOException {
        try (ex) {
            UUID id = parseId(ex.getRequestURI().getPath().substring("/media/".length()));
            Stored f = id == null ? null : files.get(id);
            if (f == null) { ex.sendResponseHeaders(404, -1); return; }
            long total = f.bytes();
            long[] range = parseRange(ex.getRequestHeaders().getFirst("Range"), total);
            if (range == UNSATISFIABLE) {
                ex.getResponseHeaders().set("Content-Range", "bytes */" + total);
                ex.sendResponseHeaders(416, -1);
                return;
            }
            InputStream in;
            try { in = f.open(); } catch (FileNotFoundException e) { ex.sendResponseHeaders(404, -1); return; }
            // Erst jetzt Header: vorher wäre bei fehlender Datei schon "200 + Content-Type" unterwegs.
            try (in) {
                var h = ex.getResponseHeaders();
                h.set("Content-Type", "audio/ogg");
                h.set("Accept-Ranges", "bytes");
                h.set("X-Content-Type-Options", "nosniff");
                OutputStream out = ex.getResponseBody();
                if (range == NO_RANGE) {
                    ex.sendResponseHeaders(200, total); // setzt Content-Length
                    in.transferTo(out);
                } else {
                    long len = range[1] - range[0] + 1;
                    h.set("Content-Range", "bytes " + range[0] + "-" + range[1] + "/" + total);
                    ex.sendResponseHeaders(206, len);
                    in.skipNBytes(range[0]);
                    byte[] buf = new byte[8192];
                    for (long left = len; left > 0; ) {
                        int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                        if (n < 0) break;
                        out.write(buf, 0, n);
                        left -= n;
                    }
                }
            }
        }
    }

    static String join(long[] r) { return r == null ? "none" : r.length == 0 ? "416" : r[0] + "-" + r[1]; }

    public static void main(String[] args) throws Exception {
        // Reine Funktion
        assert join(parseRange(null, 100)).equals("none");
        assert join(parseRange("items=0-1", 100)).equals("none");
        assert join(parseRange("bytes=0-1,5-6", 100)).equals("none");
        assert join(parseRange("bytes=5-2", 100)).equals("none");
        assert join(parseRange("bytes=abc", 100)).equals("none");
        assert join(parseRange("bytes=-", 100)).equals("none");
        assert join(parseRange("bytes=+1-2", 100)).equals("none");
        assert join(parseRange("bytes=10-19", 100)).equals("10-19");
        assert join(parseRange("Bytes = 10-", 100)).equals("10-99");
        assert join(parseRange("bytes=-10", 100)).equals("90-99");
        assert join(parseRange("bytes=-500", 100)).equals("0-99");
        assert join(parseRange("bytes=90-5000", 100)).equals("90-99");
        assert join(parseRange("bytes=0-99999999999999999999999", 100)).equals("0-99");
        assert join(parseRange("bytes=99999999999999999999999-", 100)).equals("416");
        assert join(parseRange("bytes=100-", 100)).equals("416");
        assert join(parseRange("bytes=-0", 100)).equals("416");
        assert join(parseRange("bytes=0-", 0)).equals("416");
        // Kanonische UUID
        assert parseId("1-1-1-1-1") == null && UUID.fromString("1-1-1-1-1") != null;
        UUID id = UUID.randomUUID();
        assert parseId(id.toString().toUpperCase(Locale.ROOT)).equals(id);

        // Mini-Server auf Port 0
        byte[] body = new byte[1000];
        for (int i = 0; i < body.length; i++) body[i] = (byte) i;
        UUID gone = UUID.randomUUID();
        Map<UUID, Stored> files = Map.of(id, new Stored(1000, body), gone, new Stored(10, null));
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/media/", ex -> serve(ex, files));
        server.start();
        try (HttpClient client = HttpClient.newHttpClient()) {
            String base = "http://127.0.0.1:" + server.getAddress().getPort() + "/media/";
            record Res(int status, String contentRange, byte[] body) {}
            java.util.function.BiFunction<String, String, Res> get = (path, range) -> {
                var b = HttpRequest.newBuilder(URI.create(base + path));
                if (range != null) b.header("Range", range);
                try {
                    var r = client.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
                    return new Res(r.statusCode(), r.headers().firstValue("Content-Range").orElse(null), r.body());
                } catch (Exception e) { throw new RuntimeException(e); }
            };
            Res full = get.apply(id.toString(), null);
            assert full.status() == 200 && Arrays.equals(full.body(), body);
            Res part = get.apply(id.toString(), "bytes=100-199");
            assert part.status() == 206 && part.contentRange().equals("bytes 100-199/1000");
            assert Arrays.equals(part.body(), Arrays.copyOfRange(body, 100, 200));
            Res tail = get.apply(id.toString(), "bytes=990-");
            assert tail.status() == 206 && tail.contentRange().equals("bytes 990-999/1000") && tail.body().length == 10;
            Res suffix = get.apply(id.toString(), "bytes=-5");
            assert suffix.status() == 206 && Arrays.equals(suffix.body(), Arrays.copyOfRange(body, 995, 1000));
            Res bad = get.apply(id.toString(), "bytes=1000-");
            assert bad.status() == 416 && bad.contentRange().equals("bytes */1000") && bad.body().length == 0;
            Res multi = get.apply(id.toString(), "bytes=0-1,5-6");
            assert multi.status() == 200 && multi.body().length == 1000;
            assert get.apply("1-1-1-1-1", null).status() == 404;
            assert get.apply(gone.toString(), "bytes=0-1").status() == 404; // Datei weg: saubere 404
        } finally {
            server.stop(0);
        }
        System.out.println("ok");
    }
}

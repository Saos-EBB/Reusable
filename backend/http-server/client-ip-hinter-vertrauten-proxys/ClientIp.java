/*
 * Client-IP hinter vertrauten Proxys: X-Forwarded-For von rechts lesen, IP-Literale ohne DNS parsen
 * Wozu:      Hinter einem Reverse-Proxy ist die direkte Gegenstelle der Proxy. X-Forwarded-For kann aber jeder
 *            Client selbst setzen. Wer den linken Eintrag nimmt, lässt Angreifer Rate-Limits und Audit-Logs
 *            mit erfundenen Adressen aushebeln.
 * Ablauf:    1. Die Gegenstelle (remoteAddr) parsen, eine Zone wie %eth0 abschneiden. Kein Literal: Text unverändert.
 *            2. Steht die Gegenstelle NICHT in der Proxy-Liste, gilt sie selbst. Der Header wird ignoriert.
 *            3. Sonst alle XFF-Header-Zeilen an Kommas zerlegen und von rechts nach links laufen. Die rechten
 *               Einträge haben unsere Proxys angehängt, die linken der Client. Der erste nicht vertraute gewinnt.
 *            4. Sind alle vertraut, gilt der linkeste. Ein kaputter Eintrag (leer, Hostname, mit Port) beendet den
 *               Lauf: Es gilt der letzte vertraute Hop rechts davon, nie etwas links davon.
 *            5. Proxy-Liste aus IPs und CIDRs. /0, Präfix zu lang und IPv4-mapped mit Präfix sind Fehler beim Laden.
 * Grenzen:   InetAddress.getByName wird bewusst nicht benutzt: Es würde Hostnamen per DNS auflösen, also ein
 *            DNS-Aufruf pro Request mit Angreifer-Eingabe. Deshalb ein eigener strenger Parser (keine führenden
 *            Nullen in IPv4, keine Klammern, keine Zone). IPv4-mapped IPv6 (::ffff:1.2.3.4) zählt als IPv4.
 *            Der Standard-Header "Forwarded" (RFC 7239) wird nicht gelesen. Die Proxy-Liste muss vollständig sein:
 *            Fehlt ein eigener Proxy, gilt dessen Adresse als Client.
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/http/TrustedProxies.java, kernel/.../http/Http.java (clientIp),
 *            docs/decisions.md (2026-12-05, Client-IP hinter dem Proxy), Tests ClientIpUpload*Test.java.
 *            Dort an Javalin/Servlet gebunden, hier ohne Framework: clientIp(remoteAddr, xffHeaders, proxies).
 * Braucht:   nichts (JDK), geprüft mit JDK 25
 * Starten:   java -ea ClientIp.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ClientIp.java
 */
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

public class ClientIp {

    static final Pattern V4 = Pattern.compile("^(0|[1-9][0-9]{0,2})(\\.(0|[1-9][0-9]{0,2})){3}$");
    static final Pattern HEX = Pattern.compile("^[0-9A-Fa-f]{1,4}$");
    static final Pattern PREFIX = Pattern.compile("^(0|[1-9][0-9]{0,2})$");

    record Net(byte[] addr, int prefix) {}

    /** Vertraute Proxys (IPs und CIDRs). parse() wirft bei ungültigen Einträgen, schon beim Start. */
    record TrustedProxies(List<Net> nets) {
        static TrustedProxies parse(List<String> entries) {
            List<Net> nets = new ArrayList<>();
            for (int i = 0; i < entries.size(); i++) {
                Net n = parseNet(entries.get(i));
                // Index statt Inhalt in der Meldung: Config-Werte landen sonst im Log.
                if (n == null) throw new IllegalArgumentException("Eintrag " + i + " ist keine IP-Adresse oder CIDR");
                nets.add(n);
            }
            return new TrustedProxies(List.copyOf(nets));
        }

        boolean contains(InetAddress a) {
            byte[] x = a.getAddress();
            for (Net n : nets) {
                if (n.addr().length == x.length && matches(n.addr(), x, n.prefix())) return true;
            }
            return false;
        }
    }

    static Net parseNet(String s) {
        if (s == null) return null;
        int slash = s.indexOf('/');
        String ipPart = slash < 0 ? s : s.substring(0, slash);
        InetAddress a = parseIp(ipPart);
        if (a == null) return null;
        byte[] b = a.getAddress();
        int prefix = b.length * 8;
        if (slash >= 0) {
            if (b.length == 4 && ipPart.indexOf(':') >= 0) return null; // ::ffff:a.b.c.d/n: 96+n oder n? mehrdeutig
            String p = s.substring(slash + 1);
            if (!PREFIX.matcher(p).matches()) return null;
            prefix = Integer.parseInt(p);
            if (prefix == 0 || prefix > b.length * 8) return null; // /0 hieße: jedem Peer vertrauen
        }
        return new Net(b, prefix);
    }

    static boolean matches(byte[] net, byte[] x, int prefix) {
        int full = prefix / 8;
        for (int i = 0; i < full; i++) if (net[i] != x[i]) return false;
        int rest = prefix % 8;
        if (rest == 0) return true;
        int mask = (0xFF << (8 - rest)) & 0xFF;
        return (net[full] & mask) == (x[full] & mask);
    }

    /** Strenger Literal-Parser, nie DNS. null bei allem anderen (Hostname, Zone, Klammern, Port). */
    static InetAddress parseIp(String s) {
        if (s == null) return null;
        byte[] b = V4.matcher(s).matches() ? v4(s) : s.indexOf(':') >= 0 ? v6(s) : null;
        if (b == null) return null;
        try {
            // getByAddress mit Bytes fragt kein DNS. 16 Bytes ::ffff:x.x.x.x liefert Inet4Address.
            return InetAddress.getByAddress(b);
        } catch (UnknownHostException e) {
            return null; // nur bei falscher Länge
        }
    }

    static byte[] v4(String s) {
        byte[] b = new byte[4];
        String[] parts = s.split("\\.");
        for (int i = 0; i < 4; i++) {
            int v = Integer.parseInt(parts[i]); // Regex lässt höchstens 3 Ziffern zu, kein Überlauf
            if (v > 255) return null;
            b[i] = (byte) v;
        }
        return b;
    }

    static byte[] v6(String s) {
        int dbl = s.indexOf("::");
        if (dbl >= 0 && s.indexOf("::", dbl + 1) >= 0) return null;
        List<Integer> head = new ArrayList<>(), tail = new ArrayList<>();
        String h = dbl < 0 ? s : s.substring(0, dbl);
        String t = dbl < 0 ? "" : s.substring(dbl + 2);
        // Ein IPv4-Ende ist nur in der letzten Gruppe erlaubt: ohne "::" im Kopf, mit "::" im Schwanz.
        if (!groups(h, head, dbl < 0) || (dbl >= 0 && !groups(t, tail, true))) return null;
        int total = head.size() + tail.size();
        if (dbl < 0 ? total != 8 : total > 7) return null;
        byte[] b = new byte[16];
        int pos = 0;
        for (int g : head) { b[pos++] = (byte) (g >> 8); b[pos++] = (byte) g; }
        pos = 16 - tail.size() * 2;
        for (int g : tail) { b[pos++] = (byte) (g >> 8); b[pos++] = (byte) g; }
        return b;
    }

    static boolean groups(String s, List<Integer> out, boolean lastMayBeV4) {
        if (s.isEmpty()) return true;
        String[] parts = s.split(":", -1);
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i];
            if (i == parts.length - 1 && p.indexOf('.') >= 0) {
                byte[] b = lastMayBeV4 && V4.matcher(p).matches() ? v4(p) : null;
                if (b == null) return false;
                out.add(((b[0] & 0xFF) << 8) | (b[1] & 0xFF));
                out.add(((b[2] & 0xFF) << 8) | (b[3] & 0xFF));
            } else if (HEX.matcher(p).matches()) {
                out.add(Integer.parseInt(p, 16));
            } else {
                return false;
            }
        }
        return true;
    }

    /**
     * Client-IP als Text: IPv4 dotted, IPv6 in Javas Langform (2001:db8:0:0:0:0:0:1), IPv4-mapped als IPv4.
     * xffHeaders: alle X-Forwarded-For-Zeilen in Empfangsreihenfolge (mehrere Header zählen wie einer).
     */
    static String clientIp(String remoteAddr, List<String> xffHeaders, TrustedProxies proxies) {
        int zone = remoteAddr.indexOf('%');
        InetAddress peer = parseIp(zone < 0 ? remoteAddr : remoteAddr.substring(0, zone));
        if (peer == null) return remoteAddr;
        InetAddress result = peer;
        if (proxies.contains(peer)) {
            List<String> parts = new ArrayList<>();
            for (String h : xffHeaders) parts.addAll(List.of(h.split(",", -1))); // -1: leere Einträge zählen
            for (int i = parts.size() - 1; i >= 0; i--) {
                InetAddress a = parseIp(parts.get(i).strip());
                if (a == null) break;           // kaputt: beim letzten vertrauten Hop bleiben
                result = a;
                if (!proxies.contains(a)) break; // erster nicht vertrauter von rechts
            }
        }
        return result.getHostAddress();
    }

    public static void main(String[] args) {
        TrustedProxies trusted = TrustedProxies.parse(List.of("127.0.0.1", "10.0.0.0/8", "fd00::/8"));
        TrustedProxies none = TrustedProxies.parse(List.of());
        String lo = "127.0.0.1";

        // Gegenstelle nicht vertraut: Header zählt nicht.
        assert clientIp(lo, List.of("1.2.3.4"), none).equals(lo);
        assert clientIp("203.0.113.9", List.of("1.2.3.4"), trusted).equals("203.0.113.9");
        // Vertraut: Header zählt, ohne Header bleibt die Gegenstelle.
        assert clientIp(lo, List.of("1.2.3.4"), trusted).equals("1.2.3.4");
        assert clientIp(lo, List.of(), trusted).equals(lo);
        // Gefälschter linker Eintrag gewinnt nie.
        assert clientIp(lo, List.of("9.9.9.9, 5.6.7.8, 10.1.2.3"), trusted).equals("5.6.7.8");
        // Mehrere Header-Zeilen wie eine.
        assert clientIp(lo, List.of("9.9.9.9", "5.6.7.8, 10.1.2.3"), trusted).equals("5.6.7.8");
        // Alle vertraut: der linkeste.
        assert clientIp(lo, List.of("10.0.0.1, 10.9.9.9"), trusted).equals("10.0.0.1");
        // Junk stoppt beim letzten vertrauten Hop, nie links davon.
        assert clientIp(lo, List.of("1.2.3.4, evil.example.com"), trusted).equals(lo);
        assert clientIp(lo, List.of("1.2.3.4, garbage, 10.1.1.1"), trusted).equals("10.1.1.1");
        assert clientIp(lo, List.of("1.2.3.4,,"), trusted).equals(lo);
        assert clientIp(lo, List.of("1.2.3.4:5678"), trusted).equals(lo); // Port = kaputt
        // IPv6: normalisiert, ULA-Proxy übersprungen, IPv4-mapped als IPv4, Zone am Peer entfernt.
        assert clientIp(lo, List.of("2001:0db8:0:0:0:0:0:1, fd00::5"), trusted).equals("2001:db8:0:0:0:0:0:1");
        assert clientIp(lo, List.of("::ffff:198.51.100.7"), trusted).equals("198.51.100.7");
        assert clientIp("fd00::1%eth0", List.of("2001:db8::7"), trusted).equals("2001:db8:0:0:0:0:0:7");
        assert clientIp("nicht-ip", List.of("1.2.3.4"), trusted).equals("nicht-ip");

        // Parser: nur Literale, nie DNS.
        for (String bad : List.of("localhost", "1.2.3.256", "01.2.3.4", "1.2.3", "1::2::3", "fe80::1%eth0", "[::1]", ""))
            assert parseIp(bad) == null : bad;
        assert parseIp("::") != null;
        assert parseIp("::ffff:1.2.3.4").getHostAddress().equals("1.2.3.4");
        // Gefährliche oder kaputte Proxy-Einträge scheitern beim Laden.
        for (String bad : List.of("0.0.0.0/0", "::/0", "10.0.0.0/33", "10.0.0.0/", "example.com", "::ffff:10.0.0.0/104")) {
            try { TrustedProxies.parse(List.of(bad)); assert false : bad; } catch (IllegalArgumentException expected) {}
        }
        TrustedProxies p = TrustedProxies.parse(List.of("192.168.0.0/22"));
        assert p.contains(parseIp("192.168.3.9"));
        assert !p.contains(parseIp("192.168.4.1"));

        System.out.println("ok");
    }
}

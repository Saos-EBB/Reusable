/*
 * Geräte- und Session-Cookie mit __Host-Präfix, Bestätigung nur im selben Browser
 * Wozu:      Die Java-Seite zu neues-geraet-per-mail-bestaetigen.sql: Cookies so setzen, dass keine Subdomain sie
 *            überschreiben kann, nur Werte in Token-Form lesen, und den Mail-Link nur annehmen, wenn das
 *            Geräte-Cookie des Requests zum Gerät des Tokens passt.
 * Ablauf:    1. Außerhalb von dev heißen die Cookies `__Host-session` und `__Host-device`. Der Browser nimmt ein
 *               `__Host-`-Cookie nur mit Secure, Path=/ und OHNE Domain an. Eine Subdomain (oder ein Angreifer
 *               auf http://sub.example.com) kann so kein gleichnamiges Cookie unterschieben (Cookie Tossing,
 *               Session-Fixation über Geschwisterdomains). In dev (http) einfache Namen ohne Secure.
 *            2. Flags: HttpOnly; SameSite=Lax; Path=/. Session 30 Tage, Gerät 400 Tage (Obergrenze der Browser).
 *            3. Lesen: nur ein Wert in Token-Form (43 Zeichen Base64url, kanonisch) gilt, sonst null.
 *               Müll erreicht die DB nicht.
 *            4. Bestätigen: SHA-256(Cookie) gegen den gespeicherten Gerätehash mit MessageDigest.isEqual
 *               (konstante Zeit). Kein Cookie oder anderes Cookie: "device_mismatch", das Token bleibt unbenutzt.
 *            5. Jeder Login erzeugt ein NEUES Session-Token, ein mitgeschicktes wird nie übernommen.
 *            Grenzen: Löschen eines Cookies muss Name, Path (und Präfix) treffen, sonst bleibt es stehen.
 *            Der Browser-Check unten ist eine Nachbildung der Regel zur Demo, kein Ersatz für einen echten Test.
 * Herkunft:  YourBrand.Java: mod-auth/src/main/java/yb/mod/auth/Cookies.java, Login.java (confirmTx), Tokens.java;
 *            docs/decisions.md ("Cookies heißen außerhalb von dev __Host-...")
 * Braucht:   Java 17 oder neuer, sonst nichts
 * Starten:   java -ea DeviceCookies.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea DeviceCookies.java (OpenJDK 25.0.5.1)
 */
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;

public class DeviceCookies {

    static final int SESSION_MAX_AGE = 30 * 24 * 3600;   // 2_592_000
    static final int DEVICE_MAX_AGE = 400 * 24 * 3600;   // 34_560_000, mehr nehmen Browser nicht an

    private final boolean secure; // false nur im lokalen dev über http

    DeviceCookies(boolean secure) { this.secure = secure; }

    String sessionName() { return secure ? "__Host-session" : "session"; }
    String deviceName() { return secure ? "__Host-device" : "device"; }

    /** Set-Cookie-Header. value ist immer ein selbst erzeugtes Token, nie Nutzereingabe. */
    String header(String name, String value, int maxAge) {
        return name + "=" + value + "; Max-Age=" + maxAge + "; Path=/; HttpOnly; SameSite=Lax" + (secure ? "; Secure" : "");
    }

    String clear(String name) { return header(name, "", 0); }

    /** Wert aus dem Cookie-Header, nur in Token-Form. */
    static String token(String cookieHeader, String name) {
        if (cookieHeader == null) return null;
        for (String part : cookieHeader.split(";")) {
            String p = part.strip();
            if (p.startsWith(name + "=")) {
                String v = p.substring(name.length() + 1);
                return wellFormed(v) ? v : null;
            }
        }
        return null;
    }

    /** Gehört das Cookie dieses Requests zum Gerät des Mail-Tokens? */
    static boolean sameBrowser(String deviceCookie, byte[] storedDeviceHash) {
        return deviceCookie != null && MessageDigest.isEqual(sha256(deviceCookie), storedDeviceHash);
    }

    static String newToken() {
        byte[] b = new byte[32];
        new SecureRandom().nextBytes(b);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(b);
    }

    static boolean wellFormed(String t) {
        if (t == null || t.length() != 43) return false;
        try {
            return Base64.getUrlEncoder().withoutPadding().encodeToString(Base64.getUrlDecoder().decode(t)).equals(t);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static byte[] sha256(String token) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(Base64.getUrlDecoder().decode(token));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Nachbildung der Browser-Regel für __Host- (RFC 6265bis): Secure, Path=/, keine Domain. */
    static boolean browserAccepts(String setCookie, boolean fromHttps) {
        String lower = setCookie.toLowerCase();
        boolean hasSecure = lower.contains("; secure");
        if (hasSecure && !fromHttps) return false;
        if (setCookie.startsWith("__Host-")) {
            return hasSecure && lower.contains("; path=/;") && !lower.contains("; domain=");
        }
        return true;
    }

    public static void main(String[] args) {
        boolean ea = false;
        assert ea = true;
        if (!ea) throw new IllegalStateException("mit java -ea starten");

        DeviceCookies prod = new DeviceCookies(true), dev = new DeviceCookies(false);
        String device = newToken(), session = newToken();
        String h = prod.header(prod.deviceName(), device, DEVICE_MAX_AGE);
        assert h.equals("__Host-device=" + device + "; Max-Age=34560000; Path=/; HttpOnly; SameSite=Lax; Secure");
        assert browserAccepts(h, true);
        assert browserAccepts(prod.header(prod.sessionName(), session, SESSION_MAX_AGE), true);
        // Was eine Subdomain versuchen würde: gleicher Name mit Domain oder ohne Secure -> abgelehnt.
        assert !browserAccepts("__Host-session=" + newToken() + "; Path=/; Domain=example.com; Secure", true);
        assert !browserAccepts("__Host-session=" + newToken() + "; Path=/; HttpOnly", false);
        // Ohne Präfix kommt so ein Cookie durch: genau das verhindert __Host-.
        assert browserAccepts("session=" + newToken() + "; Path=/; Domain=example.com", false);
        // dev: einfache Namen, kein Secure (läuft über http).
        assert dev.sessionName().equals("session") && !dev.header("session", session, 1).contains("Secure");
        assert prod.clear(prod.sessionName()).startsWith("__Host-session=; Max-Age=0; Path=/");

        // Lesen: nur Token-Form.
        String cookies = "theme=dark; __Host-device=" + device + "; __Host-session=kaputt";
        assert device.equals(token(cookies, prod.deviceName()));
        assert token(cookies, prod.sessionName()) == null : "Müll erreicht die DB nicht";
        assert token(null, "x") == null;

        // Bestätigen nur im selben Browser.
        byte[] stored = sha256(device); // so steht es in devices.token_hash
        assert sameBrowser(device, stored);
        assert !sameBrowser(newToken(), stored) : "anderer Browser";
        assert !sameBrowser(null, stored) : "Browser ohne Geräte-Cookie (z. B. Mail-Scanner)";
        assert !Arrays.equals(sha256(device), device.getBytes()) : "DB kennt nur den Hash";
        System.out.println("ok");
    }
}

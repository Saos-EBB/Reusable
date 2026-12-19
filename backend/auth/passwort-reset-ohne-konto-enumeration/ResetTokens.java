/*
 * Mail-Tokens: 32 Byte Zufall, Base64url, in der DB nur SHA-256, nur die kanonische Schreibweise gilt
 * Wozu:      Reset-, Verify- und Geräte-Links tragen ein Token. Die DB darf es nicht im Klartext kennen (ein Dump
 *            wäre sonst ein Satz gültiger Links), und Müll aus Formular oder Cookie soll keine DB-Abfrage kosten.
 * Ablauf:    1. generate(): 32 Byte SecureRandom, Base64url ohne Padding (43 Zeichen).
 *            2. wellFormed(): Länge 43, dekodierbar, 32 Byte und neu kodiert wieder GENAU derselbe Text.
 *               Nur dann lohnt die DB-Abfrage.
 *            3. hash(): SHA-256 der 32 Rohbytes. Ist der Text nicht kanonisch, wird stattdessen "invalid:<text>"
 *               gehasht: Das passt nie zu einem gespeicherten Hash, der Aufrufer braucht keinen eigenen Fehlerpfad.
 *            Warum kanonisch: Das letzte Base64-Zeichen trägt bei 32 Byte nur 4 Nutzbits, die übrigen 2 Bits
 *            ignoriert der Decoder. Ohne den Vergleich gäbe es zu jedem Token 4 Schreibweisen, die dasselbe Konto
 *            öffnen (stört Logs, Sperrlisten und Vergleiche auf Textebene).
 * Herkunft:  YourBrand.Java: mod-auth/src/main/java/yb/mod/auth/Tokens.java
 * Braucht:   Java 17 oder neuer, sonst nichts
 * Starten:   java -ea ResetTokens.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ResetTokens.java (OpenJDK 25.0.5.1)
 */
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;

public class ResetTokens {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Base64.Encoder ENC = Base64.getUrlEncoder().withoutPadding();

    static String generate() {
        byte[] b = new byte[32];
        RANDOM.nextBytes(b);
        return ENC.encodeToString(b);
    }

    /** Hat der Text genau die Form aus generate()? Spart die DB-Abfrage bei Müll. */
    static boolean wellFormed(String token) {
        return token != null && token.length() == 43 && canonical(token) != null;
    }

    /** SHA-256 der Rohbytes; für nicht kanonische Eingaben ein Hash, der zu keinem Token passt. */
    static byte[] hash(String token) {
        byte[] raw = token == null ? null : canonical(token);
        if (raw == null) raw = ("invalid:" + token).getBytes(StandardCharsets.UTF_8);
        try {
            return MessageDigest.getInstance("SHA-256").digest(raw);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] canonical(String token) {
        try {
            byte[] raw = Base64.getUrlDecoder().decode(token);
            return raw.length == 32 && ENC.encodeToString(raw).equals(token) ? raw : null;
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    public static void main(String[] args) {
        boolean ea = false;
        assert ea = true;
        if (!ea) throw new IllegalStateException("mit java -ea starten");

        String t = generate();
        assert t.length() == 43 && wellFormed(t);
        assert !generate().equals(t);
        assert Arrays.equals(hash(t), hash(t));

        // Gleiche Bytes, andere Schreibweise: letztes Zeichen mit anderen Füllbits.
        String alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        int last = alphabet.indexOf(t.charAt(42));
        String twin = t.substring(0, 42) + alphabet.charAt(last ^ 1); // eines der 2 ignorierten Bits kippen
        assert Arrays.equals(Base64.getUrlDecoder().decode(twin), Base64.getUrlDecoder().decode(t))
                : "der Decoder ignoriert die Füllbits";
        assert !wellFormed(twin) : "nicht kanonisch";
        assert !Arrays.equals(hash(twin), hash(t)) : "nicht kanonisch passt nie";

        // Müll: falsche Länge, Padding, Standard-Base64, null.
        assert !wellFormed(t + "=") && !wellFormed(t.substring(1)) && !wellFormed(null);
        assert !wellFormed(t.substring(0, 42) + "+");
        assert hash("kaputt!").length == 32 && hash(null).length == 32;
        System.out.println("ok");
    }
}

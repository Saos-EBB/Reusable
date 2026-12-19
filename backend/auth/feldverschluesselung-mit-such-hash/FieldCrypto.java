/*
 * Verschlüsselte Spalte mit Hash für die Suche – Variante Java (JDK): AES-256-GCM mit Key-ID, Pflicht-AAD pro Zeile,
 * Such-HMAC und UUIDv7, damit die Id vor dem INSERT feststeht
 *
 * Wozu:      Personenbezogene Werte (Chat-Text, E-Mail) liegen nur verschlüsselt als bytea in der DB. Ein gültiger
 *            Blob darf sich nicht in eine andere Zeile oder Spalte kopieren lassen. Die py/ts-Fassungen daneben binden
 *            höchstens an "<tabelle>.<spalte>" bzw. gar nicht; hier geht die Zeilen-Id mit in die Prüfsumme.
 * Ablauf:    1. Start: Keys aus der Umgebung lesen, CRYPTO_KEYS="1:<base64>,2:<base64>", CRYPTO_ACTIVE="2",
 *               SEARCH_KEY="<base64>". Jeder Key genau 32 Byte. Fehler nennen die Variable, nie den Wert.
 *            2. Id erzeugen: Uuid7.next() in Java, nicht per DEFAULT in der DB. Die Id ist Teil der AAD.
 *            3. Schreiben: Blob = [keyId 1 Byte][Nonce 12][Ciphertext + Tag 16], AAD z. B.
 *               "chat.messages.body_enc:" + id. Leere AAD wirft.
 *            4. Lesen: Key über das erste Byte wählen, mit derselben AAD entschlüsseln. Falsche AAD, gekipptes Bit
 *               oder unbekannte Key-ID → CryptoException.
 *            5. Suchen: HMAC-SHA256 mit eigenem Key über [Länge des Kontexts 4 Byte][Kontext][normalisierter Wert].
 *               Das Längenpräfix trennt "a"+"bc" von "ab"+"c".
 *            6. Rotation: neuen Key mit neuer ID dazunehmen, CRYPTO_ACTIVE umstellen; alte Blobs bleiben lesbar und
 *               werden bei Gelegenheit neu verschlüsselt. Erst danach den alten Key entfernen.
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/crypto/FieldCrypto.java, SearchHash.java, Crypto.java,
 *            mod-chat/src/main/java/yb/mod/chat/Uuid7.java, kernel/src/test/java/yb/kernel/crypto/CryptoTest.java,
 *            docs/decisions.md („Feldverschlüsselung: AES-256-GCM mit AAD und Key-ID-Byte“, chat „Id in Java“)
 * Braucht:   nichts (javax.crypto, java.security), geprüft mit JDK 25
 * Starten:   java -ea FieldCrypto.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea FieldCrypto.java (OpenJDK 25)
 *
 * Grenzen:
 * - Zufällige 96-Bit-Nonces sind bis etwa 2^32 Verschlüsselungen pro Key sicher. Spätestens dann rotieren.
 * - Der Such-Key darf sich nie ändern (sonst findet die Suche nichts mehr). Der Hash verrät, welche Zeilen denselben
 *   Wert haben. Normalisieren muss der Aufrufer, beim Schreiben und Suchen gleich.
 * - Uuid7 ist nur innerhalb einer JVM streng monoton. Mehrere Instanzen sind nur millisekundengenau geordnet.
 * - Wer Key und DB hat, liest alles. Das ist Schutz für Dumps und Backups, kein Ende-zu-Ende.
 */
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.*;

public final class FieldCrypto {

    static final class CryptoException extends RuntimeException {
        CryptoException(String m) { super(m); }
    }

    static final int KEY_BYTES = 32, NONCE_BYTES = 12, TAG_BITS = 128;

    private final Map<Integer, SecretKey> keys;
    private final int activeId;
    private final SecretKey searchKey;
    private final SecureRandom random = new SecureRandom();

    private FieldCrypto(Map<Integer, SecretKey> keys, int activeId, SecretKey searchKey) {
        this.keys = Map.copyOf(keys);
        this.activeId = activeId;
        this.searchKey = searchKey;
    }

    /** Liest CRYPTO_KEYS, CRYPTO_ACTIVE, SEARCH_KEY. Meldungen nennen die Variable, nie den Wert. */
    static FieldCrypto fromEnv(Map<String, String> env) {
        Map<Integer, SecretKey> keys = new HashMap<>();
        for (String entry : require(env, "CRYPTO_KEYS").split(",", -1)) {
            int colon = entry.indexOf(':');
            if (colon < 1) throw new IllegalStateException("CRYPTO_KEYS: jeder Eintrag muss <id>:<base64> sein");
            int id = keyId(entry.substring(0, colon).strip(), "CRYPTO_KEYS");
            byte[] k = key32(entry.substring(colon + 1).strip(), "CRYPTO_KEYS (Key " + id + ")");
            if (keys.put(id, new SecretKeySpec(k, "AES")) != null)
                throw new IllegalStateException("CRYPTO_KEYS: Key-ID " + id + " ist doppelt");
        }
        int active = keyId(require(env, "CRYPTO_ACTIVE").strip(), "CRYPTO_ACTIVE");
        if (!keys.containsKey(active))
            throw new IllegalStateException("CRYPTO_ACTIVE: Key-ID " + active + " steht nicht in CRYPTO_KEYS");
        byte[] search = key32(require(env, "SEARCH_KEY").strip(), "SEARCH_KEY");
        for (SecretKey k : keys.values())
            if (MessageDigest.isEqual(k.getEncoded(), search))
                throw new IllegalStateException("SEARCH_KEY muss ein eigener Key sein, nicht einer aus CRYPTO_KEYS");
        return new FieldCrypto(keys, active, new SecretKeySpec(search, "HmacSHA256"));
    }

    private static String require(Map<String, String> env, String name) {
        String v = env.get(name);
        if (v == null || v.isBlank()) throw new IllegalStateException(name + " fehlt oder ist leer");
        return v;
    }

    private static int keyId(String text, String var) {
        try {
            int id = Integer.parseInt(text);
            if (id >= 1 && id <= 255) return id; // passt in ein Byte
        } catch (NumberFormatException ignored) { }
        throw new IllegalStateException(var + ": Key-ID muss eine Zahl von 1 bis 255 sein");
    }

    private static byte[] key32(String b64, String what) {
        byte[] k;
        try { k = Base64.getDecoder().decode(b64); }
        catch (IllegalArgumentException e) { throw new IllegalStateException(what + ": kein gültiges base64"); }
        if (k.length != KEY_BYTES)
            throw new IllegalStateException(what + ": Key muss genau 32 Byte lang sein, ist " + k.length);
        return k;
    }

    byte[] encrypt(byte[] plain, String aad) {
        byte[] a = aad(aad);
        byte[] nonce = new byte[NONCE_BYTES];
        random.nextBytes(nonce); // nie selbst zählen: eine wiederholte Nonce bricht GCM
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, keys.get(activeId), new GCMParameterSpec(TAG_BITS, nonce));
            c.updateAAD(a);
            byte[] sealed = c.doFinal(plain);
            return ByteBuffer.allocate(1 + NONCE_BYTES + sealed.length)
                    .put((byte) activeId).put(nonce).put(sealed).array();
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Verschlüsselung fehlgeschlagen (" + e.getClass().getSimpleName() + ")");
        }
    }

    byte[] decrypt(byte[] data, String aad) {
        byte[] a = aad(aad);
        if (data.length < 1 + NONCE_BYTES + TAG_BITS / 8) throw new CryptoException("Ciphertext ist zu kurz");
        int id = Byte.toUnsignedInt(data[0]);
        SecretKey key = keys.get(id);
        if (key == null) throw new CryptoException("unbekannte Key-ID " + id);
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, data, 1, NONCE_BYTES));
            c.updateAAD(a);
            return c.doFinal(data, 1 + NONCE_BYTES, data.length - 1 - NONCE_BYTES);
        } catch (AEADBadTagException e) {
            throw new CryptoException("Ciphertext verändert oder falsche AAD");
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Entschlüsselung fehlgeschlagen (" + e.getClass().getSimpleName() + ")");
        }
    }

    /** True, wenn der Blob mit einem älteren Key verschlüsselt ist und neu geschrieben werden sollte. */
    boolean needsReencrypt(byte[] data) { return Byte.toUnsignedInt(data[0]) != activeId; }

    private static byte[] aad(String aad) {
        if (aad == null || aad.isBlank()) throw new IllegalArgumentException("AAD ist Pflicht, z. B. \"tabelle.spalte:\" + id");
        return aad.getBytes(StandardCharsets.UTF_8);
    }

    /** 32 Byte für eine bytea-Spalte mit UNIQUE-Index. */
    byte[] searchHash(String context, String normalizedValue) {
        if (context == null || context.isBlank()) throw new IllegalArgumentException("context ist Pflicht");
        byte[] ctx = context.getBytes(StandardCharsets.UTF_8);
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(searchKey);
            mac.update(ByteBuffer.allocate(4).putInt(ctx.length).array());
            mac.update(ctx);
            return mac.doFinal(normalizedValue.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) {
            throw new CryptoException("Such-Hash fehlgeschlagen (" + e.getClass().getSimpleName() + ")");
        }
    }

    /** Nur IDs, nie Key-Material. */
    @Override public String toString() {
        return "FieldCrypto[active=" + activeId + ", keys=" + new TreeSet<>(keys.keySet()) + "]";
    }

    /** UUIDv7: 48 Bit ms, Version 7, 12 Bit Zähler, 62 Bit Zufall. Pro JVM streng monoton. */
    static final class Uuid7 {
        private static final SecureRandom RND = new SecureRandom();
        private static long lastMs;
        private static int lastSeq;
        static java.util.function.LongSupplier clock = System::currentTimeMillis; // für die Demo austauschbar

        static synchronized UUID next() {
            long now = clock.getAsLong();
            if (now > lastMs) {
                lastMs = now;
                lastSeq = RND.nextInt(1 << 10); // zufälliger Start, lässt Platz zum Hochzählen
            } else if (++lastSeq > 0xFFF) {      // gleiche ms, oder die Uhr ist zurückgelaufen
                lastMs++;                        // dann eben die nächste ms "ausleihen"
                lastSeq = 0;
            }
            long msb = (lastMs << 16) | 0x7000L | lastSeq;
            long lsb = (RND.nextLong() & 0x3FFFFFFFFFFFFFFFL) | 0x8000000000000000L; // Variante 10
            return new UUID(msb, lsb);
        }
    }

    // ---------------------------------------------------------------- Demo

    static String b64(int fill) { byte[] k = new byte[32]; Arrays.fill(k, (byte) fill); return Base64.getEncoder().encodeToString(k); }

    static void expect(Class<? extends Throwable> type, Runnable r, String mustNotContain) {
        try { r.run(); } catch (Throwable t) {
            assert type.isInstance(t) : "falscher Typ: " + t;
            assert mustNotContain == null || !String.valueOf(t.getMessage()).contains(mustNotContain) : "Key in Meldung!";
            return;
        }
        throw new AssertionError("keine Exception");
    }

    public static void main(String[] args) {
        String k1 = b64(1), k2 = b64(2), ks = b64(9);
        FieldCrypto v1 = fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1, "CRYPTO_ACTIVE", "1", "SEARCH_KEY", ks));
        FieldCrypto v2 = fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1 + ",2:" + k2, "CRYPTO_ACTIVE", "2", "SEARCH_KEY", ks));

        UUID id = Uuid7.next(), other = Uuid7.next();
        String aad = "chat.messages.body_enc:" + id;
        byte[] plain = "Hallo Welt".getBytes(StandardCharsets.UTF_8);
        byte[] blob = v1.encrypt(plain, aad);
        assert blob.length == 1 + 12 + plain.length + 16 && blob[0] == 1;
        assert Arrays.equals(v1.decrypt(blob, aad), plain);
        assert !Arrays.equals(blob, v1.encrypt(plain, aad)) : "neue Nonce je Aufruf";

        // In eine andere Zeile kopiert: andere AAD → GCM lehnt ab.
        expect(CryptoException.class, () -> v1.decrypt(blob, "chat.messages.body_enc:" + other), null);
        expect(IllegalArgumentException.class, () -> v1.encrypt(plain, " "), null);
        byte[] flipped = blob.clone(); flipped[20] ^= 1;
        expect(CryptoException.class, () -> v1.decrypt(flipped, aad), null);
        byte[] badId = blob.clone(); badId[0] = 7;
        expect(CryptoException.class, () -> v1.decrypt(badId, aad), null);

        // Rotation: alter Blob bleibt lesbar, neue tragen ID 2; v1 kennt Key 2 nicht.
        assert Arrays.equals(v2.decrypt(blob, aad), plain) && v2.needsReencrypt(blob);
        byte[] blob2 = v2.encrypt(plain, aad);
        assert blob2[0] == 2 && !v2.needsReencrypt(blob2);
        expect(CryptoException.class, () -> v1.decrypt(blob2, aad), null);

        // Such-Hash: deterministisch, pro Kontext verschieden, Längenpräfix trennt die Grenze.
        assert Arrays.equals(v1.searchHash("auth.user.email", "a@b.de"), v2.searchHash("auth.user.email", "a@b.de"));
        assert !Arrays.equals(v1.searchHash("auth.user.email", "a@b.de"), v1.searchHash("auth.invite.email", "a@b.de"));
        assert !Arrays.equals(v1.searchHash("a", "bc"), v1.searchHash("ab", "c"));

        // Konfigurationsfehler nennen nie den Key.
        expect(IllegalStateException.class, () -> fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1.substring(4), "CRYPTO_ACTIVE", "1", "SEARCH_KEY", ks)), k1.substring(4));
        expect(IllegalStateException.class, () -> fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1, "CRYPTO_ACTIVE", "2", "SEARCH_KEY", ks)), k1);
        expect(IllegalStateException.class, () -> fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1 + ",1:" + k2, "CRYPTO_ACTIVE", "1", "SEARCH_KEY", ks)), k2);
        expect(IllegalStateException.class, () -> fromEnv(Map.of("CRYPTO_KEYS", "1:" + k1, "CRYPTO_ACTIVE", "1", "SEARCH_KEY", k1)), k1);
        expect(IllegalStateException.class, () -> fromEnv(Map.of("CRYPTO_KEYS", "256:" + k1, "CRYPTO_ACTIVE", "1", "SEARCH_KEY", ks)), k1);
        assert v2.toString().equals("FieldCrypto[active=2, keys=[1, 2]]");

        // Uuid7: streng monoton, auch wenn die Uhr zurückläuft oder 5000 Ids in derselben ms entstehen.
        long[] fake = {2_000_000_000_000L};
        Uuid7.clock = () -> fake[0];
        UUID prev = Uuid7.next();
        for (int i = 0; i < 5000; i++) {
            if (i == 2500) fake[0] -= 10_000; // Uhr springt 10 s zurück
            UUID next = Uuid7.next();
            // msb (ms + Zähler) wächst streng; ohne Vorzeichen vergleichen, UUID.compareTo rechnet mit Vorzeichen.
            assert Long.compareUnsigned(next.getMostSignificantBits(), prev.getMostSignificantBits()) > 0;
            assert next.version() == 7 && next.variant() == 2;
            prev = next;
        }
        System.out.println("ok");
    }
}

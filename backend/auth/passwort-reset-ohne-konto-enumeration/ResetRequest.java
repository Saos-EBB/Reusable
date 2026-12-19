/*
 * Passwort-Reset anfordern, ohne zu verraten, ob es das Konto gibt (Request plant nur einen Job)
 * Wozu:      "Passwort vergessen" darf nicht verraten, welche Adressen registriert sind, weder über die Antwort
 *            noch über die Zeit. Wer im Request nachschlägt, ist für bekannte Adressen messbar langsamer.
 * Ablauf:    1. request(): Rate-Limit (hier weggelassen), Adresse normalisieren, KEIN Lookup. Die Adresse wird
 *               mit AES-GCM verschlüsselt (AAD = Job-Id) und als Job eingeplant. Antwort immer dieselbe.
 *               Job-Daten liegen in einer Tabelle: dort nie Adresse oder Link im Klartext.
 *            2. job(): entschlüsseln (nicht lesbar: verwerfen, nur die Klasse loggen, kein Giftjob), User suchen,
 *               unbekannt: still fertig. Mail-Limit (1 pro Adresse und Stunde) reservieren, Token anlegen (nur
 *               Hash speichern), Mail senden. Scheitert etwas nach dem Reservieren, wird der Platz freigegeben,
 *               damit der Wiederholungslauf des Jobs die Mail noch schicken darf.
 *            Einlösen: siehe passwort-reset-ohne-konto-enumeration.sql (Vorprüfung, dann atomares UPDATE).
 *            Grenzen: Mail-Limit pro JVM. Mail-Versand und Token-INSERT sollten in derselben DB-Transaktion
 *            liegen wie im Original (Sendefehler rollt das Token zurück); hier nur Maps im Speicher.
 * Herkunft:  YourBrand.Java: mod-auth/src/main/java/yb/mod/auth/Reset.java, ResetJob.java; docs/decisions.md
 *            ("Reset-Job"). Dort Javalin, Kernel-Crypto und db-scheduler, hier JDK und eine Queue.
 * Braucht:   Java 22 oder neuer (startet ResetTokens.java aus demselben Ordner mit), sonst nichts
 * Starten:   java -ea ResetRequest.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ResetRequest.java (OpenJDK 25.0.5.1)
 */
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public class ResetRequest {

    record Job(String id, byte[] sealed) {}
    record Mail(String to, String link) {}

    private final SecretKey key;
    private final SecureRandom random = new SecureRandom();
    final Deque<Job> jobs = new ArrayDeque<>();                     // in echt: Job-Tabelle, in der Request-tx
    final Map<String, String> usersByEmail = new HashMap<>();       // in echt: Lookup über den Such-Hash
    final Map<String, String> tokenHashes = new HashMap<>();        // HexFormat(hash) -> userId
    final Set<String> mailSlots = ConcurrentHashMap.newKeySet();    // vereinfachtes "1 pro Stunde"
    int lookups;
    Consumer<Mail> mailer;

    ResetRequest(SecretKey key) { this.key = key; }

    /** POST /reset: immer dieselbe Antwort, kein Lookup. */
    String request(String rawEmail) {
        String email = rawEmail == null ? "" : rawEmail.strip().toLowerCase(Locale.ROOT);
        if (email.length() <= 254 && email.matches("[^@\\s]+@[^@\\s]+\\.[^@\\s]+")) {
            String id = UUID.randomUUID().toString();
            jobs.add(new Job(id, seal(email.getBytes(StandardCharsets.UTF_8), "reset.payload:" + id)));
        }
        return "Wenn es ein Konto mit dieser Adresse gibt, ist eine Mail unterwegs.";
    }

    /** Der Job. Wirft er, wiederholt ihn der Scheduler später. */
    void job(Job j) {
        String email;
        try {
            email = new String(open(j.sealed(), "reset.payload:" + j.id()), StandardCharsets.UTF_8);
        } catch (Exception e) {
            System.err.println("reset job " + j.id() + " verworfen: " + e.getClass().getSimpleName());
            return;
        }
        lookups++;
        String user = usersByEmail.get(email);
        if (user == null) return;
        String slot = email; // in echt: Hex des Such-Hashs, nie die Adresse als Map-Schlüssel im Log
        if (!mailSlots.add(slot)) return;
        boolean sent = false;
        String tokenKey = null;
        try {
            String token = ResetTokens.generate();
            tokenKey = HexFormat.of().formatHex(ResetTokens.hash(token));
            tokenHashes.put(tokenKey, user);
            mailer.accept(new Mail(email, "https://example.test/reset/confirm?token=" + token));
            sent = true;
        } finally {
            if (!sent) {
                mailSlots.remove(slot);                         // Platz freigeben, der Retry darf senden
                if (tokenKey != null) tokenHashes.remove(tokenKey); // wie ein Rollback der Job-tx
            }
        }
    }

    private byte[] seal(byte[] plain, String aad) {
        try {
            byte[] iv = new byte[12];
            random.nextBytes(iv);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
            c.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(12 + plain.length + 16).put(iv).put(c.doFinal(plain)).array();
        } catch (java.security.GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private byte[] open(byte[] sealed, String aad) throws java.security.GeneralSecurityException {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, sealed, 0, 12));
        c.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
        return c.doFinal(sealed, 12, sealed.length - 12);
    }

    public static void main(String[] args) throws Exception {
        boolean ea = false;
        assert ea = true;
        if (!ea) throw new IllegalStateException("mit java -ea starten");
        KeyGenerator kg = KeyGenerator.getInstance("AES");
        kg.init(256);
        ResetRequest r = new ResetRequest(kg.generateKey());
        r.usersByEmail.put("anna@example.test", "u1");
        List<Mail> outbox = new ArrayList<>();
        r.mailer = outbox::add;

        // Bekannt und unbekannt: gleiche Antwort, beide planen einen Job, im Request kein Lookup.
        String a = r.request(" Anna@Example.TEST ");
        String b = r.request("niemand@example.test");
        assert a.equals(b) && r.jobs.size() == 2 && r.lookups == 0;
        assert r.request("kein-mail").equals(a) && r.jobs.size() == 2 : "Unsinn: gleiche Antwort, kein Job";
        String payload = new String(r.jobs.peekFirst().sealed(), StandardCharsets.ISO_8859_1);
        assert !payload.contains("anna") : "Adresse nicht im Klartext in den Job-Daten";

        // Payload unter fremder Job-Id (AAD passt nicht): verworfen, kein Absturz, keine Mail.
        Job first = r.jobs.pollFirst();
        r.job(new Job(UUID.randomUUID().toString(), first.sealed()));
        assert outbox.isEmpty();

        r.job(first);
        r.job(r.jobs.pollFirst());
        assert outbox.size() == 1 && outbox.get(0).to().equals("anna@example.test") : "nur die bekannte Adresse";
        String token = outbox.get(0).link().substring(outbox.get(0).link().indexOf('=') + 1);
        assert ResetTokens.wellFormed(token);
        assert r.tokenHashes.get(HexFormat.of().formatHex(ResetTokens.hash(token))).equals("u1") : "nur der Hash liegt";
        assert !r.tokenHashes.containsKey(token);

        // Zweite Anfrage in derselben Stunde: still keine Mail.
        r.request("anna@example.test");
        r.job(r.jobs.pollFirst());
        assert outbox.size() == 1;

        // Sendefehler: Job wirft (Retry), Platz und Token werden freigegeben, der Retry schickt die Mail.
        r.mailSlots.clear();
        r.tokenHashes.clear();
        r.request("anna@example.test");
        Job j = r.jobs.pollFirst();
        r.mailer = m -> { throw new IllegalStateException("SMTP down"); };
        try {
            r.job(j);
            assert false;
        } catch (IllegalStateException expected) {
        }
        assert r.mailSlots.isEmpty() && r.tokenHashes.isEmpty() : "Platz und Token freigegeben";
        r.mailer = outbox::add;
        r.job(j);
        assert outbox.size() == 2 && r.tokenHashes.size() == 1;
        System.out.println("ok");
    }
}

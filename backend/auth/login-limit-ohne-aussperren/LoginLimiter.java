/*
 * Login-Limit, mit dem Fremde den Inhaber nicht aussperren können
 * Wozu:      Ein Konto-Limit ("5 Versuche in 15 min") bremst Passwort-Raten, ist aber selbst eine Waffe: Wer 5
 *            falsche Passwörter schickt, sperrt den echten Inhaber aus. Dazu kommt: Prüft man das Limit erst und
 *            zählt nach dem langsamen Hash, rennen 50 parallele Requests alle an der Prüfung vorbei.
 * Ablauf:    1. IP-Limit (20 pro 10 min, IPv6 pro /64 zusammengefasst) zählt JEDEN Versuch und gilt immer.
 *            2. Konto-Limit (5 pro 15 min, Schlüssel User-Id oder bei Unbekannten die normalisierte Eingabe):
 *               Der Versuch wird VOR dem Hash reserviert. Passwort richtig: Reservierung zurückgeben. Es zählen
 *               also nur falsche Passwörter, und Parallelität kann das Limit nicht überholen.
 *            3. Ist das Konto-Limit voll, kommt nur noch durch, wer das Cookie eines bestätigten Geräts dieses
 *               Users mitschickt. Der Angreifer sperrt damit nur Logins ohne bekanntes Gerät.
 *            4. Unbekannter User: Hash gegen einen Dummy-Hash, gleiche Antwort (401), gleiche Zeit.
 *            5. "Aktuelles Passwort" (Passwort ändern, Konto löschen) zählt in einem eigenen Limit `own:<id>`:
 *               eine gestohlene Session ist kein Passwort-Orakel ohne Bremse, sperrt aber nicht den Login.
 *            6. Jeder Hash braucht viel Speicher (Argon2): eine Semaphore begrenzt die Parallelität, wer nicht
 *               binnen 250 ms einen Platz bekommt, erhält 503. Ein 503 zählt nicht als Fehlversuch.
 *            Grenzen: Limits gelten pro JVM (mehrere Instanzen zählen getrennt) und sind kein Schutz gegen
 *            verteilte Angriffe. Bei mehr als MAX_KEYS Schlüsseln fliegen Zähler raus: das Limit wird dann
 *            schwächer, nie strenger. Wer das Gerät wechselt, während jemand sein Konto angreift, muss warten.
 *            Hash hier PBKDF2 aus dem JDK als Platzhalter, in echt Argon2id (z. B. password4j, Apache-2.0).
 * Herkunft:  YourBrand.Java: mod-auth/src/main/java/yb/mod/auth/Login.java, Limiter.java, Passwords.java;
 *            docs/decisions.md ("auth Login: Review-Fixes", "Passwort ändern und Löschen haben ein eigenes
 *            Limit", "IPv6 zählt pro /64"). Dort Caffeine und password4j, hier ConcurrentHashMap und JDK.
 *            Abweichung: In YourBrand.Java bleibt die Reservierung bei 503 stehen, hier wird sie zurückgegeben.
 * Braucht:   Java 21 oder neuer, sonst nichts
 * Starten:   java -ea LoginLimiter.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea LoginLimiter.java (OpenJDK 25.0.5.1)
 */
import java.net.InetAddress;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

public class LoginLimiter {

    enum Result { OK, BAD_CREDENTIALS /* 401 */, RATE_LIMITED /* 429 */, OVERLOADED /* 503 */ }

    /** Festes Fenster pro Schlüssel: beginnt beim ersten Versuch. compute() hält jede Änderung pro Schlüssel atomar. */
    static final class Window {
        static final int MAX_KEYS = 100_000;
        private record Slot(long start, int n) {}
        private final ConcurrentHashMap<String, Slot> slots = new ConcurrentHashMap<>();
        private final int max;
        private final long windowMs;
        private final LongSupplier clock;

        Window(int max, long windowMs, LongSupplier clock) { this.max = max; this.windowMs = windowMs; this.clock = clock; }

        /** Zählt den Versuch und sagt, ob er noch erlaubt ist. */
        boolean tryAcquire(String key) { return add(key) <= max; }

        /** Zählt ohne Prüfung. */
        void hit(String key) { add(key); }

        /** Nimmt einen gezählten Versuch zurück (nie unter 0). */
        void release(String key) {
            slots.computeIfPresent(key, (k, s) -> new Slot(s.start(), Math.max(0, s.n() - 1)));
        }

        int count(String key) {
            Slot s = slots.get(key);
            return s == null || expired(s) ? 0 : s.n();
        }

        private int add(String key) {
            if (slots.size() > MAX_KEYS) {
                slots.values().removeIf(this::expired);
                if (slots.size() > MAX_KEYS) slots.clear(); // Notbremse: schwächer, nie strenger
            }
            return slots.compute(key, (k, s) -> s == null || expired(s) ? new Slot(clock.getAsLong(), 1)
                    : new Slot(s.start(), s.n() + 1)).n();
        }

        private boolean expired(Slot s) { return clock.getAsLong() - s.start() >= windowMs; }
    }

    /** IPv4 unverändert, IPv6 auf das /64 (ein Anschluss hat meist ein ganzes /64). Nur Literale, kein DNS. */
    static String ipKey(String ip) {
        if (ip == null || ip.indexOf(':') < 0) return ip;
        try {
            InetAddress a = InetAddress.ofLiteral(ip);
            if (a instanceof java.net.Inet4Address) return a.getHostAddress(); // IPv4-mapped zählt wie IPv4
            byte[] b = a.getAddress();
            return HexFormat.of().formatHex(b, 0, 8) + "::/64";
        } catch (IllegalArgumentException e) {
            return ip;
        }
    }

    /** Platzhalter für Argon2id: PBKDF2 mit Semaphore, weil jeder echte Hash viel Speicher belegt. */
    static final class Hasher {
        static final class Overloaded extends RuntimeException {}
        final Semaphore permits;
        final AtomicLong calls = new AtomicLong();
        private static final SecureRandom RANDOM = new SecureRandom();

        Hasher(int maxParallel) { permits = new Semaphore(maxParallel); }

        byte[] hash(String pw) {
            byte[] salt = new byte[16];
            RANDOM.nextBytes(salt);
            byte[] out = Arrays.copyOf(salt, 48);
            System.arraycopy(derive(pw, salt), 0, out, 16, 32);
            return out;
        }

        boolean verify(String pw, byte[] stored) {
            return MessageDigest.isEqual(derive(pw, Arrays.copyOf(stored, 16)), Arrays.copyOfRange(stored, 16, 48));
        }

        private byte[] derive(String pw, byte[] salt) {
            try {
                if (!permits.tryAcquire(250, TimeUnit.MILLISECONDS)) throw new Overloaded();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new Overloaded();
            }
            try {
                calls.incrementAndGet();
                var spec = new PBEKeySpec(pw.toCharArray(), salt, 60_000, 256);
                return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
            } catch (java.security.GeneralSecurityException e) {
                throw new IllegalStateException(e);
            } finally {
                permits.release();
            }
        }
    }

    record User(String id, String login, byte[] secret, Set<String> trustedDevices) {}

    final Window ipLimit, accountLimit, ownLimit;
    final Hasher hasher;
    final Map<String, User> users = new ConcurrentHashMap<>();
    private final byte[] dummyHash;

    LoginLimiter(LongSupplier clock, int maxParallelHashes) {
        ipLimit = new Window(20, 10 * 60_000, clock);
        accountLimit = new Window(5, 15 * 60_000, clock);
        ownLimit = new Window(5, 15 * 60_000, clock);
        hasher = new Hasher(maxParallelHashes);
        dummyHash = hasher.hash("dummy-password-for-unknown-users");
    }

    Result login(String ip, String login, String password, String deviceCookie) {
        if (!ipLimit.tryAcquire(ipKey(ip))) return Result.RATE_LIMITED;
        String norm = login.strip().toLowerCase(Locale.ROOT);
        User user = users.get(norm);
        String key = user != null ? user.id() : "n:" + norm;
        boolean reserved = accountLimit.tryAcquire(key);
        if (!reserved) {
            accountLimit.release(key); // der abgelehnte Versuch zählt nicht noch obendrauf
            boolean trusted = user != null && deviceCookie != null && user.trustedDevices().contains(deviceCookie);
            if (!trusted) return Result.RATE_LIMITED;
        }
        boolean ok;
        try {
            ok = hasher.verify(password, user != null ? user.secret() : dummyHash);
        } catch (Hasher.Overloaded e) {
            if (reserved) accountLimit.release(key); // Überlast ist kein Fehlversuch
            return Result.OVERLOADED;
        }
        if (user == null || !ok) {
            if (!reserved) accountLimit.hit(key);
            return Result.BAD_CREDENTIALS;
        }
        if (reserved) accountLimit.release(key); // richtige Passwörter zählen nicht
        return Result.OK;
    }

    /** "Aktuelles Passwort" eines Angemeldeten: eigenes Limit, berührt das Login-Limit nicht. */
    Result verifyOwnPassword(String userId, String password) {
        String key = "own:" + userId;
        if (!ownLimit.tryAcquire(key)) {
            ownLimit.release(key);
            return Result.RATE_LIMITED;
        }
        User u = users.values().stream().filter(x -> x.id().equals(userId)).findFirst().orElse(null);
        boolean ok;
        try {
            ok = hasher.verify(password, u != null ? u.secret() : dummyHash);
        } catch (Hasher.Overloaded e) {
            ownLimit.release(key);
            return Result.OVERLOADED;
        }
        if (!ok || u == null) return Result.BAD_CREDENTIALS;
        ownLimit.release(key);
        return Result.OK;
    }

    // ---- Demo mit Prüfungen ----

    public static void main(String[] args) throws Exception {
        boolean ea = false;
        assert ea = true;
        if (!ea) throw new IllegalStateException("mit java -ea starten");
        AtomicLong now = new AtomicLong(1_000_000);
        LoginLimiter l = new LoginLimiter(now::get, 4);
        l.users.put("anna", new User("u1", "anna", l.hasher.hash("richtig"), Set.of("geraet-anna")));
        var ipNo = new java.util.concurrent.atomic.AtomicInteger();
        java.util.function.Supplier<String> ip = () -> "10.0.0." + ipNo.incrementAndGet(); // neue IP pro Versuch

        // Erfolgreiche Logins zählen nicht.
        for (int i = 0; i < 8; i++) assert l.login(ip.get(), "anna", "richtig", null) == Result.OK;
        // 5 falsche Passwörter eines Fremden, danach ist das Konto für Logins ohne Gerät zu ...
        for (int i = 0; i < 5; i++) assert l.login(ip.get(), "Anna ", "falsch", null) == Result.BAD_CREDENTIALS;
        assert l.login(ip.get(), "anna", "richtig", null) == Result.RATE_LIMITED : "ohne Gerät gesperrt";
        assert l.login(ip.get(), "anna", "richtig", "fremdes-cookie") == Result.RATE_LIMITED;
        // ... aber die Inhaberin mit bestätigtem Gerät kommt durch.
        assert l.login(ip.get(), "anna", "richtig", "geraet-anna") == Result.OK : "Inhaberin nicht ausgesperrt";
        assert l.login(ip.get(), "anna", "falsch", "geraet-anna") == Result.BAD_CREDENTIALS;
        // Fenster vorbei: wieder offen.
        now.addAndGet(15 * 60_000);
        assert l.login(ip.get(), "anna", "richtig", null) == Result.OK;

        // Unbekannte User kosten denselben Hash und bekommen 401, ab dem 6. Versuch 429.
        long before = l.hasher.calls.get();
        for (int i = 0; i < 5; i++) assert l.login(ip.get(), "niemand", "x", null) == Result.BAD_CREDENTIALS;
        assert l.hasher.calls.get() - before == 5 : "auch Unbekannte rechnen den Hash";
        assert l.login(ip.get(), "niemand", "x", null) == Result.RATE_LIMITED;

        // IP-Limit gilt immer, auch mit Gerät. IPv6 zählt pro /64.
        now.addAndGet(15 * 60_000);
        assert ipKey("2001:db8:1:2::1").equals(ipKey("2001:db8:1:2:ffff:0:0:5"));
        assert !ipKey("2001:db8:1:2::1").equals(ipKey("2001:db8:1:3::1"));
        assert ipKey("::ffff:10.1.1.1").equals("10.1.1.1");
        for (int i = 0; i < 20; i++) {
            String v6 = "2001:db8:1:2::" + Integer.toHexString(i + 1); // 20 verschiedene Adressen, ein /64
            assert l.login(v6, "anna", "richtig", "geraet-anna") == Result.OK;
        }
        assert l.login("2001:db8:1:2::abcd", "anna", "richtig", "geraet-anna") == Result.RATE_LIMITED;
        assert l.login("2001:db8:1:3::1", "anna", "richtig", "geraet-anna") == Result.OK;

        // Eigenes Limit für "aktuelles Passwort": trennt Konto-Seite und Login.
        for (int i = 0; i < 5; i++) assert l.verifyOwnPassword("u1", "falsch") == Result.BAD_CREDENTIALS;
        assert l.verifyOwnPassword("u1", "richtig") == Result.RATE_LIMITED;
        assert l.login(ip.get(), "anna", "richtig", null) == Result.OK : "own:-Limit sperrt den Login nicht";

        // Parallel: 20 gleichzeitige Fehlversuche erreichen höchstens 5-mal den Hash.
        now.addAndGet(15 * 60_000);
        long hashesBefore = l.hasher.calls.get();
        var results = new ConcurrentLinkedQueue<Result>();
        var start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(20)) {
            for (int i = 0; i < 20; i++) {
                String addr = "192.168.0." + (i + 1);
                pool.submit(() -> { start.await(); results.add(l.login(addr, "anna", "falsch", null)); return null; });
            }
            start.countDown();
        }
        long bad = results.stream().filter(r -> r == Result.BAD_CREDENTIALS).count();
        long limited = results.stream().filter(r -> r == Result.RATE_LIMITED).count();
        assert bad == 5 && limited == 15 : "parallel: " + bad + " x 401, " + limited + " x 429";
        assert l.hasher.calls.get() - hashesBefore == 5;

        // Überlast: kein freier Hash-Platz binnen 250 ms -> 503, und der Versuch zählt nicht.
        now.addAndGet(15 * 60_000);
        l.hasher.permits.acquire(4);
        try {
            assert l.login(ip.get(), "anna", "richtig", null) == Result.OVERLOADED;
        } finally {
            l.hasher.permits.release(4);
        }
        assert l.accountLimit.count("u1") == 0 : "503 ist kein Fehlversuch";
        System.out.println("ok");
    }
}

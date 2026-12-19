/*
 * Gelesen, Tippen, Online im Chat: nur gegenseitig sichtbar, ohne Orakel und ohne Spam
 * Wozu:      Drei Live-Signale zwischen zwei verbundenen Nutzern, jedes mit eigenem Schalter in den Einstellungen.
 *            "Auge um Auge": Gelesen-Marken und Online-Status sieht nur, wer sie selbst zeigt (mine && theirs).
 *            Tippen hängt nur am Schalter des Absenders (es verrät nichts über den Empfänger).
 * Ablauf:    Gelesen (read):
 *            1. Verbunden? Sonst Fehler. Eigene Marke VORHER lesen, mark_read aufrufen, NACHHER lesen.
 *               mark_read rückt nur vor (UUIDv7 = zeitlich sortierbar) und meldet "Unterhaltung getroffen" auch
 *               dann, wenn nichts weiterrückt. Nur bei echtem Fortschritt und mine && theirs wird gesendet.
 *            2. Beim Laden des Verlaufs dieselbe Regel: die Marke der Gegenseite nur bei mine && theirs.
 *            Tippen (typing):
 *            3. Vorprüfung ohne Verbrauch: läuft das 2-s-Fenster des Absenders noch, sofort verwerfen (keine DB).
 *            4. DB: verbunden und eigener Tipp-Schalter an? Erst dann das Fenster verbrauchen und senden. Ein
 *               abgelehntes Signal (fremder Empfänger, Schalter aus) verbraucht das Fenster nicht.
 *            Online (ping/presence):
 *            5. ping merkt den Nutzer 70 s als online (nur im Speicher, pro Instanz).
 *            6. presence(ids): höchstens 100 Ids; zu häufig gefragt (1 pro 3 s) → still leere Liste statt Fehler.
 *               Der Client kann "gedrosselt" nicht von "niemand online" unterscheiden, Dauerabfragen bringen nichts.
 *            7. Eigener Online-Schalter aus → leer. Sonst nur Ids, die online, verbunden und selbst sichtbar sind.
 * Fallstricke: - UUIDs vergleichen: Postgres sortiert uuid bytweise (vorzeichenlos), UUID.compareTo in Java mit
 *              Vorzeichen. Für v7 geht es zufällig gut, sicher ist Long.compareUnsigned (siehe newer()).
 *              - Die Maps hier wachsen ohne sweep(); produktiv z. B. Caffeine mit maximumSize und expireAfterWrite
 *              (so in yb-java). Mehrere Instanzen: Presence gilt pro Instanz, sonst Redis o. Ä.
 * Herkunft:  YourBrand.Java: mod-chat/src/main/java/yb/mod/chat/ChatLive.java (read, typing, presence, own/peer Flags),
 *            ChatPresence.java (TTL 70 s, Fenster 2 s/3 s), ChatRoutes.java (Lesemarke beim Laden),
 *            src/main/resources/db/chat/001.sql (conversations, mark_read), 003.sql (peer_flags).
 *            JDK statt Caffeine/Javalin/Jackson, Datenbank als Attrappe im Speicher; das SQL zu mark_read liegt
 *            daneben in gelesen-tippen-online-gegenseitig.sql (mit Demo).
 * Nachbarn:  backend/echtzeit/websocket-nachricht-pro-empfaenger-schwaerzen (pro Empfänger zuschneiden).
 * Braucht:   JDK 21+, sonst nichts
 * Starten:   java -ea ReadTypingPresence.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ReadTypingPresence.java (JDK 25)
 */
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

public final class ReadTypingPresence {

    record Flags(boolean readReceipts, boolean typing, boolean online) {
        static final Flags ALL_ON = new Flags(true, true, true);
    }

    // ---- Presence und Fenster im Speicher (statt Caffeine) ------------------------------------------------

    static final class Presence {
        static final long TTL_MS = 70_000, TYPING_GAP_MS = 2_000, PRESENCE_GAP_MS = 3_000;
        final Map<UUID, Long> online = new ConcurrentHashMap<>(), typing = new ConcurrentHashMap<>(),
                asked = new ConcurrentHashMap<>();
        final LongSupplier now;

        Presence(LongSupplier now) { this.now = now; }

        /** Atomar: true und Fenster setzen, wenn keins läuft; sonst false und nichts ändern. */
        private boolean take(Map<UUID, Long> m, UUID u, long gap) {
            long t = now.getAsLong();
            boolean[] ok = {false};
            m.compute(u, (k, until) -> {
                if (until != null && until > t) return until;
                ok[0] = true;
                return t + gap;
            });
            return ok[0];
        }

        private boolean running(Map<UUID, Long> m, UUID u) {
            Long until = m.get(u);
            return until != null && until > now.getAsLong();
        }

        void ping(UUID u) { online.put(u, now.getAsLong() + TTL_MS); }
        boolean isOnline(UUID u) { return running(online, u); }
        boolean typingBlocked(UUID u) { return running(typing, u); }        // Vorprüfung, verbraucht nichts
        boolean allowTyping(UUID u) { return take(typing, u, TYPING_GAP_MS); }
        boolean allowPresence(UUID u) { return take(asked, u, PRESENCE_GAP_MS); }

        /** Abgelaufene Einträge entfernen (z. B. jede Minute per ScheduledExecutorService). */
        void sweep() {
            long t = now.getAsLong();
            for (var m : List.of(online, typing, asked)) m.values().removeIf(until -> until <= t);
        }
    }

    // ---- Datenbank-Attrappe (siehe .sql für die echte mark_read) --------------------------------------------

    static final class FakeDb {
        record Pair(UUID a, UUID b) {
            static Pair of(UUID x, UUID y) { return newer(y, x) ? new Pair(x, y) : new Pair(y, x); }  // a < b
        }
        final Set<Pair> connected = new HashSet<>();                 // angenommen, kein Block
        final Map<Pair, Set<UUID>> messages = new HashMap<>();
        final Map<Pair, UUID[]> marks = new HashMap<>();             // [a_read_upto, b_read_upto]
        final Map<UUID, Flags> settings = new HashMap<>();

        boolean connected(UUID me, UUID other) { return connected.contains(Pair.of(me, other)); }
        Flags flags(UUID u) { return settings.getOrDefault(u, Flags.ALL_ON); }

        UUID mark(UUID me, UUID other) {
            Pair p = Pair.of(me, other);
            UUID[] m = marks.get(p);
            return m == null ? null : m[p.a().equals(me) ? 0 : 1];
        }

        /** Wie chat.mark_read: true, wenn die Unterhaltung getroffen wurde, auch ohne Fortschritt. */
        boolean markRead(UUID me, UUID other, UUID upto) {
            Pair p = Pair.of(me, other);
            if (!marks.containsKey(p) || !messages.getOrDefault(p, Set.of()).contains(upto)) return false;
            UUID[] m = marks.get(p);
            int i = p.a().equals(me) ? 0 : 1;
            if (m[i] == null || newer(upto, m[i])) m[i] = upto;
            return true;
        }
    }

    /** a > b wie in Postgres: vorzeichenlos, erst die oberen, dann die unteren 64 Bit. */
    static boolean newer(UUID a, UUID b) {
        int c = Long.compareUnsigned(a.getMostSignificantBits(), b.getMostSignificantBits());
        if (c == 0) c = Long.compareUnsigned(a.getLeastSignificantBits(), b.getLeastSignificantBits());
        return c > 0;
    }

    // ---- Die drei Signale -------------------------------------------------------------------------------------

    final FakeDb db;
    final Presence presence;
    final List<String> sent = new ArrayList<>();   // statt WebSocket: "an|typ|daten"

    ReadTypingPresence(FakeDb db, Presence presence) { this.db = db; this.presence = presence; }

    void read(UUID me, UUID other, UUID upto) {
        if (other.equals(me) || !db.connected(me, other)) throw new SecurityException("chat.not_connected");
        UUID before = db.mark(me, other);
        db.markRead(me, other, upto);                                   // "getroffen" sagt nichts über Fortschritt
        if (Objects.equals(before, db.mark(me, other))) return;
        if (db.flags(me).readReceipts() && db.flags(other).readReceipts()) {
            sent.add(other + "|chat.read|" + me + ">" + upto);
        }
    }

    /** Lesemarke der Gegenseite für die Verlaufsansicht, sonst null. */
    UUID theirMarkForView(UUID me, UUID other) {
        if (!db.connected(me, other)) return null;
        return db.flags(me).readReceipts() && db.flags(other).readReceipts() ? db.mark(other, me) : null;
    }

    void typing(UUID me, UUID to) {
        if (to.equals(me) || presence.typingBlocked(me)) return;       // ohne DB verwerfen
        boolean ok = db.connected(me, to) && db.flags(me).typing();
        if (ok && presence.allowTyping(me)) sent.add(to + "|chat.typing|" + me);
    }

    List<UUID> presence(UUID me, List<UUID> ids) {
        if (ids.size() > 100) throw new IllegalArgumentException("chat.invalid");
        if (!presence.allowPresence(me)) return List.of();             // gedrosselt: still leer
        if (!db.flags(me).online()) return List.of();
        return new LinkedHashSet<>(ids).stream()
                .filter(id -> !id.equals(me) && presence.isOnline(id) && db.connected(me, id) && db.flags(id).online())
                .toList();
    }

    // ---- Demo ---------------------------------------------------------------------------------------------

    static UUID uuid7(long ms, int seq) {
        return new UUID((ms << 16) | 0x7000L | seq, 0x8000000000000000L | new Random(seq).nextLong() >>> 2);
    }

    public static void main(String[] args) {
        long[] clock = {1_700_000_000_000L};
        var db = new FakeDb();
        var live = new ReadTypingPresence(db, new Presence(() -> clock[0]));
        UUID ana = UUID.randomUUID(), ben = UUID.randomUUID(), eve = UUID.randomUUID();
        var p = FakeDb.Pair.of(ana, ben);
        db.connected.add(p);
        db.marks.put(p, new UUID[2]);
        UUID m1 = uuid7(clock[0], 1), m2 = uuid7(clock[0] + 5, 2);
        db.messages.put(p, Set.of(m1, m2));

        // Gelesen: senden nur bei Fortschritt
        live.read(ben, ana, m2);
        assert live.sent.equals(List.of(ana + "|chat.read|" + ben + ">" + m2));
        live.read(ben, ana, m2);
        live.read(ben, ana, m1);                                         // älter: Marke bleibt, nichts gesendet
        assert live.sent.size() == 1 && db.mark(ben, ana).equals(m2);
        assert db.markRead(ben, ana, m1) : "mark_read meldet 'getroffen' auch ohne Fortschritt";
        assert live.theirMarkForView(ana, ben).equals(m2);
        // Ana schaltet Gelesen aus: sie sieht Bens Marke nicht mehr, Ben bekommt keine von ihr
        db.settings.put(ana, new Flags(false, true, true));
        assert live.theirMarkForView(ana, ben) == null;
        live.sent.clear();
        live.read(ana, ben, m1);
        assert live.sent.isEmpty() && db.mark(ana, ben).equals(m1) : "Marke rückt vor, gesendet wird nicht";
        try { live.read(eve, ana, m1); throw new AssertionError(); } catch (SecurityException expected) { }

        // Tippen: abgelehntes Signal verbraucht das Fenster nicht
        live.typing(ana, eve);                                           // nicht verbunden
        live.typing(ana, ben);
        live.typing(ana, ben);                                           // innerhalb von 2 s: verworfen
        assert live.sent.equals(List.of(ben + "|chat.typing|" + ana));
        clock[0] += 2_000;
        live.typing(ana, ben);
        assert live.sent.size() == 2;
        db.settings.put(ben, new Flags(true, false, true));              // Bens Tipp-Schalter aus
        clock[0] += 2_000;
        live.typing(ben, ana);
        assert live.sent.size() == 2 : "Tippen hängt am Schalter des Absenders";

        // Online: gegenseitig, gedrosselt still leer, TTL 70 s
        live.presence.ping(ana);
        live.presence.ping(eve);
        assert live.presence(ben, List.of(ana, eve, ben)).equals(List.of(ana)) : "eve nicht verbunden, ben selbst nicht";
        assert live.presence(ben, List.of(ana)).isEmpty() : "zweite Abfrage innerhalb 3 s: leer statt Fehler";
        clock[0] += 3_000;
        db.settings.put(ben, new Flags(true, false, false));             // Ben zeigt sich nicht → sieht niemanden
        assert live.presence(ben, List.of(ana)).isEmpty();
        db.settings.put(ben, Flags.ALL_ON);
        clock[0] += 3_000;
        assert live.presence(ben, List.of(ana)).equals(List.of(ana));
        clock[0] += 70_000;
        live.presence.sweep();
        assert live.presence.online.isEmpty() && !live.presence.isOnline(ana) : "nach 70 s ohne ping offline";

        // UUID-Vergleich: Java compareTo mit Vorzeichen widerspricht Postgres bei gesetztem Höchstbit
        UUID low = new UUID(1, 0), high = new UUID(-1, 0);               // high = ffffffff-… in Postgres größer
        assert newer(high, low) && high.compareTo(low) < 0;
        System.out.println("ReadTypingPresence: alle Prüfungen bestanden");
    }
}

/*
 * Verwaiste Dateien finden ohne Listing: Storage-Journal in der DB plus stündlicher Aufräum-Job
 *
 * Wozu:      Datei im Storage (Platte, S3) und Zeile in der DB lassen sich nicht in einer Transaktion ändern. Stürzt
 *            der Prozess zwischen put und Commit ab, oder scheitert das Löschen der Datei nach dem Löschen der Zeile,
 *            bleibt eine Datei ohne Zeile liegen. Ein Listing des Buckets bräuchte der Storage-Port nicht zu können:
 *            das Journal sagt, welche Schlüssel noch nicht sicher in einer Zeile stehen.
 * Ablauf:    Hochladen: 1. tx: Schlüssel ins Journal. 2. put (ohne tx). 3. tx: Zeile anlegen UND Journal-Eintrag
 *               entfernen, in derselben tx. Absturz dazwischen → Datei + Eintrag, keine Zeile = Waise.
 *            Löschen: 1. tx: Zeile löschen UND Schlüssel ins Journal. 2. Datei löschen (ohne tx). 3. tx: Eintrag weg.
 *               Umgekehrt (erst Datei) gäbe es bei einem Fehler eine Zeile ohne Datei.
 *            Aufräumen (stündlich): Einträge älter als 1 Tag, sortiert nach (Fehlversuche, Alter), höchstens batch.
 *               Steht der Schlüssel in einer Zeile → nur den Eintrag löschen; sonst Datei löschen, dann Eintrag.
 *               Scheitert das Löschen → attempts + 1; ab 10 bleibt der Eintrag liegen (WARN), damit dauerhaft kaputte
 *               Einträge die gesunden nicht verdrängen.
 *            Nie Storage-I/O in einer tx: eine langsame Platte oder S3 hielte sonst eine DB-Verbindung fest.
 *            Die Demo erzwingt das (Storage wirft, wenn gerade eine tx offen ist).
 * Herkunft:  YourBrand.Java: mod-media/src/main/java/yb/mod/media/MediaJournal.java, MediaCleanup.java, MediaUploads.java,
 *            MediaServing.java, mod-media/src/main/resources/db/media/004.sql,
 *            docs/decisions.md („media Aufräumen: Journal statt Listing“)
 * Braucht:   nichts (Demo in-memory: Maps als DB, Set als Storage). Tabelle und Abfragen für Postgres:
 *            verwaiste-dateien-per-storage-journal.sql daneben.
 * Starten:   java -ea StorageJournal.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea StorageJournal.java (OpenJDK 25)
 *
 * Grenzen:
 * - Die Ein-Tages-Grenze setzt voraus, dass kein Upload (inkl. Nachbearbeitung) länger dauert. Sonst könnte das
 *   Aufräumen eine Datei löschen, deren Zeile gleich noch kommt.
 * - Schlüssel dürfen nie wiederverwendet werden (UUID im Schlüssel), sonst kann zwischen "nicht in Benutzung" und dem
 *   Löschen eine neue Zeile mit demselben Schlüssel entstehen.
 * - Ein zusätzlicher kurzer INSERT pro Upload ist der Preis.
 */
import java.util.*;
import java.util.function.Function;

public final class StorageJournal {

    static final long DAY = 24 * 3600_000L;
    static final int MAX_ATTEMPTS = 10, BATCH = 500;
    static long now = 0; // Uhr der Demo (ms)

    /** Simulierter Absturz: kein catch/finally räumt danach auf (Error statt RuntimeException). */
    static final class Crash extends Error { Crash(String w) { super(w); } }
    enum CrashAt { NONE, AFTER_PUT, BEFORE_COMMIT, AFTER_ROW_DELETE }
    static CrashAt crashAt = CrashAt.NONE;

    record Entry(long createdAt, int attempts) { }

    /** "DB": Zeilen (id → Schlüssel) und Journal. tx arbeitet auf einer Kopie und übernimmt sie nur beim Commit. */
    static final class Db {
        Map<String, String> files = new HashMap<>();
        Map<String, Entry> journal = new HashMap<>();
        boolean inTx;

        <T> T tx(Function<Db, T> work) {
            Db copy = new Db();
            copy.files = new HashMap<>(files);
            copy.journal = new HashMap<>(journal);
            inTx = true;
            try {
                T result = work.apply(copy);
                files = copy.files;        // Commit
                journal = copy.journal;
                return result;
            } finally {
                inTx = false;              // Ausnahme oder Crash = Rollback
            }
        }
    }

    static final class Storage {
        final Set<String> keys = new HashSet<>();
        final Db db;
        boolean failDelete;
        Storage(Db db) { this.db = db; }

        void put(String key) { noTx(); keys.add(key); }
        void delete(String key) { noTx(); if (failDelete) throw new IllegalStateException("Storage nicht erreichbar"); keys.remove(key); }
        private void noTx() { if (db.inTx) throw new IllegalStateException("Storage-I/O in einer tx"); }
    }

    final Db db = new Db();
    final Storage storage = new Storage(db);
    final List<String> warnings = new ArrayList<>();

    String upload(String id) {
        String key = "media/" + id + "-" + UUID.randomUUID(); // nie wiederverwendet
        db.tx(t -> t.journal.putIfAbsent(key, new Entry(now, 0)));
        storage.put(key);
        if (crashAt == CrashAt.AFTER_PUT) throw new Crash("nach put");
        try {
            db.tx(t -> {
                t.files.put(id, key);
                t.journal.remove(key);     // dieselbe tx wie die Zeile
                if (crashAt == CrashAt.BEFORE_COMMIT) throw new Crash("vor Commit");
                return null;
            });
        } catch (RuntimeException e) {     // normaler Fehler (z. B. Budget): Datei gleich wieder weg
            try { storage.delete(key); db.tx(t -> t.journal.remove(key)); }
            catch (RuntimeException ignored) { /* bleibt als Waise im Journal */ }
            throw e;
        }
        return key;
    }

    void delete(String id) {
        String key = db.tx(t -> {
            String k = t.files.remove(id);
            if (k != null) t.journal.putIfAbsent(k, new Entry(now, 0)); // dieselbe tx wie das Löschen der Zeile
            return k;
        });
        if (key == null) return;
        if (crashAt == CrashAt.AFTER_ROW_DELETE) throw new Crash("nach Zeile");
        try {
            storage.delete(key);
            db.tx(t -> t.journal.remove(key));
        } catch (RuntimeException e) {
            warnings.add("Datei nach dem Löschen der Zeile nicht entfernt"); // Aufräumen holt es nach
        }
    }

    /** Der stündliche Job. Selbst ohne tx; jede DB-Arbeit in einer kurzen eigenen tx. */
    void cleanup() {
        List<String> old = db.tx(t -> {
            long gaveUp = t.journal.values().stream().filter(e -> e.attempts() >= MAX_ATTEMPTS).count();
            if (gaveUp > 0) warnings.add(gaveUp + " Journal-Einträge nach " + MAX_ATTEMPTS + " Versuchen aufgegeben");
            return t.journal.entrySet().stream()
                    .filter(e -> e.getValue().createdAt() < now - DAY && e.getValue().attempts() < MAX_ATTEMPTS)
                    .sorted(Comparator.comparingInt((Map.Entry<String, Entry> e) -> e.getValue().attempts())
                            .thenComparingLong(e -> e.getValue().createdAt()))
                    .limit(BATCH).map(Map.Entry::getKey).toList();
        });
        for (String k : old) {
            boolean inUse = db.tx(t -> t.files.containsValue(k));
            if (inUse) { db.tx(t -> t.journal.remove(k)); continue; }
            try {
                storage.delete(k);
            } catch (RuntimeException e) {
                db.tx(t -> t.journal.computeIfPresent(k, (key, v) -> new Entry(v.createdAt(), v.attempts() + 1)));
                continue;
            }
            db.tx(t -> t.journal.remove(k));
        }
    }

    // ---------------------------------------------------------------- Demo

    static void crash(Runnable r) {
        try { r.run(); } catch (Crash c) { crashAt = CrashAt.NONE; return; }
        throw new AssertionError("kein Absturz");
    }

    public static void main(String[] args) {
        StorageJournal s = new StorageJournal();

        String ok = s.upload("a");                               // Normalfall: Zeile + Datei, Journal leer
        assert s.db.files.get("a").equals(ok) && s.storage.keys.contains(ok) && s.db.journal.isEmpty();

        crashAt = CrashAt.AFTER_PUT;     crash(() -> s.upload("b"));     // Datei ohne Zeile
        crashAt = CrashAt.BEFORE_COMMIT; crash(() -> s.upload("c"));     // tx zurückgerollt: ebenso
        crashAt = CrashAt.AFTER_ROW_DELETE; crash(() -> s.delete("a"));  // Zeile weg, Datei noch da
        assert s.db.files.isEmpty() && s.storage.keys.size() == 3 && s.db.journal.size() == 3;

        s.cleanup();                                             // jünger als 1 Tag: nichts anfassen
        assert s.storage.keys.size() == 3;
        now += DAY + 1;
        s.cleanup();
        assert s.storage.keys.isEmpty() && s.db.journal.isEmpty() : "alle drei Waisen weg";

        // Eintrag, dessen Schlüssel in einer Zeile steht: nur der Eintrag geht, die Datei bleibt.
        String live = s.upload("d");
        s.db.journal.put(live, new Entry(0, 0));
        s.cleanup();
        assert s.storage.keys.contains(live) && s.db.journal.isEmpty();

        // Löschen scheitert dauerhaft: nach 10 Versuchen liegen lassen + WARN; ein gesunder Eintrag kommt trotzdem dran.
        s.storage.failDelete = true;
        s.delete("d");
        assert !s.db.files.containsKey("d") && s.db.journal.containsKey(live);
        now += DAY + 1;
        for (int i = 0; i < 12; i++) s.cleanup();
        assert s.db.journal.get(live).attempts() == MAX_ATTEMPTS && s.warnings.stream().anyMatch(w -> w.contains("aufgegeben"));
        s.storage.failDelete = false;
        crashAt = CrashAt.AFTER_PUT; crash(() -> s.upload("e"));
        String fresh = s.storage.keys.stream().filter(k -> !k.equals(live)).findFirst().orElseThrow();
        now += DAY + 1;
        s.cleanup();
        assert !s.storage.keys.contains(fresh) && s.storage.keys.contains(live) : "kaputter Eintrag bleibt, gesunder geht";

        // Storage-I/O in einer tx ist verboten.
        try { s.db.tx(t -> { s.storage.put("media/x"); return null; }); throw new AssertionError(); }
        catch (IllegalStateException expected) { }
        System.out.println("ok");
    }
}

/*
 * Threads ohne Locks: eigener Kontext pro Thread, zwei Atomics, Auswertung nach join
 * Wozu:      Mehrere Threads erledigen dieselbe Art Arbeit und sollen sich nicht ausbremsen. Statt gemeinsame
 *            Daten mit synchronized zu schützen, bekommt jeder Thread alles, was er anfasst, für sich allein.
 *            Geteilt wird nur, was in ein einzelnes Atomic passt.
 * Ablauf:    1. main legt pro Thread einen WorkerContext an: Nummer, eigene Liste für Messwerte.
 *            2. Geteilt sind genau zwei Atomics: Stopp-Flag und Zähler fertiger Aufträge.
 *            3. Jeder Thread arbeitet nur auf seinem Kontext.
 *            4. main zeigt währenddessen den Fortschritt (liest nur die Atomics).
 *            5. Erst nach join() liest main die Messwerte aller Kontexte und wertet aus.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/main.cpp, engine/cpp/src/worker.hpp (dort C++ mit std::thread)
 * Braucht:   nichts (geprüft mit dem installierten JDK, Einzeldatei-Start)
 * Starten:   java ThreadsWithoutLocks.java
 * Geprüft:   ja, am 2026-11-15 mit java ThreadsWithoutLocks.java
 */
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

public class ThreadsWithoutLocks {

    // Der gesamte geteilte Zustand. Sobald zwei Werte ZUSAMMEN stimmen müssen (Summe und Anzahl für einen
    // Mittelwert), reichen einzelne Atomics nicht mehr: dann pro Thread sammeln und nach join zusammenzählen.
    static final AtomicBoolean stop = new AtomicBoolean(false);
    static final AtomicLong totalDone = new AtomicLong();

    record Config(int threads, int jobsPerThread) {}  // unveränderlich, darf von allen gelesen werden

    record Sample(int status, long durationNanos) {}

    /** Alles, was nur einem Thread gehört. main liest samples erst nach join(). */
    static final class WorkerContext {
        final int index;
        final Config config;
        final List<Sample> samples = new ArrayList<>();  // bewusst KEINE synchronisierte Liste: nur ein Thread schreibt

        WorkerContext(int index, Config config) {
            this.index = index;
            this.config = config;
        }
    }

    static void workerLoop(WorkerContext ctx) {
        for (int i = 0; i < ctx.config.jobsPerThread() && !stop.get(); i++) {
            long begin = System.nanoTime();
            Thread.onSpinWait();  // steht für die eigentliche Arbeit
            ctx.samples.add(new Sample(200, System.nanoTime() - begin));
            // Ein gewöhnliches long++ ist lesen, erhöhen, schreiben: zwei Threads dazwischen verlieren einen
            // Zählschritt. incrementAndGet macht es in einem Schritt.
            totalDone.incrementAndGet();
        }
    }

    public static void main(String[] args) throws InterruptedException {
        Config config = new Config(4, 50);

        // Javas Gegenstück zum SIGINT-Handler. Der Hook läuft bei Strg+C in einem eigenen Thread; er setzt
        // nur das Flag. Achtung: sobald alle Hooks fertig sind, endet die JVM. Wer die Auswertung noch
        // sehen will, muss im Hook auf den Hauptthread warten (mainThread.join()).
        Runtime.getRuntime().addShutdownHook(new Thread(() -> stop.set(true)));

        List<WorkerContext> workers = new ArrayList<>();
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < config.threads(); i++) {
            WorkerContext ctx = new WorkerContext(i, config);
            workers.add(ctx);
            threads.add(new Thread(() -> workerLoop(ctx), "worker-" + i));
        }
        threads.forEach(Thread::start);

        // Fortschritt: main liest nur die Atomics, nie die samples.
        while (threads.stream().anyMatch(Thread::isAlive)) {
            Thread.sleep(5);
            System.out.println(totalDone.get() + " fertig");
        }
        // join() ist hier mehr als Warten: es garantiert auch, dass main alles SIEHT, was der Thread
        // geschrieben hat (happens-before). Ohne join dürfte main veraltete Listen lesen.
        for (Thread thread : threads) thread.join();

        List<Sample> all = new ArrayList<>();
        for (WorkerContext ctx : workers) all.addAll(ctx.samples);

        // ---- Prüfung (ohne -ea, deshalb eigene Methode statt assert) ----
        long expected = (long) config.threads() * config.jobsPerThread();
        check(all.size() == expected);
        check(totalDone.get() == expected);  // kein Zählschritt ging verloren
        check(workers.stream().allMatch(w -> w.samples.size() == config.jobsPerThread()));
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

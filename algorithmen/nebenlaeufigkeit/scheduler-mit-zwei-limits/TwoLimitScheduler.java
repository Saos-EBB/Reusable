/*
 * Ein Scheduler für zwei gekoppelte Limits ohne Verhungern
 * Wozu:      Aufgaben laufen parallel, aber höchstens N insgesamt UND höchstens M von einer teuren Sorte
 *            (hier: "browser"). Zwei getrennte Semaphoren hintereinander lösen das nicht: eine Aufgabe hält
 *            dann den knappen Browser-Platz, während sie auf einen Gesamt-Platz wartet, und sperrt damit
 *            andere aus, die sofort laufen könnten.
 * Ablauf:    1. Alle Aufgaben starten sofort, jede ruft zuerst acquire(isBrowser).
 *            2. acquire prüft unter einem Monitor BEIDE Limits und belegt nur, wenn beide frei sind.
 *            3. Geht es nicht: wait() in einer while-Schleife.
 *            4. release (immer im finally) gibt frei und weckt mit notifyAll alle Wartenden.
 *            5. Jedes Future wird einzeln abgeholt; ein Fehler stoppt die anderen nicht.
 *            6. Erst danach wird der Reihe nach dedupliziert.
 * Herkunft:  eigenes Projekt (privat): lib/scrape-runner.ts; eigenes Projekt (privat)/tools/scrape-to-mail: lib/scrape-runner.ts
 *            (dort TypeScript mit Promises)
 * Braucht:   Java 21 oder neuer (virtuelle Threads), sonst nichts
 * Starten:   java TwoLimitScheduler.java
 * Geprüft:   ja, am 2026-11-15 mit java TwoLimitScheduler.java
 */
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

public class TwoLimitScheduler {
    private final int maxConcurrent;
    private final int maxBrowsers;
    private int active;
    private int activeBrowsers;

    public TwoLimitScheduler(int maxConcurrent, int maxBrowsers) {
        this.maxConcurrent = maxConcurrent;
        this.maxBrowsers = maxBrowsers;
    }

    /** Prüfen und Belegen stehen im selben synchronized-Block: kein anderer Thread kommt dazwischen. */
    public synchronized void acquire(boolean isBrowser) throws InterruptedException {
        // while, nicht if: notifyAll weckt alle, und bis dieser Thread den Monitor hat, kann ein anderer den
        // Platz genommen haben. Außerdem darf wait() laut Spezifikation auch grundlos zurückkehren.
        while (active >= maxConcurrent || (isBrowser && activeBrowsers >= maxBrowsers)) {
            wait();
        }
        active++;
        if (isBrowser) activeBrowsers++;
    }

    public synchronized void release(boolean isBrowser) {
        active--;
        if (isBrowser) activeBrowsers--;
        // notifyAll, nicht notify: notify weckt irgendeinen. Ist das ein Browser-Auftrag, der wegen des
        // Browser-Limits nicht darf, legt er sich wieder hin, und der freie Platz bleibt ungenutzt.
        notifyAll();
    }

    record Task<T>(String name, boolean isBrowser, Callable<T> work) {}

    /** Ergebnis je Aufgabe: Wert oder Fehler. Entspricht Promise.allSettled. */
    record Outcome<T>(String name, T value, Throwable error) {}

    static <T> List<Outcome<T>> runAll(List<Task<T>> tasks, int maxConcurrent, int maxBrowsers) throws InterruptedException {
        TwoLimitScheduler scheduler = new TwoLimitScheduler(maxConcurrent, maxBrowsers);
        // Ein virtueller Thread pro Aufgabe: Warten in acquire kostet keinen Betriebssystem-Thread. Ein fester
        // Pool wäre hier falsch, er wäre selbst ein drittes, verstecktes Limit.
        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<T>> futures = new ArrayList<>();
            for (Task<T> task : tasks) {
                futures.add(executor.submit(() -> {
                    scheduler.acquire(task.isBrowser());
                    try {
                        return task.work().call();
                    } finally {
                        scheduler.release(task.isBrowser());  // ohne finally bleibt der Platz nach einem Fehler belegt
                    }
                }));
            }
            List<Outcome<T>> outcomes = new ArrayList<>();
            for (int i = 0; i < tasks.size(); i++) {
                // Jedes get() für sich abfangen. invokeAll + ein gemeinsames try würde beim ersten Fehler
                // die Ergebnisse der übrigen verlieren.
                try {
                    outcomes.add(new Outcome<>(tasks.get(i).name(), futures.get(i).get(), null));
                } catch (ExecutionException e) {
                    outcomes.add(new Outcome<>(tasks.get(i).name(), null, e.getCause()));
                }
            }
            return outcomes;
        }
    }

    // ---- Demo ----
    static final AtomicInteger running = new AtomicInteger();
    static final AtomicInteger runningBrowsers = new AtomicInteger();
    static final AtomicInteger peak = new AtomicInteger();
    static final AtomicInteger peakBrowsers = new AtomicInteger();

    static Task<List<String>> source(String name, boolean isBrowser, List<String> ids, boolean fail) {
        return new Task<>(name, isBrowser, () -> {
            peak.accumulateAndGet(running.incrementAndGet(), Math::max);
            if (isBrowser) peakBrowsers.accumulateAndGet(runningBrowsers.incrementAndGet(), Math::max);
            Thread.sleep(5);  // steht für die eigentliche Arbeit
            running.decrementAndGet();
            if (isBrowser) runningBrowsers.decrementAndGet();
            if (fail) throw new IllegalStateException(name + " nicht erreichbar");
            return ids;
        });
    }

    public static void main(String[] args) throws InterruptedException {
        List<Task<List<String>>> tasks = List.of(
            source("browser-a", true, List.of("1", "2"), false),
            source("browser-b", true, List.of("2", "3"), false),
            source("http-a", false, List.of("3", "4"), false),
            source("http-b", false, List.of(), true),
            source("browser-c", true, List.of("5"), false),
            source("http-c", false, List.of("1"), false));

        List<Outcome<List<String>>> outcomes = runAll(tasks, 2, 1);

        check(peak.get() == 2);          // Gesamtlimit ausgenutzt, nie überschritten
        check(peakBrowsers.get() == 1);  // nie zwei Browser gleichzeitig
        check(outcomes.get(3).error() instanceof IllegalStateException);
        check(outcomes.stream().filter(o -> o.error() == null).count() == 5);

        // Zusammenführen erst NACH allen Ergebnissen und der Reihe nach: so gibt es kein Rennen zweier
        // Quellen um dieselbe ID, und die Map braucht keinen Schutz.
        Map<String, String> store = new LinkedHashMap<>();  // id -> Quelle
        for (Outcome<List<String>> outcome : outcomes) {
            if (outcome.error() != null) continue;
            for (String id : outcome.value()) store.putIfAbsent(id, outcome.name());
        }
        check(store.keySet().equals(java.util.Set.of("1", "2", "3", "4", "5")));
        check(store.get("1").equals("browser-a"));  // die erste Quelle in der Aufgabenliste gewinnt
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

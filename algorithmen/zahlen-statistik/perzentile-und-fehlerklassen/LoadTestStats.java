/*
 * Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (Java-Fassung)
 *
 * Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht, Abschlussbericht,
 *            Nachauswertung). Damit alle dieselben Zahlen zeigen, gibt es EINE festgelegte Rechenregel,
 *            die in jeder Sprache genau so umgesetzt wird.
 * Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
 *               (5xx und 0 = keine Verbindung/Timeout).
 *            2. Dauern aufsteigend sortieren.
 *            3. Perzentil p: Element bei Index n * p / 100 (ganzzahlig), geklemmt auf n - 1. Leere Liste -> 0.
 *            4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
 *            5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/aggregator.js, engine/cpp/src/summary.cpp, engine/login-capacity.sh
 * Braucht:   nichts (JDK 16+ wegen record; geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out LoadTestStats.java && java -cp /tmp/out LoadTestStats
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class LoadTestStats {

    /** Ein gemessener Request. status 0 = keine Antwort (curl schreibt dafür "000"). */
    record Sample(int status, long durationMs) {}

    enum StatusClass { SUCCESS, REJECTED, ERROR }

    record Summary(int n, int ok, int rejected, int errors, double errorRate, long avg, long p50, long p95, long max) {}

    /** 4xx ist bei einem Lasttest eine richtige Antwort eines gesunden Servers und kein Fehler. */
    static StatusClass classifyStatus(int status) {
        if (status >= 200 && status < 300) return StatusClass.SUCCESS;
        if (status >= 400 && status < 500) return StatusClass.REJECTED;
        return StatusClass.ERROR;
    }

    /**
     * Ganzzahlig rechnen (n * 95 / 100), nicht (int) (n * 0.95): Gleitkomma liegt bei manchen
     * Prozentwerten knapp daneben (100 * 0.57 = 56.99999999999999).
     */
    static long percentile(long[] sorted, int percent) {
        if (sorted.length == 0) return 0;
        return sorted[Math.min(sorted.length - 1, sorted.length * percent / 100)];
    }

    static Summary summarize(List<Sample> samples) {
        int ok = 0, rejected = 0, errors = 0;
        for (Sample sample : samples) {
            switch (classifyStatus(sample.status())) {
                case SUCCESS -> ok++;
                case REJECTED -> rejected++;
                case ERROR -> errors++;
            }
        }
        int n = samples.size();
        if (n == 0) return new Summary(0, 0, 0, 0, 0, 0, 0, 0, 0); // keine Division durch 0

        long[] durations = samples.stream().mapToLong(Sample::durationMs).sorted().toArray();
        long sum = 0;
        for (long d : durations) sum += d;
        // Ganzzahlig "halb aufrunden". Math.round(double) täte hier dasselbe, Math.rint oder
        // String.format("%.0f") dagegen nicht unbedingt; die Ganzzahl-Formel ist in jeder Sprache gleich.
        long avg = (2 * sum + n) / (2L * n);
        return new Summary(n, ok, rejected, errors, (double) errors / n, avg,
                percentile(durations, 50), percentile(durations, 95), durations[n - 1]);
    }

    /** Eine Zeile in festem Format: die Ausgaben aller Sprachfassungen lassen sich per diff vergleichen. */
    static String formatSummary(Summary s) {
        // Locale.ROOT: sonst schreibt Java auf einem deutschen System "15,0" statt "15.0".
        return String.format(Locale.ROOT, "n=%d ok=%d rejected=%d errors=%d error_rate=%s avg=%d p50=%d p95=%d max=%d",
                s.n(), s.ok(), s.rejected(), s.errors(), percentText(s.errors(), s.n()), s.avg(), s.p50(), s.p95(), s.max());
    }

    // Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle:
    // F1, %.1f und toFixed runden je Sprache verschieden (6.25 -> 6.3 oder 6.2), das macht die Zeilen unvergleichbar.
    static String percentText(long errors, long n) {
        long tenths = n == 0 ? 0 : (2 * errors * 1000 + n) / (2 * n);
        return (tenths / 10) + "." + (tenths % 10);
    }

    /** Dieselben 20 Messwerte wie in allen anderen Sprachfassungen. */
    static List<Sample> sampleRows() {
        List<Sample> rows = new ArrayList<>();
        for (int i = 1; i <= 20; i++) {
            int status = 200;
            if (i % 10 == 0) status = 500;
            else if (i == 7) status = 0;
            else if (i % 4 == 1) status = 404;
            rows.add(new Sample(status, (i * 7) % 20 + 1)); // 1..20 in gemischter Reihenfolge
        }
        return rows;
    }

    public static void main(String[] args) {
        String line = formatSummary(summarize(sampleRows()));
        System.out.println(line);
        check(line.equals("n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20"));
        check(formatSummary(summarize(List.of()))
                .equals("n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0"));
        check(percentText(1, 16).equals("6.3") && percentText(2, 3).equals("66.7")); // 6,25 % wie in allen Fassungen
        check(classifyStatus(302) == StatusClass.ERROR && classifyStatus(429) == StatusClass.REJECTED);
        check(percentile(new long[]{42}, 95) == 42);
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

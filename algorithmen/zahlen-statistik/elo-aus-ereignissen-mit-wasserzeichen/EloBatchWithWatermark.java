/*
 * Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (Java-Fassung, ohne Datenbank)
 *
 * Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick ändern, sondern alle paar Minuten in einem Lauf aus
 *            den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt sich, bis wohin
 *            schon gezählt wurde: nichts doppelt, nichts vergessen.
 * Ablauf:    1. Fenster (letzter Lauf, jetzt] bestimmen.
 *            2. Ereignisse im Fenster holen.
 *            3. Änderung je Spieler nach der Elo-Formel summieren, mit den Wertungen zu Beginn des Laufs.
 *            4. Gerundete Änderungen auf einmal anwenden (nie unter 0).
 *            5. Wasserzeichen auf "jetzt" setzen.
 * Herkunft:  eigenes Projekt (privat): backend/league/services.py (Python/Django-Original)
 * Braucht:   nichts (JDK 17+; geprüft mit OpenJDK 21). Rechenkern und Fensterlogik im Speicher; mit einer
 *            Datenbank gehören Schritt 1 bis 5 in EINE Transaktion mit gesperrter Wasserzeichen-Zeile
 *            (SELECT ... FOR UPDATE, in JPA: LockModeType.PESSIMISTIC_WRITE), siehe die .sql-Datei daneben.
 * Starten:   javac -d /tmp/out EloBatchWithWatermark.java && java -cp /tmp/out EloBatchWithWatermark
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class EloBatchWithWatermark {

    enum Kind { LIKE, SUPERLIKE, SKIP, WIN }

    /** Bei WIN ist giver der Verlierer und receiver der Gewinner; so passen alle Arten in eine Form. */
    record RatingEvent(Instant at, long giver, long receiver, Kind kind) {}

    record Config(double k, double kWin, Duration firstWindow) {}

    /** Erwartungswert des Empfängers gegen den Geber (0..1); gleiche Wertung -> 0.5. */
    static double expected(double giver, double receiver) {
        return 1 / (1 + Math.pow(10, (giver - receiver) / 400));
    }

    /**
     * Reine Funktion ohne Zustand. Gerechnet wird mit den Wertungen zu BEGINN des Laufs, deshalb ist die
     * Reihenfolge der Ereignisse egal (anders als beim klassischen Elo Spiel für Spiel).
     */
    static Map<Long, Double> computeDeltas(List<RatingEvent> events, Map<Long, Integer> rating, Config cfg) {
        Map<Long, Double> delta = new HashMap<>();
        for (RatingEvent ev : events) {
            Integer giver = rating.get(ev.giver());
            Integer receiver = rating.get(ev.receiver());
            if (giver == null || receiver == null) continue; // gelöschte Konten überspringen
            double e = expected(giver, receiver);
            switch (ev.kind()) {
                case SKIP -> delta.merge(ev.receiver(), -cfg.k() * e, Double::sum); // erwarteter Korb kostet wenig
                case WIN -> { // Nullsummenspiel: der Verlierer zahlt den Gewinn
                    double gain = cfg.kWin() * (1 - e);
                    delta.merge(ev.receiver(), gain, Double::sum);
                    delta.merge(ev.giver(), -gain, Double::sum);
                }
                case LIKE -> delta.merge(ev.receiver(), cfg.k() * (1 - e), Double::sum);
                case SUPERLIKE -> delta.merge(ev.receiver(), cfg.k() * (1 - e) * 2, Double::sum);
            }
        }
        return delta;
    }

    static class RatingJob {
        final Map<Long, Integer> ratings = new HashMap<>();
        final List<RatingEvent> events = new ArrayList<>();
        private Instant watermark; // "Ereignisse bis hierher sind gezählt"; null = noch nie gelaufen
        private final Config cfg;

        RatingJob(Config cfg) { this.cfg = cfg; }

        /**
         * Ein Lauf; gibt zurück, wie viele Wertungen sich geändert haben. synchronized ersetzt hier die
         * Zeilensperre der Datenbank: zwei Läufe dürfen nie dasselbe Fenster rechnen. Über mehrere
         * Prozesse hinweg hilft nur die Sperre in der Datenbank.
         */
        synchronized int run(Instant now) {
            Instant since = watermark != null ? watermark : now.minus(cfg.firstWindow());
            // Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
            if (!now.isAfter(since)) return 0;
            // Links offen, rechts geschlossen: ein Ereignis genau auf der Grenze gehört zu genau einem Lauf.
            List<RatingEvent> window = events.stream()
                    .filter(ev -> ev.at().isAfter(since) && !ev.at().isAfter(now))
                    .toList();

            int changed = 0;
            // computeDeltas ist fertig, bevor die erste Wertung geändert wird.
            for (Map.Entry<Long, Double> entry : computeDeltas(window, ratings, cfg).entrySet()) {
                long delta = Math.round(entry.getValue()); // erst summieren, dann einmal runden
                if (delta == 0) continue;
                ratings.merge(entry.getKey(), (int) delta, (old, d) -> Math.max(0, old + d));
                changed++;
            }
            // Erst nach dem erfolgreichen Anwenden weiterschieben (in der Datenbank: dieselbe Transaktion).
            watermark = now;
            return changed;
        }
    }

    public static void main(String[] args) {
        Instant t0 = Instant.parse("2026-01-01T12:00:00Z"); // feste Zeiten: die Demo rechnet immer gleich
        RatingJob job = new RatingJob(new Config(16, 24, Duration.ofMinutes(15)));
        for (long id = 1; id <= 6; id++) job.ratings.put(id, 1000);
        job.events.addAll(List.of(
                new RatingEvent(t0.minusSeconds(300), 2, 1, Kind.LIKE),
                new RatingEvent(t0.minusSeconds(240), 3, 4, Kind.SKIP),
                new RatingEvent(t0.minusSeconds(180), 4, 2, Kind.SUPERLIKE),
                new RatingEvent(t0.minusSeconds(120), 6, 5, Kind.WIN),     // 5 schlägt 6
                new RatingEvent(t0, 2, 3, Kind.LIKE),                      // genau auf der Grenze
                new RatingEvent(t0.plusSeconds(300), 1, 3, Kind.LIKE),     // gehört erst zum nächsten Lauf
                new RatingEvent(t0.minusSeconds(3600), 1, 6, Kind.LIKE))); // vor dem ersten Fenster: zählt nie

        check(expected(1000, 1000) == 0.5);
        check(16 * (1 - expected(1400, 1000)) > 16 * (1 - expected(600, 1000))); // Zuspruch von oben zählt mehr

        check(job.run(t0) == 6);
        check(List.of(1008, 1016, 1008, 992, 1012, 988).equals(
                List.of(job.ratings.get(1L), job.ratings.get(2L), job.ratings.get(3L),
                        job.ratings.get(4L), job.ratings.get(5L), job.ratings.get(6L))));
        check(job.run(t0) == 0);                    // leeres Fenster: nichts doppelt
        check(job.run(t0.plusSeconds(900)) == 1);   // nur das neue Ereignis
        check(job.run(t0.plusSeconds(300)) == 0);   // älterer Zeitpunkt: Wasserzeichen wandert nicht zurück
        check(job.ratings.get(3L) == 1016);

        // Zehn Körbe gegen eine Wertung von 3: rechnerisch -80, die Wertung bleibt bei 0 stehen.
        job.ratings.put(4L, 3);
        job.ratings.put(7L, 0);
        for (int i = 0; i < 10; i++) job.events.add(new RatingEvent(t0.plusSeconds(1200), 7, 4, Kind.SKIP));
        job.run(t0.plusSeconds(1800));
        check(job.ratings.get(4L) == 0);
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

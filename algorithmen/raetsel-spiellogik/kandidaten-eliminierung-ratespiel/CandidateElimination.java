/*
 * Suchraum einschränken über Abstands-Rückmeldung (Zahlenraten)
 *
 * Wozu:      Gesucht ist eine geheime Zahl von 0 bis 100. Auf einen Tipp gibt es nur die Auskunft,
 *            wie weit er daneben liegt (1-3, 4-10, 11-20 oder mehr als 20), nicht in welche
 *            Richtung. Trotzdem lässt sich daraus ableiten, welche Zahlen noch möglich sind.
 *            Dasselbe Prinzip steckt in jedem Löser, der mit unscharfen Hinweisen arbeitet:
 *            Kandidatenliste führen und nach jedem Hinweis alles streichen, was nicht dazu passt.
 * Ablauf:    1. Alle Zahlen sind Kandidaten.
 *            2. Tipp wählen: der erste Kandidat ab der Mitte zwischen kleinstem und größtem.
 *            3. Rückmeldung in einen Abstandsbereich [min, max] übersetzen.
 *            4. Streichen: was näher als min am Tipp liegt (innerer Ring) und was weiter als max
 *               entfernt ist (alles außerhalb des äußeren Rings).
 *            5. Wiederholen, bis der Abstand 0 ist.
 * Herkunft:  java-learning: first-steps-in-java/src/ZahlenRatenV2.java
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java CandidateElimination.java
 * Geprüft:   ja, am 2026-11-15 mit java CandidateElimination.java
 */
import java.util.ArrayList;
import java.util.List;

public class CandidateElimination {

    static final int MAX = 100;

    /** Abstandsbereich, den eine Rückmeldung zulässt. */
    record Band(int min, int max) {
        boolean isHit() { return max == 0; }
    }

    /** Die Auskunft des Spielleiters: nur die Abstandsklasse, keine Richtung. */
    static Band feedback(int guess, int secret) {
        int gap = Math.abs(guess - secret);
        if (gap == 0) return new Band(0, 0);
        if (gap <= 3) return new Band(1, 3);
        if (gap <= 10) return new Band(4, 10);
        if (gap <= 20) return new Band(11, 20);
        return new Band(21, MAX);
    }

    static List<Integer> allCandidates() {
        List<Integer> candidates = new ArrayList<>();
        for (int i = 0; i <= MAX; i++) candidates.add(i);
        return candidates;
    }

    /**
     * Streicht in einem Durchgang beide Bereiche: zu nah am Tipp und zu weit weg. Übrig bleiben
     * zwei Streifen links und rechts vom Tipp. Der Tipp selbst fällt immer heraus (Abstand 0 < min).
     *
     * removeIf mit Bedingung statt Schleifen über Zahlenbereiche: so braucht es kein Begrenzen auf
     * 0..100, und die Falle der Liste entfällt: list.remove(i) mit int entfernt das Element am
     * INDEX i, nur list.remove(Integer.valueOf(i)) entfernt den WERT i.
     */
    static void eliminate(List<Integer> candidates, int guess, Band band) {
        candidates.removeIf(c -> {
            int gap = Math.abs(c - guess);
            return gap < band.min() || gap > band.max();
        });
    }

    /**
     * Die Mitte zwischen kleinstem und größtem Kandidaten halbiert den Suchraum am ehesten. Die
     * Liste hat aber Lücken, die rechnerische Mitte ist oft gar kein Kandidat mehr. Deshalb den
     * ersten Kandidaten ab der Mitte nehmen (Liste ist aufsteigend sortiert).
     */
    static int nextGuess(List<Integer> candidates) {
        // Kann bei ehrlichen Rückmeldungen nicht passieren, bei widersprüchlichen schon.
        if (candidates.isEmpty()) throw new IllegalStateException("keine Kandidaten mehr: Rückmeldungen widersprechen sich");
        int middle = (candidates.get(0) + candidates.get(candidates.size() - 1)) / 2;
        for (int candidate : candidates) {
            if (candidate >= middle) return candidate;
        }
        return candidates.get(candidates.size() - 1);
    }

    /** Lässt den Computer allein raten und liefert die Zahl der Versuche. */
    static int solve(int secret) {
        List<Integer> candidates = allCandidates();
        for (int round = 1; ; round++) {
            int guess = nextGuess(candidates);
            Band band = feedback(guess, secret);
            if (band.isHit()) return round;
            eliminate(candidates, guess, band);
        }
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        // Tipp 50, Auskunft "4 bis 10 entfernt": es bleiben 40..46 und 54..60.
        List<Integer> candidates = allCandidates();
        eliminate(candidates, 50, new Band(4, 10));
        check(candidates.equals(List.of(40, 41, 42, 43, 44, 45, 46, 54, 55, 56, 57, 58, 59, 60)), "zwei Streifen");
        // Die rechnerische Mitte (40 + 60) / 2 = 50 ist gestrichen; nächster Kandidat darüber ist 54.
        check(nextGuess(candidates) == 54, "Mitte in der Lücke");

        // Am Rand gibt es nur einen Streifen: Tipp 2, "11 bis 20 entfernt" -> 13..22.
        candidates = allCandidates();
        eliminate(candidates, 2, new Band(11, 20));
        check(candidates.get(0) == 13 && candidates.size() == 10, "Rand");

        int worst = 0;
        for (int secret = 0; secret <= MAX; secret++) worst = Math.max(worst, solve(secret));
        System.out.println("jede Zahl gefunden, höchstens " + worst + " Versuche");
        check(worst <= 9, "Suchraum schrumpft schnell"); // statt bis zu 101 Versuchen beim Durchzählen
        System.out.println("ok");
    }
}

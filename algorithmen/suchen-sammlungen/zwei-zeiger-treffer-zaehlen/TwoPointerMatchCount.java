/*
 * Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern
 *
 * Wozu:      Zählen, wie viele Werte in zwei Feldern übereinstimmen (z. B. Lotto: Tipp gegen Ziehung),
 *            ohne jedes Element mit jedem zu vergleichen: O(n+m) statt O(n·m).
 * Ablauf:    1. Sicherstellen, dass BEIDE Felder aufsteigend sortiert sind.
 *            2. Je ein Zeiger (Index) am Anfang beider Felder.
 *            3. Werte gleich -> Treffer zählen, beide Zeiger weiter.
 *            4. Sonst nur den Zeiger mit dem kleineren Wert weiter (der kleinere Wert kann im anderen
 *               Feld nicht mehr vorkommen, weil dort ab jetzt nur Größeres steht).
 *            5. Ende, sobald ein Feld durchlaufen ist.
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (countEquals gegen countEqualsBetter)
 * Braucht:   nichts (geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out TwoPointerMatchCount.java && java -cp /tmp/out TwoPointerMatchCount
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.Arrays;
import java.util.Random;

public class TwoPointerMatchCount {

    /** Vorher: jedes mit jedem. Braucht keine Sortierung, kostet aber n·m Vergleiche. */
    static int countMatchesNaive(int[] a, int[] b) {
        int count = 0;
        for (int x : a) {
            for (int y : b) {
                if (x == y) count++;
            }
        }
        return count;
    }

    /**
     * Nachher: ein Durchlauf mit zwei Zeigern, höchstens n+m Schritte.
     * VORAUSSETZUNG: beide Felder aufsteigend sortiert. Ist eines unsortiert, kommt ohne jede
     * Fehlermeldung eine zu kleine Zahl heraus. Im Original wurde nur die Ziehung sortiert und die
     * Tipps aus der Datei als sortiert angenommen; im Zweifel vorher sortieren oder prüfen.
     */
    static int countMatchesSorted(int[] a, int[] b) {
        int count = 0;
        int i = 0, j = 0;
        while (i < a.length && j < b.length) {
            if (a[i] == b[j]) {
                count++;
                i++;
                j++;
            } else if (a[i] < b[j]) {
                i++;
            } else {
                j++;
            }
        }
        return count;
    }

    static boolean isSorted(int[] values) {
        for (int i = 1; i < values.length; i++) {
            if (values[i - 1] > values[i]) return false;
        }
        return true;
    }

    public static void main(String[] args) {
        int[] tip = {3, 11, 17, 24, 38, 45};
        int[] draw = {5, 11, 24, 30, 38, 41};
        check(countMatchesNaive(tip, draw) == 3);
        check(countMatchesSorted(tip, draw) == 3);
        check(countMatchesSorted(new int[0], draw) == 0);

        // Der Fallstrick: unsortierte Eingabe liefert still ein falsches Ergebnis.
        int[] unsortedTip = {45, 38, 24, 17, 11, 3};
        check(!isSorted(unsortedTip));
        check(countMatchesSorted(unsortedTip, draw) < 3);
        int[] repaired = unsortedTip.clone(); // Kopie sortieren, die Eingabe des Aufrufers bleibt, wie sie ist
        Arrays.sort(repaired);
        check(countMatchesSorted(repaired, draw) == 3);

        // Hinweis zu Duplikaten: Die beiden Fassungen zählen dann verschieden. {2,2} gegen {2,2}
        // ergibt naiv 4 (jedes Paar), mit zwei Zeigern 2 (jedes Element höchstens einmal verbraucht).
        check(countMatchesNaive(new int[]{2, 2}, new int[]{2, 2}) == 4);
        check(countMatchesSorted(new int[]{2, 2}, new int[]{2, 2}) == 2);

        // Aufwandsvergleich mit größeren Feldern (ohne Duplikate, damit beide dasselbe zählen).
        Random random = new Random(42);
        int[] big1 = random.ints(1, 1_000_000).distinct().limit(20_000).sorted().toArray();
        int[] big2 = random.ints(1, 1_000_000).distinct().limit(20_000).sorted().toArray();
        long t0 = System.nanoTime();
        int naive = countMatchesNaive(big1, big2);
        long t1 = System.nanoTime();
        int fast = countMatchesSorted(big1, big2);
        long t2 = System.nanoTime();
        check(naive == fast);
        System.out.printf("Treffer %d | jedes mit jedem: %d ms | zwei Zeiger: %d Mikrosekunden%n",
                fast, (t1 - t0) / 1_000_000, (t2 - t1) / 1_000);
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

/*
 * Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde
 *
 * Wozu:      Das einfachste Sortierverfahren, zum Verstehen und für sehr kleine oder fast sortierte
 *            Listen. In echten Programmen nimmt man die Sortierfunktion der Sprache; Bubblesort
 *            braucht im schlechtesten Fall n²/2 Vergleiche.
 * Ablauf:    1. Von vorn nach hinten je zwei Nachbarn vergleichen; stehen sie falsch herum, tauschen.
 *            2. Nach jedem Durchlauf steht das größte übrige Element am Ende; der nächste Durchlauf
 *               kann eine Stelle früher aufhören.
 *            3. Kam in einem Durchlauf kein Tausch vor, ist alles sortiert: sofort aufhören.
 * Herkunft:  java-learning: first-steps-in-java/src/ListeSortieren.java
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java BubbleSort.java
 * Geprüft:   ja, am 2026-11-15 mit java BubbleSort.java
 */
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;

public class BubbleSort {

    /**
     * Sortiert die Liste an Ort und Stelle und liefert die Zahl der Durchläufe.
     *
     * Der Typparameter T sagt dem Compiler, was in der Liste steckt. Mit einer rohen "ArrayList"
     * ohne Typ kämen nur Object heraus, jeder Zugriff bräuchte einen Cast wie (int) list.get(j),
     * und ein falscher Typ fiele erst zur Laufzeit auf. "T extends Comparable" verlangt, dass sich
     * die Elemente vergleichen lassen; damit sortiert dieselbe Methode Zahlen, Strings, Datumswerte.
     */
    static <T extends Comparable<? super T>> int sort(List<T> list) {
        int passes = 0;
        // Das Flag heißt so, wie es gemeint ist: true = in diesem Durchlauf wurde getauscht.
        // (Im Original hieß es "swapped", bedeutete aber "nichts getauscht". Das liest sich
        // später wie ein Fehler, auch wenn es zufällig richtig rechnet.)
        boolean swapped = true;
        for (int end = list.size() - 1; end > 0 && swapped; end--) {
            swapped = false;
            passes++;
            // Nur bis "end": dahinter stehen die schon fertigen größten Elemente. Wer immer bis
            // zum Listenende läuft, sortiert auch richtig, vergleicht aber doppelt so oft.
            for (int j = 0; j < end; j++) {
                // Nur bei echtem "größer" tauschen. Mit ">=" würden gleiche Elemente die Plätze
                // wechseln (nicht mehr stabil) und der Frühabbruch griffe nie, sobald Doppelte vorkommen.
                if (list.get(j).compareTo(list.get(j + 1)) > 0) {
                    Collections.swap(list, j, j + 1);
                    swapped = true;
                }
            }
        }
        return passes;
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        Random random = new Random(42); // fester Startwert: die Demo läuft jedes Mal gleich
        List<Integer> numbers = new ArrayList<>();
        for (int i = 0; i < 100; i++) numbers.add(random.nextInt(1000));
        List<Integer> expected = new ArrayList<>(numbers);
        Collections.sort(expected);

        sort(numbers);
        check(numbers.equals(expected), "gleich wie die Bibliothekssortierung");

        // Frühabbruch: eine sortierte Liste braucht genau einen Durchlauf, keine 99.
        check(sort(numbers) == 1, "sortierte Liste: ein Durchlauf");
        // Schlechtester Fall: absteigend sortiert, jeder Durchlauf tauscht.
        List<Integer> descending = new ArrayList<>(List.of(5, 4, 3, 2, 1));
        check(sort(descending) == 4 && descending.equals(List.of(1, 2, 3, 4, 5)), "absteigend: n-1 Durchläufe");

        List<String> words = new ArrayList<>(List.of("Birne", "Apfel", "Zitrone", "Apfel"));
        sort(words);
        check(words.equals(List.of("Apfel", "Apfel", "Birne", "Zitrone")), "auch Strings, auch Doppelte");

        check(sort(new ArrayList<Integer>()) == 0 && sort(new ArrayList<>(List.of(7))) == 0, "leer und einelementig");
        System.out.println("ok");
    }
}

/*
 * Radixsort über Countingsort je Dezimalstelle
 *
 * Wozu:      Ganze Zahlen ohne einen einzigen Vergleich sortieren. Der Aufwand wächst mit
 *            Anzahl × Stellenzahl statt mit n·log n; das lohnt sich bei vielen Zahlen mit wenigen
 *            Stellen (Postleitzahlen, IDs, Zeitstempel).
 * Ablauf:    1. Größten Wert suchen: er bestimmt, wie viele Stellen es gibt.
 *            2. Für jede Stelle von rechts nach links (Einer, Zehner, Hunderter ...):
 *               a. zählen, wie oft jede Ziffer 0-9 an dieser Stelle vorkommt,
 *               b. die Zähler aufsummieren: Fach d enthält danach die Endposition der Ziffer d,
 *               c. die Zahlen von HINTEN nach vorn in ein Ausgabefeld an ihre Position schreiben.
 *            3. Nach der höchsten Stelle ist das Feld sortiert.
 * Herkunft:  java-learning: first-steps-in-java/src/SortRadix.java (Lehrbuchfassung)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java RadixSort.java
 * Geprüft:   ja, am 2026-11-15 mit java RadixSort.java
 */
import java.util.Arrays;
import java.util.Random;

public class RadixSort {

    /** Sortiert nicht-negative Zahlen an Ort und Stelle. */
    static void sort(int[] array) {
        if (array.length <= 1) return; // auch: bei leerem Feld gäbe es unten kein Maximum
        int max = 0;
        for (int value : array) {
            // Die Zifferformel (x / exp) % 10 liefert für negative Zahlen negative Ziffern und
            // damit einen Index außerhalb der zehn Fächer. Wer negative Zahlen braucht: vorher
            // den kleinsten Wert abziehen und nachher wieder addieren.
            if (value < 0) throw new IllegalArgumentException("nur nicht-negative Zahlen: " + value);
            max = Math.max(max, value);
        }
        // exp als long: bei Werten nahe Integer.MAX_VALUE würde "exp *= 10" als int überlaufen,
        // negativ werden, und die Schleife liefe mit unsinnigen Ziffern weiter.
        for (long exp = 1; max / exp > 0; exp *= 10) {
            countingSortByDigit(array, exp);
        }
    }

    private static void countingSortByDigit(int[] array, long exp) {
        int[] count = new int[10]; // in Java mit 0 vorbelegt
        for (int value : array) count[digit(value, exp)]++;

        // Aus Häufigkeiten werden Endpositionen: count[d] = Anzahl der Zahlen mit Ziffer <= d,
        // also der Index HINTER dem letzten Platz für Ziffer d.
        for (int d = 1; d < 10; d++) count[d] += count[d - 1];

        // Von hinten nach vorn! Die Positionen werden absteigend vergeben (--count). Läuft man
        // dabei auch rückwärts durch die Eingabe, bleiben Zahlen mit gleicher Ziffer in ihrer
        // bisherigen Reihenfolge (stabil). Vorwärts würde sie umgedreht, und die Ordnung der
        // bereits sortierten niedrigeren Stellen wäre zerstört: das ganze Verfahren ginge kaputt.
        int[] output = new int[array.length];
        for (int i = array.length - 1; i >= 0; i--) {
            output[--count[digit(array[i], exp)]] = array[i];
        }
        System.arraycopy(output, 0, array, 0, array.length);
    }

    private static int digit(int value, long exp) {
        return (int) (value / exp % 10); // exp = 1: Einer, 10: Zehner, 100: Hunderter
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        int[] data = {170, 45, 75, 90, 802, 24, 2, 66};
        sort(data);
        check(Arrays.equals(data, new int[] {2, 24, 45, 66, 75, 90, 170, 802}), "kleines Beispiel");

        int[] numbers = new Random(42).ints(1000, 0, 100_000).toArray();
        int[] expected = numbers.clone();
        Arrays.sort(expected);
        sort(numbers);
        check(Arrays.equals(numbers, expected), "gleich wie die Bibliothekssortierung");

        int[] large = {Integer.MAX_VALUE, 0, 1_999_999_999, 7};
        sort(large);
        check(Arrays.equals(large, new int[] {0, 7, 1_999_999_999, Integer.MAX_VALUE}), "größte int-Werte ohne Überlauf");

        sort(new int[0]);
        int[] zeros = {0, 0};
        sort(zeros);
        boolean rejected = false;
        try {
            sort(new int[] {3, -1});
        } catch (IllegalArgumentException e) {
            rejected = true;
        }
        check(rejected, "negative Zahlen werden abgelehnt");
        System.out.println("ok");
    }
}

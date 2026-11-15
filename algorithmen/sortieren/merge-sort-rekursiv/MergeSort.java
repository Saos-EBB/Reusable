/*
 * Mergesort (rekursiv, Teile-und-herrsche)
 *
 * Wozu:      Sortieren mit garantiert n·log n Vergleichen, auch im schlechtesten Fall, und stabil:
 *            Elemente mit gleichem Schlüssel behalten ihre Reihenfolge. Das braucht man, wenn
 *            nacheinander nach mehreren Spalten sortiert wird. Zugleich das Standardbeispiel für
 *            Rekursion nach dem Muster "teilen, Teile lösen, zusammenführen".
 * Ablauf:    1. Abbruch: ein Bereich mit höchstens einem Element ist sortiert.
 *            2. Bereich in der Mitte teilen, beide Hälften rekursiv sortieren.
 *            3. Zusammenführen: beide Hälften kopieren; zwei Lesezeiger wandern durch die Kopien, das
 *               jeweils kleinere Element wird zurückgeschrieben. Bei Gleichstand zuerst das linke.
 *            4. Den Rest der Hälfte anhängen, die noch nicht leer ist.
 * Herkunft:  java-learning: first-steps-in-java/src/SortMerge.java
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java MergeSort.java
 * Geprüft:   ja, am 2026-11-15 mit java MergeSort.java
 */
import java.util.Arrays;
import java.util.Comparator;
import java.util.Random;

public class MergeSort {

    /** Öffentliche Hülle: fängt die Sonderfälle ab und versteckt die Indizes der Rekursion. */
    static <T> void sort(T[] array, Comparator<? super T> comparator) {
        if (array == null || array.length <= 1) return;
        mergeSort(array, 0, array.length - 1, comparator);
    }

    /** Sortiert array[left..right], beide Grenzen eingeschlossen. */
    private static <T> void mergeSort(T[] array, int left, int right, Comparator<? super T> comparator) {
        if (left >= right) return; // Abbruchbedingung: ohne sie endet die Rekursion nie (StackOverflowError)
        // Nicht (left + right) / 2: bei sehr großen Arrays läuft die Summe über den int-Bereich
        // und wird negativ. left + (right - left) / 2 ergibt dasselbe ohne Überlauf.
        int mid = left + (right - left) / 2;
        mergeSort(array, left, mid, comparator);
        mergeSort(array, mid + 1, right, comparator);
        merge(array, left, mid, right, comparator);
    }

    private static <T> void merge(T[] array, int left, int mid, int right, Comparator<? super T> comparator) {
        // copyOfRange nimmt die Obergrenze AUSSCHLIESSEND, die Indizes hier sind einschließend:
        // daher mid + 1 und right + 1. Ein Fehler um eins verliert hier still ein Element.
        T[] leftPart = Arrays.copyOfRange(array, left, mid + 1);
        T[] rightPart = Arrays.copyOfRange(array, mid + 1, right + 1);

        int i = 0, j = 0, k = left;
        while (i < leftPart.length && j < rightPart.length) {
            // "<= 0", nicht "< 0": bei Gleichstand gewinnt das linke Element. Nur so bleiben
            // gleiche Elemente in ihrer ursprünglichen Reihenfolge (stabile Sortierung).
            if (comparator.compare(leftPart[i], rightPart[j]) <= 0) array[k++] = leftPart[i++];
            else array[k++] = rightPart[j++];
        }
        // Eine der Hälften ist leer, die andere hat noch (bereits sortierte) Elemente übrig.
        while (i < leftPart.length) array[k++] = leftPart[i++];
        while (j < rightPart.length) array[k++] = rightPart[j++];
    }

    // ---- Demo ----
    record Person(String name, int age) { }

    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        Integer[] data = {38, 27, 43, 10, 3, 9, 82, 10};
        sort(data, Comparator.naturalOrder());
        check(Arrays.equals(data, new Integer[] {3, 9, 10, 10, 27, 38, 43, 82}), "kleines Beispiel");

        Random random = new Random(42);
        Integer[] numbers = random.ints(1000, 0, 500).boxed().toArray(Integer[]::new);
        Integer[] expected = numbers.clone();
        Arrays.sort(expected);
        sort(numbers, Comparator.naturalOrder());
        check(Arrays.equals(numbers, expected), "gleich wie die Bibliothekssortierung");

        // Stabilität: nach Alter sortiert bleiben Gleichaltrige in der Eingabereihenfolge.
        Person[] people = {new Person("Dora", 30), new Person("Anton", 25), new Person("Cäsar", 30), new Person("Berta", 25)};
        sort(people, Comparator.comparingInt(Person::age));
        check(Arrays.stream(people).map(Person::name).toList().equals(java.util.List.of("Anton", "Berta", "Dora", "Cäsar")), "stabil");

        sort(null, Comparator.<Integer>naturalOrder());
        sort(new Integer[0], Comparator.naturalOrder());
        Integer[] single = {7};
        sort(single, Comparator.naturalOrder());
        check(single[0] == 7, "Sonderfälle");
        System.out.println("ok");
    }
}

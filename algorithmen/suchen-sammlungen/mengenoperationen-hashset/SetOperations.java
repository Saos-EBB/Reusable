/*
 * Vereinigung, Schnitt und Differenz mit HashSet
 *
 * Wozu:      Fragen wie "wer steht in beiden Listen?", "wer fehlt in der zweiten?" oder "alle aus
 *            beiden, ohne Doppelte" sind Mengenoperationen. Mit einem HashSet kostet jede davon
 *            nur einen Durchlauf statt zweier verschachtelter Schleifen.
 * Ablauf:    1. Vereinigung A ∪ B: alles aus A und alles aus B; Doppelte fallen von selbst weg.
 *            2. Schnitt A ∩ B: nur was in beiden vorkommt.
 *            3. Differenz A \ B: A ohne alles, was auch in B steht. Nicht symmetrisch: A \ B ≠ B \ A.
 *            Jede Funktion liefert eine NEUE Menge und lässt ihre Eingaben unverändert; nur so
 *            lassen sich die Aufrufe verschachteln, z. B. A ∪ (B ∪ C).
 * Herkunft:  java-learning: first-steps-in-java/src/Mengenlehre.java
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java SetOperations.java
 * Geprüft:   ja, am 2026-11-15 mit java SetOperations.java
 */
import java.util.HashSet;
import java.util.Set;
import java.util.TreeSet;

public class SetOperations {

    // addAll, retainAll und removeAll VERÄNDERN die Menge, auf der sie aufgerufen werden. Deshalb
    // immer zuerst kopieren: new HashSet<>(a). Ohne die Kopie wäre nach union(a, b) die Menge a
    // des Aufrufers still um die Elemente von b gewachsen.

    static <T> Set<T> union(Set<T> a, Set<T> b) {
        Set<T> result = new HashSet<>(a);
        result.addAll(b); // Doppelte werden vom Set selbst verworfen
        return result;
    }

    static <T> Set<T> intersection(Set<T> a, Set<T> b) {
        Set<T> result = new HashSet<>(a);
        result.retainAll(b); // behält nur, was auch in b ist
        return result;
    }

    static <T> Set<T> difference(Set<T> a, Set<T> b) {
        Set<T> result = new HashSet<>(a);
        result.removeAll(b); // entfernt alles, was in b ist
        return result;
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        Set<Integer> a = Set.of(1, 3, 5), b = Set.of(3, 5, 7), c = Set.of(5, 7, 9);
        // Set.of liefert unveränderliche Mengen: ein versehentliches a.addAll(b) würde hier sofort
        // mit UnsupportedOperationException auffallen.

        // equals vergleicht bei Sets den Inhalt, die Reihenfolge spielt keine Rolle.
        check(union(a, b).equals(Set.of(1, 3, 5, 7)), "A ∪ B");
        check(intersection(a, b).equals(Set.of(3, 5)), "A ∩ B");
        check(difference(a, b).equals(Set.of(1)), "A \\ B");
        check(difference(b, a).equals(Set.of(7)), "B \\ A ist etwas anderes als A \\ B");

        // Verschachtelt, weil jede Funktion eine neue Menge zurückgibt.
        check(union(a, union(b, c)).equals(Set.of(1, 3, 5, 7, 9)), "A ∪ (B ∪ C)");
        check(intersection(a, intersection(b, c)).equals(Set.of(5)), "A ∩ B ∩ C");
        // Symmetrische Differenz (in genau einer der beiden Mengen) aus den Bausteinen:
        check(difference(union(a, b), intersection(a, b)).equals(Set.of(1, 7)), "(A ∪ B) \\ (A ∩ B)");

        check(intersection(a, Set.of()).isEmpty() && union(a, Set.of()).equals(a), "leere Menge");
        check(a.equals(Set.of(1, 3, 5)) && b.equals(Set.of(3, 5, 7)), "Eingaben unverändert");

        // Ein HashSet hat keine feste Reihenfolge. Für eine sortierte Ausgabe in ein TreeSet umfüllen.
        System.out.println("A ∪ B ∪ C = " + new TreeSet<>(union(a, union(b, c))));
        System.out.println("ok");
    }
}

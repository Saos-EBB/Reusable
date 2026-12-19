/*
 * Zufallszahlen ohne Wiederholung ziehen
 *
 * Wozu:      Lottozahlen, Bingo-Karten, "zwei verschiedene Angriffe": Zufallswerte aus einem Bereich,
 *            von denen keiner doppelt vorkommen darf.
 * Ablauf:    Variante A, neu ziehen bis es passt (drawUnique):
 *            1. Zahl im Bereich würfeln.
 *            2. Steht sie schon in der Merkliste (HashSet), verwerfen und noch einmal würfeln.
 *            3. Sonst übernehmen und merken, bis genug Zahlen beisammen sind.
 *            Variante B, mischen (drawByShuffle): alle Zahlen des Bereichs mischen, die ersten n nehmen.
 *            Darauf aufgebaut: Bingo-Karte (je Spalte ein eigener Zahlenbereich, Mitte frei) und
 *            "irgendein Index außer diesem" (indexExcept, ganz ohne Wiederholen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (createNumbers),
 *            first-steps-in-java/src/Bingo.java (createCard, verifyCard); eigenes Projekt (privat): src/Logik/GameEngine.java (rollIdxExcept)
 * Braucht:   nichts (geprüft mit dem JDK der Prüfumgebung; läuft ab Java 11)
 * Starten:   javac -d out UniqueRandomDraw.java && java -cp out UniqueRandomDraw
 * Geprüft:   ja, am 2026-11-15 mit javac -Xlint:all und java -ea UniqueRandomDraw
 *
 * Fallstricke (aus den Originalen):
 * - new Random(0) ist ein fester Startwert: jede Ziehung ist gleich. Gut für Tests, falsch im Betrieb.
 *   Deshalb kommt der Generator hier als Parameter herein: der Test gibt einen mit Seed, der Betrieb
 *   new Random() (oder SecureRandom, wenn es um Geld geht).
 * - Mehr Zahlen verlangen als der Bereich hergibt, endet in einer Endlosschleife. Vorher prüfen.
 * - Die Merkliste als ArrayList macht jede Prüfung O(n) (contains läuft die Liste ab). HashSet ist O(1),
 *   und add() sagt gleich, ob die Zahl neu war.
 * - Wiederholen per i-- in der for-Schleife funktioniert, liest sich aber schlecht. Eine while-Schleife
 *   über "noch nicht genug" sagt, was gemeint ist.
 * - Variante A wird langsam, wenn fast der ganze Bereich gezogen wird (die letzten Zahlen trifft man
 *   kaum noch). Dann Variante B nehmen.
 * - nextInt(origin, bound) mit Untergrenze gibt es erst ab Java 17; min + nextInt(span) geht überall.
 */

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;

public class UniqueRandomDraw {

    /** Variante A: count verschiedene Zahlen aus min … max (beide inklusive), in der Reihenfolge der Ziehung. */
    static int[] drawUnique(int count, int min, int max, Random rng) {
        int span = max - min + 1;
        if (count < 0 || count > span) {
            throw new IllegalArgumentException(count + " verschiedene Zahlen aus " + span + " gibt es nicht");
        }
        Set<Integer> seen = new HashSet<>();
        int[] numbers = new int[count];
        int filled = 0;
        while (filled < count) {
            int candidate = min + rng.nextInt(span); // nextInt(span) liefert 0 … span-1
            if (seen.add(candidate)) numbers[filled++] = candidate; // add gibt false zurück, wenn schon vorhanden
        }
        return numbers;
    }

    /** Variante B: alle Zahlen mischen und vorne abschneiden. Kein Wiederholen, dafür Speicher für den ganzen Bereich. */
    static int[] drawByShuffle(int count, int min, int max, Random rng) {
        int span = max - min + 1;
        if (count < 0 || count > span) {
            throw new IllegalArgumentException(count + " verschiedene Zahlen aus " + span + " gibt es nicht");
        }
        List<Integer> all = new ArrayList<>(span);
        for (int n = min; n <= max; n++) all.add(n);
        Collections.shuffle(all, rng); // den eigenen Generator mitgeben, sonst gilt der Seed hier nicht
        return all.subList(0, count).stream().mapToInt(Integer::intValue).toArray();
    }

    /**
     * Bingo-Karte 5 x 5, card[spalte][zeile]. Spalte B hat 1-15, I 16-30, N 31-45, G 46-60, O 61-75,
     * die Mitte ist das Freifeld 0. Weil sich die Bereiche der Spalten nicht überschneiden, genügt es,
     * je Spalte ohne Wiederholung zu ziehen. Im Original wurde auch für die Mitte eine Zahl gezogen und
     * gemerkt, obwohl sie gleich wieder überschrieben wird; hier wird das Freifeld einfach danach gesetzt.
     */
    static int[][] bingoCard(Random rng) {
        int[][] card = new int[5][];
        for (int col = 0; col < 5; col++) {
            card[col] = drawUnique(5, col * 15 + 1, col * 15 + 15, rng);
        }
        card[2][2] = 0;
        return card;
    }

    /**
     * Irgendein Index aus 0 … size-1 außer forbidden. Das Original würfelte so lange, bis etwas anderes
     * kam (do … while). Das geht, hängt aber für immer, wenn es nur einen Index gibt. Ohne Schleife:
     * aus size-1 Möglichkeiten ziehen und alles ab der verbotenen Stelle um eins nach oben schieben.
     */
    static int indexExcept(int forbidden, int size, Random rng) {
        if (size < 2) throw new IllegalArgumentException("neben dem verbotenen Index gibt es keinen anderen");
        int index = rng.nextInt(size - 1);
        return index >= forbidden ? index + 1 : index;
    }

    // --- Demo ---
    public static void main(String[] args) {
        // 6 aus 45. Sortiert wird erst hier: das ist Sache der Anzeige, nicht der Ziehung.
        int[] lotto = drawUnique(6, 1, 45, new Random(0));
        Arrays.sort(lotto);
        System.out.println("6 aus 45 (Seed 0): " + Arrays.toString(lotto));
        check(lotto.length == 6 && Arrays.stream(lotto).distinct().count() == 6, "sechs verschiedene Zahlen");
        check(Arrays.stream(lotto).allMatch(n -> n >= 1 && n <= 45), "alle im Bereich 1-45");

        int[] again = drawUnique(6, 1, 45, new Random(0));
        Arrays.sort(again);
        check(Arrays.equals(lotto, again), "gleicher Seed, gleiche Ziehung (darum im Betrieb kein fester Seed)");

        // Ganzer Bereich: beide Varianten liefern jede Zahl genau einmal.
        check(Arrays.stream(drawUnique(45, 1, 45, new Random(1))).distinct().count() == 45, "Variante A schafft den ganzen Bereich");
        int[] shuffled = drawByShuffle(6, 1, 45, new Random(2));
        check(shuffled.length == 6 && Arrays.stream(shuffled).distinct().count() == 6, "Variante B zieht ohne Wiederholung");
        check(Arrays.stream(shuffled).allMatch(n -> n >= 1 && n <= 45), "Variante B bleibt im Bereich");

        boolean threw = false;
        try { drawUnique(46, 1, 45, new Random()); } catch (IllegalArgumentException e) { threw = true; }
        check(threw, "zu viele Zahlen verlangt: Fehler statt Endlosschleife");

        int[][] card = bingoCard(new Random(3));
        System.out.println("Bingo-Spalte B: " + Arrays.toString(card[0]) + ", Spalte N: " + Arrays.toString(card[2]));
        Set<Integer> onCard = new HashSet<>();
        for (int col = 0; col < 5; col++) {
            for (int row = 0; row < 5; row++) {
                int n = card[col][row];
                if (col == 2 && row == 2) { check(n == 0, "Mitte ist das Freifeld"); continue; }
                check(n >= col * 15 + 1 && n <= col * 15 + 15, "Zahl liegt im Bereich ihrer Spalte");
                check(onCard.add(n), "keine Zahl doppelt auf der Karte");
            }
        }
        check(onCard.size() == 24, "24 Zahlen und ein Freifeld");

        Random rng = new Random(4);
        Set<Integer> hit = new HashSet<>();
        for (int i = 0; i < 1000; i++) hit.add(indexExcept(2, 5, rng));
        check(hit.equals(Set.of(0, 1, 3, 4)), "jeder Index außer dem verbotenen kommt vor");
        check(indexExcept(0, 2, rng) == 1 && indexExcept(1, 2, rng) == 0, "bei zwei Möglichkeiten bleibt genau eine");
        System.out.println("ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }
}

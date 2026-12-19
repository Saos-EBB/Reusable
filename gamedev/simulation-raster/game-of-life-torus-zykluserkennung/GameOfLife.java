/*
 * Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung
 *
 * Wozu:      Grundmuster für jeden Zellautomaten und jede Raster-Simulation: aus einem Feld das nächste berechnen,
 *            ohne dass sich Lesen und Schreiben stören, Ränder ohne Sonderfälle behandeln und erkennen, wann sich
 *            die Simulation nur noch wiederholt.
 * Ablauf:    1. Startfeld als boolean[][] anlegen.
 *            2. Für jede Zelle die 8 Nachbarn zählen; über den Rand hinaus geht es auf der anderen Seite weiter (Torus).
 *            3. Regel anwenden und das Ergebnis in ein NEUES Feld schreiben.
 *            4. Jedes Feld unter einem Schlüssel mit seiner Generationsnummer merken.
 *            5. Taucht ein Schlüssel wieder auf, wiederholt sich ab hier alles: abbrechen und die Generation nennen.
 * Herkunft:  eigenes Projekt (privat): GameOfLife/GameOfLife.java
 *            Abweichung: Das Original vergleicht jedes neue Feld Zelle für Zelle mit allen bisherigen
 *            (Aufwand Generationen × Fläche je Schritt). Hier steht eine HashMap vom Feld auf die Generation.
 * Braucht:   nichts (JDK 17+).
 * Starten:   java GameOfLife.java            (Prüfungen und Ergebnis)
 *            java GameOfLife.java watch      (zufälliges Feld als Animation im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit java GameOfLife.java (Demo mit Prüfungen) und einem kurzen Lauf mit "watch"
 */

import java.util.HashMap;
import java.util.Map;
import java.util.Random;

public class GameOfLife {

    // Einstellwerte an einer Stelle oben, nicht als Zahlen im Code verstreut.
    static final int ROWS = 20;
    static final int COLS = 50;
    static final int MAX_GENERATIONS = 1000;
    static final double ALIVE_PROBABILITY = 0.2;
    static final int FRAME_MS = 120;

    /** Ergebnis eines Laufs: wie viele Generationen gerechnet wurden und welcher früheren die letzte gleicht (-1 = keiner). */
    record Result(int generations, int repeatsGeneration) {}

    // Nachbarn zählen mit Umlauf am Rand.
    // (x + dx + rows) % rows: das "+ rows" ist nötig, weil -1 % rows in Java -1 ergibt und nicht rows - 1.
    static int countNeighbors(boolean[][] map, int x, int y) {
        int rows = map.length, cols = map[0].length, count = 0;
        for (int dx = -1; dx <= 1; dx++) {
            for (int dy = -1; dy <= 1; dy++) {
                if (dx == 0 && dy == 0) continue;           // die Zelle selbst ist kein Nachbar
                if (map[(x + dx + rows) % rows][(y + dy + cols) % cols]) count++;
            }
        }
        return count;
    }

    // Conways Regeln in einer Zeile: Geburt bei genau 3 Nachbarn, Überleben bei 2 oder 3.
    static boolean rule(boolean alive, int neighbors) {
        return neighbors == 3 || (alive && neighbors == 2);
    }

    // Immer in ein neues Feld schreiben. Ändert man das gelesene Feld, zählen die Zellen weiter unten
    // schon mit den neuen Nachbarn oben und das Ergebnis ist falsch (und hängt von der Schleifenrichtung ab).
    static boolean[][] nextGeneration(boolean[][] map) {
        boolean[][] next = new boolean[map.length][map[0].length];
        for (int x = 0; x < map.length; x++)
            for (int y = 0; y < map[0].length; y++)
                next[x][y] = rule(map[x][y], countNeighbors(map, x, y));
        return next;
    }

    // Schlüssel für die HashMap. Ein boolean[][] selbst taugt nicht: Arrays vergleichen in Java nach Identität,
    // zwei Felder mit gleichem Inhalt wären verschiedene Schlüssel. Ein String vergleicht nach Inhalt.
    static String key(boolean[][] map) {
        StringBuilder sb = new StringBuilder(map.length * map[0].length);
        for (boolean[] row : map) for (boolean cell : row) sb.append(cell ? '1' : '0');
        return sb.toString();
    }

    /**
     * Rechnet, bis sich ein Feld wiederholt oder maxGenerations erreicht ist.
     * onFrame bekommt jede Generation (zum Anzeigen); liefert es false, endet der Lauf.
     */
    static Result run(boolean[][] start, int maxGenerations, java.util.function.Predicate<boolean[][]> onFrame) {
        Map<String, Integer> seen = new HashMap<>();
        boolean[][] current = start;
        for (int generation = 0; generation < maxGenerations; generation++) {
            seen.put(key(current), generation);
            if (!onFrame.test(current)) return new Result(generation, -1);
            boolean[][] next = nextGeneration(current);
            Integer match = seen.get(key(next));
            // Der Automat ist deterministisch: gleiches Feld -> gleiche Zukunft. Ein Treffer heißt Endlosschleife.
            if (match != null) return new Result(generation + 1, match);
            current = next;
        }
        return new Result(maxGenerations, -1);
    }

    static boolean[][] randomMap(int rows, int cols, double aliveProbability, Random random) {
        boolean[][] map = new boolean[rows][cols];
        for (boolean[] row : map)
            for (int y = 0; y < cols; y++) row[y] = random.nextDouble() < aliveProbability;
        return map;
    }

    /** Feld aus Textzeilen bauen ('#' = lebt), für Tests und feste Startmuster. */
    static boolean[][] parse(String... lines) {
        boolean[][] map = new boolean[lines.length][lines[0].length()];
        for (int x = 0; x < lines.length; x++)
            for (int y = 0; y < lines[x].length(); y++) map[x][y] = lines[x].charAt(y) == '#';
        return map;
    }

    static String render(boolean[][] map) {
        StringBuilder sb = new StringBuilder();
        for (boolean[] row : map) {
            for (boolean cell : row) sb.append(cell ? '#' : '.');
            sb.append('\n');
        }
        return sb.toString();
    }

    // ------------------------------------------------------------ Demo
    private static void require(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);      // eigenes require: `assert` ist ohne -ea abgeschaltet
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("watch")) {
            Result r = run(randomMap(ROWS, COLS, ALIVE_PROBABILITY, new Random()), MAX_GENERATIONS, map -> {
                System.out.print("\u001B[2J\u001B[H" + render(map));
                try {
                    Thread.sleep(FRAME_MS);
                    return true;
                } catch (InterruptedException e) {
                    // Nicht verschlucken: das Unterbrechungs-Flag wieder setzen, damit der Aufrufer es sieht, und aufhören.
                    Thread.currentThread().interrupt();
                    return false;
                }
            });
            System.out.println(r.repeatsGeneration() >= 0
                    ? "Generation " + r.generations() + " gleicht Generation " + r.repeatsGeneration()
                    : "Keine Wiederholung in " + r.generations() + " Generationen");
            return;
        }

        // Blinker: wechselt zwischen waagrecht und senkrecht, Periode 2.
        boolean[][] blinker = parse(".....", ".....", ".###.", ".....", ".....");
        require(render(nextGeneration(blinker)).equals("""
                .....
                ..#..
                ..#..
                ..#..
                .....
                """), "Blinker dreht sich");
        require(render(blinker).contains(".###."), "das Eingabefeld bleibt unverändert");
        require(run(blinker, 100, m -> true).equals(new Result(2, 0)), "Generation 2 gleicht Generation 0");

        // Block: Stillleben, schon die nächste Generation ist gleich.
        require(run(parse("....", ".##.", ".##.", "...."), 100, m -> true).equals(new Result(1, 0)), "Block steht still");

        // Umlauf: der Blinker liegt über dem Rand (Spalten 4, 0, 1) und verhält sich wie in der Mitte.
        boolean[][] wrapped = parse(".....", ".....", "##..#", ".....", ".....");
        require(countNeighbors(wrapped, 2, 0) == 2, "Nachbarn über den Rand hinweg");
        require(render(nextGeneration(wrapped)).equals("""
                .....
                #....
                #....
                #....
                .....
                """), "Blinker über dem Rand");

        // Gleiter auf einem 6x6-Torus: wandert je 4 Generationen ein Feld diagonal, nach 24 ist er wieder am Start.
        Result glider = run(parse(".#....", "..#...", "###...", "......", "......", "......"), 100, m -> true);
        require(glider.equals(new Result(24, 0)), "Gleiter kommt nach 24 Generationen zurück: " + glider);

        // Obergrenze greift, wenn nichts wiederkehrt (hier: Lauf endet vorher über das Limit 3).
        require(run(parse(".#....", "..#...", "###...", "......", "......", "......"), 3, m -> true).equals(new Result(3, -1)), "Limit");

        System.out.println("demo ok: Blinker, Block, Umlauf und Gleiter geprüft");
    }
}

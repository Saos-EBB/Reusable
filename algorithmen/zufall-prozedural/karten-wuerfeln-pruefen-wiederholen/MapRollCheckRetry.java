/*
 * Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu" (Java-Fassung)
 *
 * Wozu:      Zufällige Karten sollen immer spielbar sein: alles erreichbar, Start frei, Ziel weit genug
 *            weg. Statt einen Generator zu bauen, der das garantiert, würfelt man ein Layout, prüft es
 *            und würfelt bei Problemen neu. Die Regeln stehen an EINER Stelle (der Prüfung).
 * Ablauf:    1. Seed für den Versuch ableiten: mixSeed(name, seed, versuch).
 *            2. Layout aufs Raster würfeln (zufällige Rechteck-Räume bzw. zufällige Wand-Kanten).
 *            3. Prüfen: BFS ab dem Start. Erreichte Felder = alle Bodenfelder? Fernstes Feld weit genug weg?
 *            4. Bei Problem: nächster Versuch, höchstens `tries` Mal.
 *            5. Danach: Notlösung (leere Halle) statt Endlosschleife, und das Problem melden.
 * Herkunft:  AoeGrinder: src/mapgen/grid.ts, src/mapgen/genZone.ts; eigenes Projekt (privat): PainInTextForm/logik/map/gen.ts
 *            (TypeScript-Originale)
 * Braucht:   nichts (JDK 17+; geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out MapRollCheckRetry.java && java -cp /tmp/out MapRollCheckRetry
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21); Ausgabe stimmt zeichengleich mit der
 *            TypeScript-, Python- und C++-Fassung überein
 */
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.function.DoubleSupplier;

public class MapRollCheckRetry {

    // ------------------------------------------------------------ Zufall mit Seed
    /**
     * mulberry32, bitgleich zur JS-Fassung. int läuft in Java von selbst auf 32 Bit über (wie
     * Math.imul); >>> ist die vorzeichenlose Verschiebung. java.util.Random(seed) ginge auch, liefert
     * aber andere Karten als die übrigen Sprachfassungen.
     */
    static DoubleSupplier makeRng(int seed) {
        int[] state = {seed}; // Feld, weil ein Lambda keine lokale Variable verändern darf
        return () -> {
            state[0] += 0x6d2b79f5;
            int t = state[0];
            t = (t ^ (t >>> 15)) * (t | 1);
            t ^= t + (t ^ (t >>> 7)) * (t | 61);
            // toUnsignedLong: int ist vorzeichenbehaftet, ohne das käme die Hälfte der Werte negativ heraus.
            return Integer.toUnsignedLong(t ^ (t >>> 14)) / 4294967296.0;
        };
    }

    static int randInt(DoubleSupplier rng, int a, int b) { // a..b inklusive
        return (int) Math.floor(a + rng.getAsDouble() * (b - a + 1));
    }

    /**
     * Aus Name + Seed + Versuchsnummer einen neuen Seed mischen (FNV-1a): derselbe Start-Seed liefert
     * dieselbe Karte, auch wenn sie erst im dritten Versuch gelingt.
     */
    static int mixSeed(Object... parts) {
        StringBuilder joined = new StringBuilder();
        for (Object part : parts) joined.append(joined.length() > 0 ? "|" : "").append(part);
        int h = (int) 2166136261L;
        for (int i = 0; i < joined.length(); i++) {
            h ^= joined.charAt(i);
            h *= 16777619;
        }
        return h;
    }

    // ------------------------------------------------------------ Variante A: Zellen-Raster
    // Das Raster des Generators muss deckungsgleich mit dem Raster von Kollision und Wegsuche sein
    // (gleiche Zellgröße, gleicher Ursprung), sonst steht eine Figur in der Wand.
    static final int SIZE = 20;

    record Rules(int tries, int rooms, int minExitSteps) {
        static final Rules DEFAULT = new Rules(20, 8, 16);
    }

    /** floor: Index = y * SIZE + x. exit wird von checkCave gesetzt (fernstes Feld vom Start). */
    static final class CaveLayout {
        final boolean[] floor;
        final int spawn;
        int exit;

        CaveLayout(boolean[] floor, int spawn, int exit) {
            this.floor = floor;
            this.spawn = spawn;
            this.exit = exit;
        }
    }

    record CaveResult(CaveLayout layout, int tries, String problem) {}

    private static final int[][] DIRS = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};

    /**
     * Schritte vom Start zu jedem Bodenfeld, -1 = unerreichbar. Liefert Erreichbarkeit (Flood-Fill)
     * und Abstände in einem Durchlauf.
     */
    static int[] bfsSteps(boolean[] floor, int start) {
        int[] dist = new int[SIZE * SIZE];
        Arrays.fill(dist, -1);
        if (!floor[start]) return dist;
        dist[start] = 0;
        ArrayDeque<Integer> queue = new ArrayDeque<>(); // ArrayDeque statt LinkedList: weniger Objekte
        queue.add(start);
        while (!queue.isEmpty()) {
            int k = queue.poll();
            int x = k % SIZE, y = k / SIZE;
            for (int[] d : DIRS) {
                int nx = x + d[0], ny = y + d[1];
                if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue; // sonst läuft x in die Nachbarzeile
                int nk = ny * SIZE + nx;
                if (floor[nk] && dist[nk] == -1) {
                    dist[nk] = dist[k] + 1;
                    queue.add(nk);
                }
            }
        }
        return dist;
    }

    /**
     * Räume als Rechtecke an zufällige Stellen; ob sie zusammenhängen, ist dem Würfeln egal. Die
     * Reihenfolge der rng-Aufrufe ist Teil des Formats: wer sie ändert, bekommt andere Karten.
     */
    static CaveLayout rollCave(DoubleSupplier rng, Rules rules) {
        boolean[] floor = new boolean[SIZE * SIZE];
        int spawn = 0;
        for (int r = 0; r < rules.rooms(); r++) {
            int w = randInt(rng, 3, 6);
            int h = randInt(rng, 3, 6);
            int x0 = randInt(rng, 1, SIZE - 1 - w); // der Rand bleibt immer Wand
            int y0 = randInt(rng, 1, SIZE - 1 - h);
            for (int y = y0; y < y0 + h; y++) for (int x = x0; x < x0 + w; x++) floor[y * SIZE + x] = true;
            if (r == 0) spawn = (y0 + 1) * SIZE + (x0 + 1); // mitten im ersten Raum: 3x3 um den Start ist frei
        }
        return new CaveLayout(floor, spawn, spawn);
    }

    /** Gibt den Grund zurück oder null, wenn alles passt (Text statt boolean: man sieht, woran es scheitert). */
    static String checkCave(CaveLayout layout, Rules rules) {
        int[] dist = bfsSteps(layout.floor, layout.spawn);
        int floorCount = 0, reached = 0, far = layout.spawn;
        for (int k = 0; k < dist.length; k++) {
            if (layout.floor[k]) floorCount++;
            if (dist[k] < 0) continue;
            reached++;
            if (dist[k] > dist[far]) far = k; // bei Gleichstand bleibt der kleinere Index: eindeutig
        }
        if (reached != floorCount) return "Boden nicht verbunden (" + reached + "/" + floorCount + ")";
        if (dist[far] < rules.minExitSteps()) return "Ausgang zu nah (" + dist[far] + " Schritte)";
        layout.exit = far;
        return null;
    }

    static CaveResult generateCave(int seed, Rules rules) {
        String problem = null;
        for (int n = 0; n < rules.tries(); n++) {
            CaveLayout layout = rollCave(makeRng(mixSeed("cave", seed, n)), rules);
            problem = checkCave(layout, rules);
            if (problem == null) return new CaveResult(layout, n + 1, null);
        }
        // Obergrenze erreicht: lieber eine leere Halle als eine Endlosschleife. Das Problem geht mit zurück.
        boolean[] hall = new boolean[SIZE * SIZE];
        for (int y = 1; y < SIZE - 1; y++) for (int x = 1; x < SIZE - 1; x++) hall[y * SIZE + x] = true;
        return new CaveResult(new CaveLayout(hall, SIZE + 1, (SIZE - 2) * SIZE + SIZE - 2), rules.tries(), problem);
    }

    static String drawCave(CaveLayout l) {
        StringBuilder out = new StringBuilder();
        for (int y = 0; y < SIZE; y++) {
            if (y > 0) out.append('\n');
            for (int x = 0; x < SIZE; x++) {
                int k = y * SIZE + x;
                out.append(k == l.spawn ? 'S' : k == l.exit ? 'E' : l.floor[k] ? '.' : '#');
            }
        }
        return out.toString();
    }

    // ------------------------------------------------------------ Variante B: Wände als Kanten
    // Jedes Feld ist begehbar, Wände stehen ZWISCHEN zwei Feldern: eine Menge von Kanten-Schlüsseln,
    // gebildet aus beiden Feldern in fester Reihenfolge. So gibt es genau eine Wahrheit pro Wand.
    static final int N = 6;
    static final double WALL_CHANCE = 0.3;

    static int edgeKey(int a, int b) { // edgeKey(a, b) == edgeKey(b, a)
        return a < b ? a * N * N + b : b * N * N + a;
    }

    static int[] neighbors(int k) {
        int x = k % N, y = k / N;
        int[] out = new int[4];
        int n = 0;
        if (x + 1 < N) out[n++] = k + 1;
        if (x > 0) out[n++] = k - 1;
        if (y + 1 < N) out[n++] = k + N;
        if (y > 0) out[n++] = k - N;
        return Arrays.copyOf(out, n);
    }

    static Set<Integer> rollWalls(DoubleSupplier rng) {
        Set<Integer> walls = new HashSet<>();
        for (int k = 0; k < N * N; k++) {
            // Nur nach Osten und Süden schauen: so kommt jede Kante genau einmal dran.
            if (k % N + 1 < N && rng.getAsDouble() < WALL_CHANCE) walls.add(edgeKey(k, k + 1));
            if (k + N < N * N && rng.getAsDouble() < WALL_CHANCE) walls.add(edgeKey(k, k + N));
        }
        return walls;
    }

    static int reachableCount(Set<Integer> walls, int start) {
        boolean[] seen = new boolean[N * N];
        ArrayDeque<Integer> queue = new ArrayDeque<>();
        seen[start] = true;
        queue.add(start);
        int count = 1;
        while (!queue.isEmpty()) {
            int cur = queue.poll();
            for (int next : neighbors(cur)) {
                if (seen[next] || walls.contains(edgeKey(cur, next))) continue;
                seen[next] = true;
                count++;
                queue.add(next);
            }
        }
        return count;
    }

    record BoardResult(Set<Integer> walls, int tries) {}

    static BoardResult generateBoard(int seed, int tries) {
        for (int n = 0; n < tries; n++) {
            Set<Integer> walls = rollWalls(makeRng(mixSeed("board", seed, n)));
            if (reachableCount(walls, 0) == N * N) return new BoardResult(walls, n + 1);
        }
        return new BoardResult(Set.of(), tries); // Notlösung: Feld ohne Wände
    }

    public static void main(String[] args) {
        CaveResult cave = generateCave(3, Rules.DEFAULT);
        int steps = bfsSteps(cave.layout().floor, cave.layout().spawn)[cave.layout().exit];
        System.out.println("cave seed=3 tries=" + cave.tries() + " spawn=" + cave.layout().spawn
                + " exit=" + cave.layout().exit + " steps=" + steps);
        System.out.println(drawCave(cave.layout()));
        check(cave.problem() == null && cave.tries() >= 1 && cave.tries() <= Rules.DEFAULT.tries());
        check(checkCave(cave.layout(), Rules.DEFAULT) == null);
        check(drawCave(generateCave(3, Rules.DEFAULT).layout()).equals(drawCave(cave.layout())));  // gleicher Seed
        check(!drawCave(generateCave(4, Rules.DEFAULT).layout()).equals(drawCave(cave.layout()))); // anderer Seed

        CaveResult hall = generateCave(3, new Rules(3, 8, 999)); // unerfüllbare Regel: Notlösung
        check(hall.problem() != null && hall.tries() == 3);

        BoardResult board = generateBoard(3, 100);
        System.out.println("board seed=3 tries=" + board.tries() + " walls=" + board.walls().size());
        check(reachableCount(board.walls(), 0) == N * N);
        check(edgeKey(3, 9) == edgeKey(9, 3));
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

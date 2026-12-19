/*
 * Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken
 * (Java-Fassung)
 *
 * Wozu:      Ein Level soll jedes Mal anders aussehen, aber man darf sich nicht verirren: genau ein Weg vom
 *            Start zum Ziel, lang und kurvig genug. Nischen von einem Feld Tiefe sehen aus wie Abzweige,
 *            Gegenstände liegen an Ecken mit Abstand zueinander.
 * Ablauf:    1. Raster: Gänge auf ungeraden Zeichen, Wände auf geraden.
 *            2. Zufällige Tiefensuche vom Start, Nachbarn per Fisher-Yates gemischt; am Ziel zählt der Weg nur
 *               mit Mindestlänge und Mindestzahl an Ecken, sonst Rückweg.
 *            3. Schrittdeckel je Versuch, dann neuer Versuch; nach allen Versuchen ein klarer Fehler.
 *            4. Pfad ausschneiden, Gegenstände je 3 bis 7 Ecken nach dem vorigen (gedeckelt).
 *            5. Nischen: Wandstück neben einer Pfadzelle öffnen, wenn dahinter eine ungenutzte Zelle liegt.
 * Herkunft:  eigenes Projekt (privat): src/games/eigenes Projekt (privat)/horror-maze.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java SinglePathMaze.java
 * Geprüft:   ja, am 2026-12-02 mit java SinglePathMaze.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung (gleicher Seed 2024, mulberry32 bitgleich, gleiches Labyrinth)
 *
 * Nicht java.util.Random oder Collections.shuffle nehmen: andere Zahlenfolge, derselbe Seed gäbe ein anderes
 * Labyrinth als die anderen Fassungen.
 */
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.DoubleSupplier;

public class SinglePathMaze {

    /** Zellkoordinate (nicht Zeichen): Zeichen = 2 * c + 1. */
    record Cell(int x, int z) {}

    /** items: ein Zeichen je Gegenstand, in Reihenfolge entlang des Weges; turnGap: Ecken zwischen zwei Gegenständen. */
    record MazeOptions(int cols, int rows, Cell start, Cell end, int minLength, int minTurns, String items,
                       int gapMin, int gapMax, double nicheChance, int attempts, int stepCap) {
        MazeOptions impossible() { return new MazeOptions(3, 3, new Cell(0, 0), new Cell(2, 2), minLength, minTurns, items,
                gapMin, gapMax, nicheChance, 5, stepCap); }
    }

    // mulberry32: kleiner Generator mit Seed (siehe Eintrag seed-rng-mulberry32). int rechnet modulo 2^32.
    static DoubleSupplier mulberry32(int seed) {
        int[] s = {seed};
        return () -> {
            s[0] += 0x6d2b79f5;
            int t = s[0];
            t = (t ^ (t >>> 15)) * (t | 1);
            t ^= t + (t ^ (t >>> 7)) * (t | 61);
            return Integer.toUnsignedLong(t ^ (t >>> 14)) / 4294967296.0;
        };
    }

    static int randInt(DoubleSupplier rnd, int n) { return (int) Math.floor(rnd.getAsDouble() * n); } // 0 .. n-1

    /** Fisher-Yates mit dem eigenen Generator (auf einer Kopie). */
    static <T> List<T> shuffle(List<T> in, DoubleSupplier rnd) {
        List<T> a = new ArrayList<>(in);
        for (int i = a.size() - 1; i > 0; i--) {
            int j = randInt(rnd, i + 1);
            T tmp = a.get(i); a.set(i, a.get(j)); a.set(j, tmp);
        }
        return a;
    }

    /** Indizes der Pfadzellen, an denen sich die Richtung ändert. */
    static List<Integer> corners(List<Cell> p) {
        List<Integer> out = new ArrayList<>();
        for (int i = 1; i < p.size() - 1; i++) {
            int ax = p.get(i).x() - p.get(i - 1).x(), az = p.get(i).z() - p.get(i - 1).z();
            int bx = p.get(i + 1).x() - p.get(i).x(), bz = p.get(i + 1).z() - p.get(i).z();
            if (ax != bx || az != bz) out.add(i);
        }
        return out;
    }

    static final List<Cell> STEPS = List.of(new Cell(1, 0), new Cell(-1, 0), new Cell(0, 1), new Cell(0, -1));

    static List<Cell> findPath(MazeOptions o, DoubleSupplier rnd) {
        for (int attempt = 0; attempt < o.attempts(); attempt++) {
            List<Cell> path = new ArrayList<>(List.of(o.start()));
            boolean[] used = new boolean[o.cols() * o.rows()];
            used[o.start().z() * o.cols() + o.start().x()] = true;
            int[] steps = {0};
            class Walker {
                boolean walk() {
                    if (++steps[0] > o.stepCap()) return false; // dieser Versuch hat sich festgefressen
                    Cell here = path.get(path.size() - 1);
                    if (here.equals(o.end())) return path.size() >= o.minLength() && corners(path).size() >= o.minTurns();
                    for (Cell d : shuffle(STEPS, rnd)) {
                        int nx = here.x() + d.x(), nz = here.z() + d.z();
                        if (nx < 0 || nz < 0 || nx >= o.cols() || nz >= o.rows() || used[nz * o.cols() + nx]) continue;
                        path.add(new Cell(nx, nz));
                        used[nz * o.cols() + nx] = true;
                        if (walk()) return true;
                        path.remove(path.size() - 1);
                        used[nz * o.cols() + nx] = false;
                    }
                    return false;
                }
            }
            if (new Walker().walk()) return path;
        }
        throw new IllegalStateException("kein Weg mit Länge >= " + o.minLength() + " und >= " + o.minTurns()
                + " Ecken nach " + o.attempts() + " Versuchen");
    }

    static List<String> carveMaze(MazeOptions o, DoubleSupplier rnd) {
        int W = 2 * o.cols() + 1, H = 2 * o.rows() + 1;
        char[][] g = new char[H][W];
        for (char[] row : g) Arrays.fill(row, '#');
        List<Cell> path = findPath(o, rnd);

        for (int i = 0; i < path.size(); i++) {
            Cell c = path.get(i);
            g[2 * c.z() + 1][2 * c.x() + 1] = '.';
            if (i > 0) { // das Wandstück zwischen dieser und der vorigen Zelle
                Cell p = path.get(i - 1);
                g[c.z() + p.z() + 1][c.x() + p.x() + 1] = '.';
            }
        }
        g[2 * o.start().z() + 1][2 * o.start().x() + 1] = 'S';
        g[2 * o.end().z() + 1][2 * o.end().x() + 1] = 'Z';

        List<Integer> turns = corners(path);
        int nItems = o.items().length();
        if (turns.size() < nItems) throw new IllegalStateException("zu wenige Ecken für alle Gegenstände");
        int t = 0;
        for (int n = 0; n < nItems; n++) {
            int gap = o.gapMin() + randInt(rnd, o.gapMax() - o.gapMin() + 1);
            t = Math.min(t + gap, turns.size() - (nItems - 1 - n)); // für die restlichen bleibt eine Ecke je Stück
            Cell c = path.get(turns.get(t - 1));
            g[2 * c.z() + 1][2 * c.x() + 1] = o.items().charAt(n);
        }

        for (Cell c : path) {
            if (rnd.getAsDouble() > o.nicheChance()) continue;
            int x = 2 * c.x() + 1, z = 2 * c.z() + 1;
            List<Cell> open = new ArrayList<>();
            for (Cell d : STEPS) {
                int bx = x + 2 * d.x(), bz = z + 2 * d.z();
                if (bx > 0 && bz > 0 && bx < W - 1 && bz < H - 1 && g[bz][bx] == '#' && g[z + d.z()][x + d.x()] == '#') open.add(d);
            }
            if (!open.isEmpty()) {
                Cell d = open.get(randInt(rnd, open.size()));
                g[z + d.z()][x + d.x()] = '.';
            }
        }
        List<String> out = new ArrayList<>();
        for (char[] row : g) out.add(new String(row));
        return out;
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    public static void main(String[] args) {
        MazeOptions OPTIONS = new MazeOptions(7, 6, new Cell(0, 2), new Cell(6, 3), 24, 15, "abc", 3, 7, 0.25, 200, 3000);
        List<String> map = carveMaze(OPTIONS, mulberry32(2024));
        map.forEach(System.out::println);

        // Genau ein Weg: Gangfelder bilden einen Baum ohne Kreis (Kanten = Knoten - 1) und hängen zusammen;
        // Start und Ziel haben je einen Nachbarn, Sackgassen sind höchstens ein Feld tief (Nischen).
        int H = map.size(), W = map.get(0).length();
        class Grid {
            boolean open(int x, int z) { return x >= 0 && z >= 0 && x < W && z < H && map.get(z).charAt(x) != '#'; }
        }
        Grid grid = new Grid();
        int nodes = 0, edges = 0;
        for (int z = 0; z < H; z++) for (int x = 0; x < W; x++) {
            if (!grid.open(x, z)) continue;
            nodes++;
            if (grid.open(x + 1, z)) edges++;
            if (grid.open(x, z + 1)) edges++;
        }
        check(edges == nodes - 1, "keine Kreise");
        Set<Cell> seen = new HashSet<>(Set.of(new Cell(1, 5)));
        ArrayDeque<Cell> queue = new ArrayDeque<>(List.of(new Cell(1, 5)));
        while (!queue.isEmpty()) {
            Cell c = queue.poll();
            for (Cell d : STEPS) {
                Cell n = new Cell(c.x() + d.x(), c.z() + d.z());
                if (grid.open(n.x(), n.z()) && seen.add(n)) queue.add(n);
            }
        }
        check(seen.size() == nodes, "alles erreichbar");
        String all = String.join("", map);
        check(all.contains("a") && all.contains("b") && all.contains("c"), "alle Gegenstände liegen");
        check(carveMaze(OPTIONS, mulberry32(2024)).equals(map), "gleicher Seed, gleiches Labyrinth");
        boolean failed = false;
        try { carveMaze(OPTIONS.impossible(), mulberry32(1)); } catch (IllegalStateException e) { failed = true; }
        check(failed, "unmögliche Vorgaben: Fehler statt leerer Karte");
        System.out.println("open=" + nodes);
        System.out.println("ok");
    }
}

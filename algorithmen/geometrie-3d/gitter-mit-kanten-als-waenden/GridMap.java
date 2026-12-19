/*
 * Gitterkarte: Wände als Kanten-Set
 * Wozu:      Karte aus Feldern, zwischen denen Wände stehen können (Labyrinth, Dungeon). Die Wand gehört zu
 *            keinem der beiden Felder, sondern zur Kante dazwischen. So gibt es genau eine Stelle, an der sie
 *            steht, und "von A nach B gesperrt, von B nach A offen" kann nicht passieren.
 * Ablauf:    1. Feld = record Coord(x, y). Wand = record Edge(a, b), im Konstruktor sortiert.
 *            2. Alle Wände liegen in EINEM Set<Edge>.
 *            3. neighbor(): Nachbarfeld über das Delta der Richtung (im enum), leer am Kartenrand.
 *            4. move(): Nachbar holen, Kante nachschlagen, Ergebnis als sealed interface (Moved | Blocked).
 * Herkunft:  eigenes Projekt (privat): games/text-adventure/newPke/logik/map/grid.ts, logik/map/types.ts (TypeScript; dort sind
 *            Felder Strings "x,y" mit Template-Literal-Typen, in Java übernehmen records diese Rolle)
 * Braucht:   Java 21 (records, sealed interfaces, Pattern Matching im switch)
 * Starten:   java GridMap.java
 * Geprüft:   ja, am 2026-11-15 mit java GridMap.java (OpenJDK 21)
 */
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

public class GridMap {
    /** record liefert equals/hashCode nach Inhalt: zwei Coord(2, 0) sind derselbe Set-Schlüssel. */
    record Coord(int x, int y) {}

    /** Das Delta steckt in der Richtung selbst; eine neue Richtung kann nicht ohne Delta angelegt werden. */
    enum Dir {
        N(0, 1), E(1, 0), S(0, -1), W(-1, 0);
        final int dx, dy;
        Dir(int dx, int dy) { this.dx = dx; this.dy = dy; }
    }

    /** Kante zwischen zwei Feldern. Der kompakte Konstruktor sortiert die Enden, damit
     *  new Edge(a, b).equals(new Edge(b, a)) gilt und EIN Eintrag pro Wand reicht. */
    record Edge(Coord a, Coord b) {
        Edge {
            if (a.x() > b.x() || (a.x() == b.x() && a.y() > b.y())) {
                Coord tmp = a;
                a = b;
                b = tmp;
            }
        }
    }

    /** Ergebnis als geschlossene Menge von Fällen. Kein Exception-Wurf: gegen die Wand laufen ist ein normaler
     *  Spielzug. Der switch unten ist vollständig, ein dritter Fall würde dort einen Compilerfehler auslösen. */
    sealed interface MoveResult permits Moved, Blocked {}
    record Moved(Coord to, boolean goal) implements MoveResult {}
    record Blocked() implements MoveResult {}

    private final int size;
    private final Coord goal;
    // EINE Wahrheit für Wände: Kanten, keine Booleans pro Feld (wallNorth, wallEast ... wären pro Wand zwei
    // Einträge, die auseinanderlaufen können).
    private final Set<Edge> walls = new HashSet<>();
    private Coord pos = new Coord(0, 0);
    private int steps = 0;

    GridMap(int size, Coord goal) {
        this.size = size;
        this.goal = goal;
    }

    void addWall(Coord a, Coord b) { walls.add(new Edge(a, b)); }

    Optional<Coord> neighbor(Coord from, Dir dir) {
        int nx = from.x() + dir.dx, ny = from.y() + dir.dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) return Optional.empty();
        return Optional.of(new Coord(nx, ny));
    }

    boolean canMove(Coord from, Dir dir) {
        return neighbor(from, dir).filter(to -> !walls.contains(new Edge(from, to))).isPresent();
    }

    MoveResult move(Dir dir) {
        if (!canMove(pos, dir)) return new Blocked();   // Zustand bleibt unverändert
        pos = neighbor(pos, dir).orElseThrow();
        steps++;
        return new Moved(pos, pos.equals(goal));
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        GridMap map = new GridMap(8, new Coord(7, 7));
        map.addWall(new Coord(2, 0), new Coord(3, 0));
        map.addWall(new Coord(3, 1), new Coord(2, 1));   // "falsch herum" angegeben: Edge sortiert selbst
        map.addWall(new Coord(4, 3), new Coord(4, 4));
        map.addWall(new Coord(5, 3), new Coord(5, 4));

        check(map.move(Dir.S) instanceof Blocked, "Kartenrand");
        map.move(Dir.E);
        map.move(Dir.E);
        String text = switch (map.move(Dir.E)) {         // Wand zwischen (2,0) und (3,0)
            case Moved m -> "moved to " + m.to();
            case Blocked b -> "Blocked.";
        };
        check(text.equals("Blocked.") && map.steps == 2, "blockierter Zug zählt nicht");
        check(!map.canMove(new Coord(3, 0), Dir.W), "dieselbe Wand von der anderen Seite");
        check(!map.canMove(new Coord(3, 1), Dir.W), "Reihenfolge beim Anlegen ist egal");

        // Breitensuche über canMove: kürzester Weg zum Ziel trotz Wänden.
        Coord start = new Coord(0, 0);
        Map<Coord, Integer> dist = new HashMap<>(Map.of(start, 0));
        ArrayDeque<Coord> queue = new ArrayDeque<>();
        queue.add(start);
        while (!queue.isEmpty()) {
            Coord cur = queue.poll();
            for (Dir dir : Dir.values()) {
                if (!map.canMove(cur, dir)) continue;
                Coord next = map.neighbor(cur, dir).orElseThrow();
                if (dist.putIfAbsent(next, dist.get(cur) + 1) == null) queue.add(next);
            }
        }
        check(dist.size() == 64, "jedes Feld erreichbar");
        check(dist.get(new Coord(7, 7)) == 14, "kürzester Weg = 14");
        System.out.println("ok");
    }
}

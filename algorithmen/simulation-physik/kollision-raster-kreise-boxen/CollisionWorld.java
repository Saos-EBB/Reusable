/*
 * Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe
 *
 * Wozu:      Eine Spielfigur (Kreis mit Radius, Füße auf Höhe y) soll nicht durch Bäume und Mauern
 *            laufen, aber auf niedrige Dinge hinaufsteigen und oben darauf stehen können. Bei
 *            hunderten Hindernissen darf nicht jedes pro Frame geprüft werden.
 * Ablauf:    1. Jedes Hindernis beim Anlegen in alle Rasterzellen eintragen, die es berührt.
 *            2. Abfrage: nur die Zellen um die Figur durchgehen, Doppelte per Stempel überspringen.
 *            3. groundAt: höchste Oberkante unter dem Punkt, die höchstens eine Stufe über den
 *               Füßen liegt (sonst zählt nur das Gelände).
 *            4. resolve: aus jedem Hindernis herausschieben, dessen Oberkante MEHR als eine Stufe
 *               über den Füßen liegt. Kreis: entlang der Verbindungslinie. Box: Figur in das
 *               Koordinatensystem der Box drehen, nächsten Punkt per clamp bestimmen, zurückdrehen.
 *            5. Bis zu drei Durchgänge, weil das Herausschieben in ein anderes Hindernis führen kann.
 * Herkunft:  AoeGrinder: src/collision.ts (add, near, groundAt, push, resolve), dort TypeScript
 *            Weggelassen: Rampen mit Höhenfunktion, Unterkanten (Durchgänge), Ausweich-Steuerung,
 *            Treppen-Routen, Schwerkraft, Kartenrand.
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java CollisionWorld.java
 * Geprüft:   ja, am 2026-11-15 mit java CollisionWorld.java
 */
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.DoubleBinaryOperator;

public class CollisionWorld {

    /** Stufenhöhe: so viel höher als die Füße darf eine Kante liegen, damit man noch hinaufkommt. */
    static final double STEP = 0.6;
    /**
     * Kantenlänge einer Rasterzelle. Faustregel: etwas größer als die meisten Hindernisse. Zu klein:
     * große Hindernisse stehen in sehr vielen Zellen. Zu groß: jede Zelle enthält fast alles.
     * Im Original dieselbe Zellgröße wie im Kartengenerator, damit beide dasselbe Raster meinen.
     */
    static final double CELL = 8;
    /**
     * Toleranz für "berührt gerade noch": nach dem Herausschieben ist der Abstand rechnerisch genau
     * der Radius, durch Rundung manchmal ein Haar kleiner. Ohne Toleranz gäbe es Dauertreffer.
     */
    static final double EPS = 1e-9;

    /** Veränderliche Position: resolve schreibt hinein, statt bei jedem Frame ein Objekt anzulegen. */
    static final class Position {
        double x, y, z; // y = Höhe der Füße
        Position(double x, double y, double z) { this.x = x; this.y = y; this.z = z; }
    }

    static abstract class Collider {
        final double x, z;
        final double top; // absolute Höhe der Oberkante; POSITIVE_INFINITY = unüberwindbare Wand
        long seen;        // Stempel der letzten Abfrage, die dieses Hindernis gefunden hat

        Collider(double x, double z, double top) { this.x = x; this.z = z; this.top = top; }

        abstract boolean contains(double px, double pz);

        /** Schiebt pos heraus; liefert true, wenn geschoben wurde. */
        abstract boolean push(Position pos, double radius);
    }

    static final class Circle extends Collider {
        final double r;

        Circle(double x, double z, double r, double top) { super(x, z, top); this.r = r; }

        @Override boolean contains(double px, double pz) {
            double dx = px - x, dz = pz - z;
            return dx * dx + dz * dz <= r * r; // ohne Wurzel vergleichen
        }

        @Override boolean push(Position pos, double radius) {
            double dx = pos.x - x, dz = pos.z - z;
            double distance = Math.hypot(dx, dz), min = r + radius;
            if (distance >= min - EPS) return false;
            // Genau im Mittelpunkt gibt es keine Richtung (Division durch 0): dann feste Richtung +x.
            double nx = distance > 1e-4 ? dx / distance : 1, nz = distance > 1e-4 ? dz / distance : 0;
            pos.x = x + nx * min;
            pos.z = z + nz * min;
            return true;
        }
    }

    static final class Box extends Collider {
        final double hw, hd;   // halbe Breite (lokale x-Achse), halbe Tiefe (lokale z-Achse)
        final double cos, sin; // Drehung einmal beim Anlegen ausrechnen, nicht bei jeder Abfrage

        Box(double x, double z, double w, double d, double ry, double top) {
            super(x, z, top);
            hw = w / 2;
            hd = d / 2;
            cos = Math.cos(ry);
            sin = Math.sin(ry);
        }

        @Override boolean contains(double px, double pz) {
            // Punkt in das Koordinatensystem der Box drehen; dort ist sie achsparallel.
            double dx = px - x, dz = pz - z;
            return Math.abs(dx * cos - dz * sin) <= hw && Math.abs(dx * sin + dz * cos) <= hd;
        }

        @Override boolean push(Position pos, double radius) {
            double dx = pos.x - x, dz = pos.z - z;
            double lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
            double ox = lx - Math.clamp(lx, -hw, hw); // Abstand zum nächsten Punkt der Box
            double oz = lz - Math.clamp(lz, -hd, hd);
            double distance = Math.hypot(ox, oz);
            if (distance >= radius - EPS) return false;
            double px, pz;
            if (distance > 1e-4) {
                // Mittelpunkt liegt außerhalb: von der nächsten Kante oder Ecke weg.
                px = ox / distance * (radius - distance);
                pz = oz / distance * (radius - distance);
            } else {
                // Mittelpunkt liegt in der Box: über die nächstgelegene Seite hinaus.
                double exitX = hw - Math.abs(lx), exitZ = hd - Math.abs(lz);
                px = exitX < exitZ ? Math.copySign(exitX + radius, lx) : 0;
                pz = exitX < exitZ ? 0 : Math.copySign(exitZ + radius, lz);
            }
            // Verschiebung zurück ins Weltsystem drehen (Umkehrung der Drehung oben).
            pos.x += px * cos + pz * sin;
            pos.z += -px * sin + pz * cos;
            return true;
        }
    }

    private final Map<Long, List<Collider>> grid = new HashMap<>();
    private final DoubleBinaryOperator terrain;
    private long stamp;

    CollisionWorld(DoubleBinaryOperator terrain) { this.terrain = terrain; }

    /**
     * Zwei Zellindizes in einen long packen. Die Maske ist nötig: ohne sie würde ein negatives iz
     * bei der Umwandlung nach long mit Einsen aufgefüllt und die obere Hälfte überschreiben.
     */
    private static long cellKey(int ix, int iz) {
        return ((long) ix << 32) | (iz & 0xFFFFFFFFL);
    }

    // Math.floor, nicht (int)-Cast: der Cast schneidet zur 0 hin ab und legt -0.5 und +0.5 in dieselbe Zelle.
    private static int cell(double value) { return (int) Math.floor(value / CELL); }

    private <T extends Collider> T add(T collider, double reach) {
        for (int ix = cell(collider.x - reach); ix <= cell(collider.x + reach); ix++) {
            for (int iz = cell(collider.z - reach); iz <= cell(collider.z + reach); iz++) {
                grid.computeIfAbsent(cellKey(ix, iz), key -> new ArrayList<>()).add(collider);
            }
        }
        return collider;
    }

    Circle addCircle(double x, double z, double r, double top) {
        return add(new Circle(x, z, r, top), r);
    }

    /** Box mit Breite w, Tiefe d, um den Winkel ry (Bogenmaß) um die Hochachse gedreht. */
    Box addBox(double x, double z, double w, double d, double ry, double top) {
        // Reichweite = halbe Diagonale: der Umkreis deckt die Box in jeder Drehung ab.
        return add(new Box(x, z, w, d, ry, top), Math.hypot(w, d) / 2);
    }

    /** Hindernisse aus allen Zellen, die der Kreis um (x, z) berührt. Jedes genau einmal. */
    List<Collider> near(double x, double z, double r) {
        // Ein Hindernis steht in mehreren Zellen. Statt ein Set zu füllen, bekommt jede Abfrage
        // eine laufende Nummer; wer sie schon trägt, wurde in dieser Abfrage bereits gefunden.
        // (Nicht threadsicher: zwei gleichzeitige Abfragen würden sich die Stempel überschreiben.)
        stamp++;
        List<Collider> found = new ArrayList<>();
        for (int ix = cell(x - r); ix <= cell(x + r); ix++) {
            for (int iz = cell(z - r); iz <= cell(z + r); iz++) {
                for (Collider c : grid.getOrDefault(cellKey(ix, iz), List.of())) {
                    if (c.seen != stamp) {
                        c.seen = stamp;
                        found.add(c);
                    }
                }
            }
        }
        return found;
    }

    /** Höhe, auf der man an (x, z) steht, wenn die Füße gerade auf currentY sind. */
    double groundAt(double x, double z, double currentY) {
        double ground = terrain.applyAsDouble(x, z);
        for (Collider c : near(x, z, 0)) {
            // Nur Oberkanten, die man von currentY aus erreicht. Ein Dach über dem Kopf zählt nicht.
            if (c.contains(x, z) && c.top > ground && c.top <= currentY + STEP) ground = c.top;
        }
        return ground;
    }

    /**
     * Schiebt pos aus allen blockierenden Hindernissen. Weil nur senkrecht zur Oberfläche
     * geschoben wird, bleibt die Bewegung parallel zur Wand erhalten: die Figur gleitet daran entlang.
     */
    boolean resolve(Position pos, double radius) {
        boolean hit = false;
        // Mehrere Durchgänge: das Herausschieben aus A kann in B hineinführen (Ecke zwischen zwei
        // Mauern). Drei reichen in der Praxis; die feste Grenze verhindert eine Endlosschleife.
        for (int pass = 0; pass < 3; pass++) {
            boolean moved = false;
            for (Collider c : near(pos.x, pos.z, radius)) {
                // Niedrig genug zum Hinaufsteigen: blockiert nicht, groundAt hebt die Figur an.
                if (pos.y + STEP < c.top && c.push(pos, radius)) moved = hit = true;
            }
            if (!moved) break;
        }
        return hit;
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    static boolean close(double a, double b) { return Math.abs(a - b) < 1e-9; }

    public static void main(String[] args) {
        final double WALL = Double.POSITIVE_INFINITY;
        CollisionWorld world = new CollisionWorld((x, z) -> 0);
        Circle tree = world.addCircle(0, 0, 1, WALL);
        world.addCircle(100, 100, 1, WALL);
        Circle plaza = world.addCircle(40, 40, 15, 0.3); // großer flacher Kreis über viele Zellen

        // Raster: nur Nahes wird geliefert, und das große Hindernis trotz vieler Zellen nur einmal.
        check(world.near(0.5, 0, 0.5).equals(List.of(tree)), "nur der Baum ist nah");
        check(world.near(40, 40, 20).stream().filter(c -> c == plaza).count() == 1, "keine Doppelten");
        check(world.near(-50, -50, 1).isEmpty(), "leere Gegend");

        // Kreis: Figur (Radius 0.5) steckt im Baum und wird an den Rand geschoben.
        Position p = new Position(0.5, 0, 0);
        check(world.resolve(p, 0.5) && close(p.x, 1.5) && close(p.z, 0), "aus dem Kreis geschoben");
        check(!world.resolve(p, 0.5), "danach frei");

        // Stufenhöhe: 0.3 hoch ist begehbar (keine Kollision, Boden hebt sich).
        check(!world.resolve(new Position(40, 0, 40), 0.5), "niedrige Kante blockiert nicht");
        check(world.groundAt(40, 40, 0) == 0.3, "man steht oben");

        // Kiste 2 hoch: von unten eine Wand, von einer Höhe ab 1.4 aus begehbar.
        world.addBox(20, 0, 2, 2, 0, 2);
        check(world.groundAt(20, 0, 0) == 0, "von unten nicht erreichbar");
        check(world.groundAt(20, 0, 1.5) == 2, "von 1.5 aus erreichbar");
        Position atCrate = new Position(18.8, 0, 0);
        check(world.resolve(atCrate, 0.5) && close(atCrate.x, 18.5), "Kiste blockiert am Boden");
        check(!world.resolve(new Position(18.8, 1.5, 0), 0.5), "auf Höhe 1.5 blockiert sie nicht mehr");

        // Gleiten: Mauer bei x = 2..3. Die Figur wird nur in x zurückgeschoben, z bleibt erhalten.
        world.addBox(2.5, 30, 1, 10, 0, WALL);
        Position slider = new Position(1.8, 0, 31);
        check(world.resolve(slider, 0.5) && close(slider.x, 1.5) && slider.z == 31, "gleitet an der Mauer");

        // Gedrehte Box: 4 x 1, um 45 Grad gedreht. Ihre lange Achse zeigt dann nach (cos, -sin).
        double angle = Math.PI / 4;
        world.addBox(60, 0, 4, 1, angle, WALL);
        Position inside = new Position(60 + 1.5 * Math.cos(angle), 0, -1.5 * Math.sin(angle));
        check(world.resolve(inside, 0.3), "Punkt auf der gedrehten Achse steckt in der Box");
        check(!world.resolve(inside, 0.3), "nach dem Herausschieben frei");
        check(!world.resolve(new Position(61.9, 0, 0), 0.3), "Drehung wird berücksichtigt");

        // Mittelpunkt genau im Kreiszentrum: keine Division durch 0.
        Position center = new Position(0, 0, 0);
        check(world.resolve(center, 0.5) && close(center.x, 1.5), "Sonderfall Mittelpunkt");

        // Ecke aus zwei Mauern: nach EINEM Aufruf frei von beiden (dafür die Durchgänge in resolve).
        world.addBox(80, 0, 1, 6, 0, WALL);      // senkrecht, x = 79.5..80.5
        world.addBox(82.5, -2.5, 6, 1, 0, WALL); // waagrecht, z = -3..-2
        Position corner = new Position(80.8, 0, -1.8);
        world.resolve(corner, 0.5);
        check(!world.resolve(corner, 0.5), "in der Ecke frei von beiden");
        System.out.println("ok");
    }
}

/*
 * Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)
 *
 * Wozu:      Eine Oberfläche als Punktwolke zeichnen (oder Gras, Bäume, Partikel darauf setzen). Rein
 *            zufällige Punkte klumpen und lassen Löcher. Mit Mindestabstand ("Dart Throwing", ergibt
 *            eine Poisson-Disk-Verteilung) wirkt die Fläche gleichmäßig; mit festem Seed sitzen die
 *            Punkte bei jedem Lauf an derselben Stelle.
 * Ablauf:    1. Fläche jedes Dreiecks ausrechnen und aufsummieren (kumulierte Flächen).
 *            2. Pro Wurf: Dreieck proportional zur Fläche wählen (binäre Suche in den kumulierten Flächen).
 *            3. Gleichverteilten Punkt im Dreieck bestimmen (baryzentrische Gewichte mit Wurzel-Trick).
 *            4. Im Gitter (Zellgröße = Abstand) die 27 Nachbarzellen absuchen: liegt schon ein Punkt
 *               näher als spacing auf derselben Seite der Fläche, wird der Wurf verworfen.
 *            5. Sonst behalten und ins Gitter eintragen. Ende bei Obergrenze der Punkte oder der Würfe.
 * Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (mulberry, scatter), Nutzung src/ct/skull.ts
 *            (dort TypeScript mit interpolierten Vertex-Normalen; hier genügt die Dreiecks-Normale)
 * Braucht:   nichts (geprüft mit dem JDK der Prüfumgebung, Records ab Java 16)
 * Starten:   javac -d out ScatterDots.java && java -ea -cp out ScatterDots
 * Geprüft:   ja, am 2026-11-15 mit javac -Xlint:all und java -ea ScatterDots; Ausgabezeile stimmt
 *            mit der TypeScript-, Python- und C++-Fassung überein
 *
 * Zum Zeichnen (nicht Teil dieser Datei): Das Mesh zusätzlich NUR in den Tiefenpuffer zeichnen
 * (Farbausgabe aus), dann verdeckt die Vorderwand die Punkte der Rückwand. Farbe je Region als
 * Uniform, dann ist ein Highlight nur ein Uniform-Update. Ausgeführt (three.js, mit polygonOffset, Schnitt
 * und mitwanderndem Okkluder) in gamedev/partikel-shader/punktwolke-schnitt-und-tiefen-okkluder.
 */

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.DoubleSupplier;

public class ScatterDots {

    /** positions: x, y, z je Vertex; indices: drei Vertex-Nummern je Dreieck. */
    record Mesh(double[] positions, int[] indices) {}

    /** Punkt mit der Normale der Fläche an dieser Stelle (Länge 1). */
    record Dot(double x, double y, double z, double nx, double ny, double nz, int triangle) {}

    /**
     * mulberry32 (siehe Eintrag seed-rng-mulberry32). java.util.Random hätte auch einen Seed, liefert aber
     * andere Zahlen als die Fassungen in den anderen Sprachen. int läuft in Java von selbst über (32 Bit),
     * >>> schiebt ohne Vorzeichen.
     */
    static final class Mulberry32 implements DoubleSupplier {
        private int state;

        Mulberry32(int seed) { state = seed; }

        @Override
        public double getAsDouble() {
            state += 0x6d2b79f5;
            int t = state;
            t = (t ^ (t >>> 15)) * (t | 1);
            t ^= t + (t ^ (t >>> 7)) * (t | 61);
            return ((t ^ (t >>> 14)) & 0xFFFFFFFFL) / 4294967296.0; // als vorzeichenlose Zahl lesen
        }
    }

    static List<Dot> scatter(Mesh mesh, double spacing, DoubleSupplier rand) {
        double[] pos = mesh.positions();
        int[] indices = mesh.indices();
        int triCount = indices.length / 3;
        double[] cumulative = new double[triCount]; // Fläche aller Dreiecke bis einschließlich t
        double[] normals = new double[triCount * 3];
        double area = 0;
        for (int t = 0; t < triCount; t++) {
            int a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
            double ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
            double vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
            // Kreuzprodukt: seine Länge ist die doppelte Dreiecksfläche, seine Richtung die Normale.
            double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            double len = Math.sqrt(cx * cx + cy * cy + cz * cz);
            area += len / 2;
            cumulative[t] = area;
            if (len > 0) {
                normals[t * 3] = cx / len;
                normals[t * 3 + 1] = cy / len;
                normals[t * 3 + 2] = cz / len;
            }
        }
        List<Dot> dots = new ArrayList<>();
        if (!(area > 0) || !(spacing > 0)) return dots; // auch NaN landet hier

        // Obergrenzen, damit die Schleife sicher endet: Auf eine Fläche passen etwa area / spacing² Punkte;
        // gegen Ende trifft fast jeder Wurf einen belegten Platz, deshalb ist nach 4 Würfen je Platz Schluss.
        int cap = (int) Math.ceil(1.2 * area / (spacing * spacing)) + 1;
        long maxThrows = cap * 4L;

        // Gitter mit Zellen so breit wie der Abstand: Ein störender Nachbar kann dann nur in der eigenen
        // oder einer der 26 angrenzenden Zellen liegen. Ohne Gitter müsste jeder Wurf gegen ALLE Punkte
        // geprüft werden (quadratisch).
        Map<Long, List<Integer>> grid = new HashMap<>();
        double minDist2 = spacing * spacing; // Quadrate vergleichen spart die Wurzel

        for (long i = 0; i < maxThrows && dots.size() < cap; i++) {
            // Die Reihenfolge der drei rand-Aufrufe ist fest: sie zu ändern, verschiebt alle Punkte.
            // Dreieck wählen: große Dreiecke öfter. Erstes t mit cumulative[t] >= target.
            double target = rand.getAsDouble() * area;
            int lo = 0, hi = triCount - 1;
            while (lo < hi) {
                int mid = (lo + hi) >>> 1;
                if (cumulative[mid] < target) lo = mid + 1; else hi = mid;
            }
            // Punkt im Dreieck. Die WURZEL ist nötig: ohne sie würden sich die Punkte an der Ecke a häufen.
            double s = Math.sqrt(rand.getAsDouble());
            double q = rand.getAsDouble();
            double wa = 1 - s, wb = s * (1 - q), wc = s * q; // drei Gewichte, Summe 1
            int a = indices[lo * 3] * 3, b = indices[lo * 3 + 1] * 3, c = indices[lo * 3 + 2] * 3;
            double x = pos[a] * wa + pos[b] * wb + pos[c] * wc;
            double y = pos[a + 1] * wa + pos[b + 1] * wb + pos[c + 1] * wc;
            double z = pos[a + 2] * wa + pos[b + 2] * wb + pos[c + 2] * wc;
            double nx = normals[lo * 3], ny = normals[lo * 3 + 1], nz = normals[lo * 3 + 2];

            // Math.floor, nicht (int)-Abschneiden: bei negativen Koordinaten wären sonst die Zellen um 0
            // doppelt so breit.
            int ix = (int) Math.floor(x / spacing), iy = (int) Math.floor(y / spacing), iz = (int) Math.floor(z / spacing);
            boolean free = true;
            search:
            for (int dx = -1; dx <= 1; dx++) for (int dy = -1; dy <= 1; dy++) for (int dz = -1; dz <= 1; dz++) {
                for (int j : grid.getOrDefault(cellKey(ix + dx, iy + dy, iz + dz), List.of())) {
                    Dot d = dots.get(j);
                    double ex = d.x() - x, ey = d.y() - y, ez = d.z() - z;
                    // Nur Punkte auf DERSELBEN Seite zählen (Normalen zeigen in dieselbe Halbkugel). Bei einer
                    // dünnen Wand lägen Vorder- und Rückseite sonst näher als spacing und eine Seite bliebe leer.
                    if (ex * ex + ey * ey + ez * ez < minDist2 && d.nx() * nx + d.ny() * ny + d.nz() * nz > 0) {
                        free = false;
                        break search;
                    }
                }
            }
            if (!free) continue;

            grid.computeIfAbsent(cellKey(ix, iy, iz), k -> new ArrayList<>()).add(dots.size());
            dots.add(new Dot(x, y, z, nx, ny, nz, lo));
        }
        return dots;
    }

    /**
     * Drei Zellnummern in einen long packen (je 21 Bit). Reicht für rund ±1 Million Zellen je Achse; darüber
     * teilen sich weit entfernte Zellen einen Schlüssel, was nur ein paar überflüssige Vergleiche kostet.
     */
    private static long cellKey(int ix, int iy, int iz) {
        return ((long) (ix & 0x1FFFFF) << 42) | ((long) (iy & 0x1FFFFF) << 21) | (iz & 0x1FFFFF);
    }

    // --- Demo: eine dünne Wand, 2 x 2 groß, Vorderseite bei z = 0, Rückseite bei z = -0.05 ---
    public static void main(String[] args) {
        Mesh wall = new Mesh(
            new double[] {0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, /* Rückseite */ 0, 0, -0.05, 2, 0, -0.05, 2, 2, -0.05, 0, 2, -0.05},
            // Umlaufsinn bestimmt die Normale: vorne gegen den Uhrzeigersinn (+z), hinten andersherum (-z).
            new int[] {0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6});
        double spacing = 0.2;

        List<Dot> dots = scatter(wall, spacing, new Mulberry32(42));
        long front = dots.stream().filter(d -> d.nz() > 0).count();
        // Ganzzahlige Prüfsumme (auf Tausendstel), damit sich die Sprachfassungen vergleichen lassen.
        long checksum = dots.stream().mapToLong(d -> (long) Math.floor(d.x() * 1000) + (long) Math.floor(d.y() * 1000)).sum();
        System.out.println("dots=" + dots.size() + " front=" + front + " back=" + (dots.size() - front) + " checksum=" + checksum);

        double closestSameSide = Double.MAX_VALUE, closestOtherSide = Double.MAX_VALUE;
        for (int i = 0; i < dots.size(); i++) for (int j = i + 1; j < dots.size(); j++) {
            Dot a = dots.get(i), b = dots.get(j);
            double dist = Math.sqrt(Math.pow(a.x() - b.x(), 2) + Math.pow(a.y() - b.y(), 2) + Math.pow(a.z() - b.z(), 2));
            if (a.nz() * b.nz() > 0) closestSameSide = Math.min(closestSameSide, dist);
            else closestOtherSide = Math.min(closestOtherSide, dist);
        }
        check(closestSameSide >= spacing, "Mindestabstand auf derselben Seite eingehalten");
        check(closestOtherSide < spacing, "Vorder- und Rückseite behindern sich nicht");
        // 4 Flächeneinheiten je Seite: bei Abstand 0.2 passen grob 60 bis 100 Punkte auf jede.
        check(front > 50 && dots.size() - front > 50 && dots.size() <= 241, "plausible Anzahl");
        check(dots.stream().allMatch(d -> d.x() >= 0 && d.x() <= 2 && d.y() >= 0 && d.y() <= 2), "alle Punkte liegen auf der Fläche");

        // Records vergleichen feldweise, deshalb genügt equals auf den Listen.
        check(scatter(wall, spacing, new Mulberry32(42)).equals(dots), "gleicher Seed, gleiche Punkte");
        check(scatter(wall, spacing, new Mulberry32(43)).get(0).x() != dots.get(0).x(), "anderer Seed, andere Punkte");
        Mesh flat = new Mesh(new double[] {0, 0, 0, 1, 0, 0, 2, 0, 0}, new int[] {0, 1, 2});
        check(scatter(flat, spacing, new Mulberry32(1)).isEmpty(), "entartetes Dreieck: nichts");
        System.out.println("ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }
}

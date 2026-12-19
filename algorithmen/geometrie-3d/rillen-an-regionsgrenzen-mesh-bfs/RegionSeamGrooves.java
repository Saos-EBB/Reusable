/*
 * Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos² (Java-Fassung)
 *
 * Wozu:      Ein Modell ist in Regionen eingeteilt (Bausatz-Teile, Länder, Zonen). Die Grenzen sollen als
 *            weiche Rille sichtbar werden, die genau der Grenze folgt. Dazu braucht jeder Eckpunkt seinen
 *            Abstand zur nächsten Grenze, gemessen über die Fläche.
 * Ablauf:    1. Nachbarliste je Eckpunkt aus den Dreiecken.
 *            2. Saat: Eckpunkte mit einem Nachbarn anderer Region (Abstand 0).
 *            3. Multi-source BFS, nur in der eigenen Region, nur bis `width` Kanten.
 *            4. Entlang der negativen Normale eindrücken: Tiefe * cos²(d / (width + 1) * π/2).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript mit three.js, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java RegionSeamGrooves.java
 * Geprüft:   ja, am 2026-12-02 mit java RegionSeamGrooves.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung
 *
 * Abstand in Kanten statt in Metern: bei gleichmäßigem Netz reicht das, ohne Prioritätswarteschlange.
 * Bei sehr ungleichen Kantenlängen Dijkstra nehmen. Das Netz muss verschweißt sein (gemeinsame Ecken).
 */
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

public class RegionSeamGrooves {

    /** positions: x, y, z je Eckpunkt (wird verändert); region: Region je Eckpunkt. */
    record RegionMesh(double[] positions, int[] indices, int[] region) {}

    /** Flächengewichtete Eckpunkt-Normalen (Summe der Dreiecks-Kreuzprodukte, dann normiert). */
    static double[] vertexNormals(double[] p, int[] indices) {
        double[] n = new double[p.length];
        for (int t = 0; t + 2 < indices.length; t += 3) {
            int a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
            double ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
            double vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
            double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            for (int i : new int[] {a, b, c}) { n[i] += cx; n[i + 1] += cy; n[i + 2] += cz; }
        }
        for (int i = 0; i < n.length; i += 3) {
            double len = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
            if (len == 0) len = 1;
            n[i] /= len; n[i + 1] /= len; n[i + 2] /= len;
        }
        return n;
    }

    /** Abstand jedes Eckpunkts zur nächsten Regionsgrenze in Kanten; Infinity = weiter als width. */
    static double[] borderDistance(RegionMesh mesh, int width) {
        int count = mesh.positions().length / 3;
        int[] idx = mesh.indices(), region = mesh.region();
        List<List<Integer>> adj = new ArrayList<>(count);
        for (int i = 0; i < count; i++) adj.add(new ArrayList<>());
        for (int t = 0; t + 2 < idx.length; t += 3) {
            int a = idx[t], b = idx[t + 1], c = idx[t + 2];
            adj.get(a).addAll(List.of(b, c)); // Doppelte stören nicht
            adj.get(b).addAll(List.of(a, c));
            adj.get(c).addAll(List.of(a, b));
        }
        double[] dist = new double[count];
        Arrays.fill(dist, Double.POSITIVE_INFINITY);
        List<Integer> queue = new ArrayList<>();
        for (int a = 0; a < count; a++) {
            final int fa = a;
            if (adj.get(a).stream().anyMatch(b -> region[b] != region[fa])) { dist[a] = 0; queue.add(a); }
        }
        // Liste als Warteschlange mit Lesezeiger (ArrayDeque ginge auch).
        for (int head = 0; head < queue.size(); head++) {
            int a = queue.get(head);
            if (dist[a] >= width) continue;
            for (int b : adj.get(a)) {
                // Nur in der eigenen Region weiter: jede Seite der Grenze bekommt ihre eigene Rillenhälfte.
                if (region[b] == region[a] && dist[b] > dist[a] + 1) { dist[b] = dist[a] + 1; queue.add(b); }
            }
        }
        return dist;
    }

    /** Rillen eindrücken; liefert den Abstand je Eckpunkt. */
    static double[] carveSeams(RegionMesh mesh, double depth, int width) {
        double[] dist = borderDistance(mesh, width);
        double[] nrm = vertexNormals(mesh.positions(), mesh.indices()); // Normalen VOR dem Eindrücken
        double[] p = mesh.positions();
        for (int i = 0; i < dist.length; i++) {
            if (!(dist[i] <= width)) continue;
            double c = Math.cos(dist[i] / (width + 1) * Math.PI / 2);
            double s = depth * c * c;
            p[i * 3] -= nrm[i * 3] * s;
            p[i * 3 + 1] -= nrm[i * 3 + 1] * s;
            p[i * 3 + 2] -= nrm[i * 3 + 2] * s;
        }
        return dist;
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    public static void main(String[] args) {
        // Ebene aus N x N Eckpunkten (Normale +z). Region: drei Streifen, die Grenze dazwischen verläuft schräg.
        int N = 24;
        double[] positions = new double[N * N * 3];
        int[] region = new int[N * N];
        int[] indices = new int[(N - 1) * (N - 1) * 6];
        for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) {
            int i = y * N + x;
            positions[i * 3] = x;
            positions[i * 3 + 1] = y;
            double k = x + y / 2.0;
            region[i] = k < 9 ? 0 : k < 20 ? 1 : 2;
        }
        int w = 0;
        for (int y = 0; y < N - 1; y++) for (int x = 0; x < N - 1; x++) {
            int i = y * N + x;
            for (int v : new int[] {i, i + 1, i + N + 1, i, i + N + 1, i + N}) indices[w++] = v; // gegen den Uhrzeigersinn: Normale +z
        }
        int WIDTH = 3;
        double DEPTH = 1;
        double[] dist = carveSeams(new RegionMesh(positions, indices, region), DEPTH, WIDTH);

        String shades = "@%#*+=-:. ";
        for (int y = 0; y < N; y += 2) {
            StringBuilder row = new StringBuilder();
            for (int x = 0; x < N; x++) {
                double z = positions[(y * N + x) * 3 + 2];
                row.append(shades.charAt(Math.min(9, (int) Math.floor((z + DEPTH) * 9.99))));
            }
            System.out.println(row);
        }

        int seeds = 0, touched = 0;
        for (int i = 0; i < N * N; i++) {
            double z = positions[i * 3 + 2];
            if (dist[i] == 0) { seeds++; check(Math.abs(z + DEPTH) < 1e-12, "an der Grenze volle Tiefe"); }
            if (dist[i] > WIDTH) check(z == 0, "außerhalb der Breite unverändert");
            if (z != 0) touched++;
        }
        // Profil: Abstand 0..3 ergibt Tiefen 1, cos²(π/8), cos²(π/4), cos²(3π/8), danach 0. Streng fallend.
        double[] profile = new double[4];
        for (int d = 0; d < 4; d++) {
            double c = Math.cos((double) d / (WIDTH + 1) * Math.PI / 2);
            profile[d] = c * c;
        }
        int[] perDistance = new int[4];
        for (int i = 0; i < N * N; i++) {
            if (dist[i] <= WIDTH) {
                int d = (int) dist[i];
                perDistance[d]++;
                check(Math.abs(-positions[i * 3 + 2] - profile[d]) < 1e-12, "cos²-Profil");
            }
        }
        check(Arrays.stream(perDistance).allMatch(c -> c > 0) && profile[0] > profile[1] && profile[2] > profile[3],
                "alle Abstände kommen vor, weich auslaufend");
        // Jede Seite hat ihre eigene Rillenhälfte: Saaten in beiden Regionen einer Grenze.
        Set<Integer> seedRegions = new HashSet<>();
        for (int i = 0; i < N * N; i++) if (dist[i] == 0) seedRegions.add(region[i]);
        check(seedRegions.size() == 3, "Saaten in allen Regionen");
        System.out.println("seeds=" + seeds + " touched=" + touched + " perDistance=" + perDistance[0] + ","
                + perDistance[1] + "," + perDistance[2] + "," + perDistance[3]);
        System.out.println("ok");
    }
}

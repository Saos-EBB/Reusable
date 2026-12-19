/*
 * Mesh verkleinern durch Vertex-Clustering auf einem Gitter
 * Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering legt ein
 *            Würfelgitter über das Modell und fasst alle Eckpunkte in derselben Zelle zu einem zusammen.
 *            Schnell (ein Durchlauf, O(n)), dafür ohne Rücksicht auf Details.
 * Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck) -> float[], 9 Werte je Dreieck.
 *            2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / grid.
 *            3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
 *            4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
 *            5. Als binäres STL zurückschreiben.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js (JavaScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 21)
 * Starten:   java VertexClustering.java
 * Geprüft:   ja, am 2026-11-15 mit java VertexClustering.java
 */
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class VertexClustering {
    /** Indiziertes Netz: jede Ecke einmal in positions (x,y,z hintereinander), Dreiecke als Index-Tripel. */
    record Mesh(float[] positions, int[] indices, double cellSize) {
        int vertexCount() { return positions.length / 3; }
        int faceCount() { return indices.length / 3; }
    }

    /** Zellkoordinaten als Schlüssel. Ein record hat equals/hashCode nach Inhalt und taugt direkt für die HashMap. */
    private record CellKey(long x, long y, long z) {}

    private static final class Cell {
        double sumX, sumY, sumZ;
        int count;
        int vertexIndex = -1;
    }

    /** Dem Kopf ist nicht zu trauen; verlässlich ist nur 84 + 50 * Anzahl == Dateigröße. */
    static float[] readBinaryStl(byte[] data) {
        // ByteBuffer ist ab Werk BIG_ENDIAN, STL ist Little-Endian. Ohne order() kommt Zahlenmüll heraus.
        ByteBuffer buf = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        // Die Anzahl ist ein uint32; Java kennt kein unsigned int, darum als long lesen.
        long count = data.length >= 84 ? Integer.toUnsignedLong(buf.getInt(80)) : -1;
        if (data.length != 84 + count * 50)
            throw new IllegalArgumentException("kein gültiges Binär-STL: " + data.length + " Byte, Kopf meldet " + count + " Dreiecke");
        float[] corners = new float[(int) count * 9];
        for (int t = 0; t < count; t++) {
            int base = 84 + t * 50 + 12;   // +12: Normale überspringen
            for (int k = 0; k < 9; k++) corners[t * 9 + k] = buf.getFloat(base + k * 4);
        }
        return corners;
    }

    /**
     * Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse.
     * Die Zellgröße kommt aus der eigenen Ausdehnung des Netzes, darum bedeutet grid = 64 bei jedem Modell dasselbe,
     * egal in welcher Einheit die Datei vorliegt. Vorher NICHT zentrieren oder skalieren.
     * Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
     */
    static Mesh decimate(float[] corners, double grid) {
        double[] lo = {Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY};
        double[] hi = {Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY};
        for (int i = 0; i < corners.length; i++) {
            lo[i % 3] = Math.min(lo[i % 3], corners[i]);
            hi[i % 3] = Math.max(hi[i % 3], corners[i]);
        }
        double extent = Math.max(hi[0] - lo[0], Math.max(hi[1] - lo[1], hi[2] - lo[2]));
        if (!(extent > 0)) throw new IllegalArgumentException("alle Ecken liegen auf einem Punkt (oder das Netz ist leer)");
        double cellSize = extent / grid;

        // Durchlauf 1: Ecken je Zelle aufsummieren und sich pro Ecke die Zelle merken.
        Map<CellKey, Cell> cells = new HashMap<>();
        Cell[] cellOfCorner = new Cell[corners.length / 3];
        for (int c = 0; c < cellOfCorner.length; c++) {
            float x = corners[c * 3], y = corners[c * 3 + 1], z = corners[c * 3 + 2];
            // Die Ecke genau am oberen Rand landet in Zelle "grid" statt "grid - 1"; in einer Map stört das nicht.
            CellKey key = new CellKey((long) Math.floor((x - lo[0]) / cellSize),
                                      (long) Math.floor((y - lo[1]) / cellSize),
                                      (long) Math.floor((z - lo[2]) / cellSize));
            Cell cell = cells.computeIfAbsent(key, k -> new Cell());
            cell.sumX += x;
            cell.sumY += y;
            cell.sumZ += z;
            cell.count++;
            cellOfCorner[c] = cell;
        }

        // Durchlauf 2: Dreiecke neu aufbauen. Zwei Ecken in derselben Zelle -> Dreieck entfällt (das ist die Verkleinerung).
        List<Cell> vertices = new ArrayList<>();
        List<Integer> indices = new ArrayList<>();
        for (int t = 0; t < cellOfCorner.length; t += 3) {
            Cell a = cellOfCorner[t], b = cellOfCorner[t + 1], c = cellOfCorner[t + 2];
            if (a == b || b == c || a == c) continue;   // == ist hier richtig: dieselbe Zelle ist dasselbe Objekt
            for (Cell cell : List.of(a, b, c)) {
                if (cell.vertexIndex < 0) {
                    cell.vertexIndex = vertices.size();
                    vertices.add(cell);
                }
                indices.add(cell.vertexIndex);
            }
        }
        if (indices.isEmpty()) throw new IllegalArgumentException("grid = " + grid + " ist zu grob: alle Dreiecke sind zusammengefallen");

        float[] positions = new float[vertices.size() * 3];
        for (int v = 0; v < vertices.size(); v++) {
            Cell cell = vertices.get(v);
            // Stellvertreter = MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche.
            positions[v * 3] = (float) (cell.sumX / cell.count);
            positions[v * 3 + 1] = (float) (cell.sumY / cell.count);
            positions[v * 3 + 2] = (float) (cell.sumZ / cell.count);
        }
        return new Mesh(positions, indices.stream().mapToInt(Integer::intValue).toArray(), cellSize);
    }

    /** Normale und Attribut bleiben 0 (ein neues byte[] ist genullt). */
    static byte[] writeBinaryStl(Mesh mesh, String header) {
        ByteBuffer buf = ByteBuffer.allocate(84 + mesh.faceCount() * 50).order(ByteOrder.LITTLE_ENDIAN);
        byte[] head = header.getBytes(StandardCharsets.US_ASCII);
        buf.put(head, 0, Math.min(head.length, 80));
        buf.putInt(80, mesh.faceCount());
        for (int f = 0; f < mesh.faceCount(); f++) {
            int base = 84 + f * 50 + 12;
            for (int c = 0; c < 3; c++) {
                int v = mesh.indices()[f * 3 + c] * 3;
                for (int k = 0; k < 3; k++) buf.putFloat(base + (c * 3 + k) * 4, mesh.positions()[v + k]);
            }
        }
        return buf.array();
    }

    // ---- Demo ----
    /** Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge. */
    static float[] makeTestMesh(int n, float scale) {
        float[] out = new float[n * n * 18];
        int p = 0;
        int[][] offsets = {{0, 0}, {1, 0}, {1, 1}, {0, 0}, {1, 1}, {0, 1}};
        for (int i = 0; i < n; i++) {
            for (int j = 0; j < n; j++) {
                for (int[] o : offsets) {
                    int a = i + o[0], b = j + o[1];
                    out[p++] = a * 0.25f * scale;
                    out[p++] = b * 0.25f * scale;
                    out[p++] = ((a * 7 + b * 3) % 5) * 0.1f * scale;
                }
            }
        }
        return out;
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        float[] mesh = makeTestMesh(40, 1);            // 3200 Dreiecke, 1681 Eckpunkte, Ausdehnung 10
        Mesh small = decimate(mesh, 8);                // Zellgröße 1.25
        check(small.cellSize() == 1.25, "Zellgröße");
        check(small.vertexCount() == 81, "9 x 9 Zellen, war " + small.vertexCount());
        check(small.faceCount() == 128, "128 Dreiecke, war " + small.faceCount());
        for (int f = 0; f < small.indices().length; f += 3) {
            int a = small.indices()[f], b = small.indices()[f + 1], c = small.indices()[f + 2];
            check(a != b && b != c && a != c, "kein entartetes Dreieck");
        }

        // Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
        check(Arrays.equals(decimate(makeTestMesh(40, 1024), 8).indices(), small.indices()), "unabhängig von der Einheit");
        // Feineres Gitter -> mehr bleibt übrig.
        check(decimate(mesh, 20).vertexCount() > small.vertexCount(), "feiner = mehr");

        // Schreiben und wieder lesen.
        byte[] stl = writeBinaryStl(small, "demo");
        check(stl.length == 84 + 128 * 50, "Dateigröße");
        check(readBinaryStl(stl).length == 128 * 9, "wieder gelesen");
        try {
            readBinaryStl(Arrays.copyOf(stl, stl.length - 1));   // abgeschnittene Datei
            check(false, "muss werfen");
        } catch (IllegalArgumentException expected) { }
        System.out.println("ok: 3200 -> " + small.faceCount() + " Dreiecke, 1681 -> " + small.vertexCount() + " Vertices");
    }
}

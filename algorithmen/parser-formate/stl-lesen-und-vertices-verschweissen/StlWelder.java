/*
 * STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln
 *
 * Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
 *            sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
 *            Mesh: jede Ecke einmal (vertices), Dreiecke als Indizes darauf (faces).
 * Ablauf:    1. Datei als byte[] lesen (Files.readAllBytes, nicht als Text).
 *            2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
 *            3. Dreiecke lesen, Normalen überspringen.
 *            4. Bounding-Box bestimmen, zentrieren, einheitlich skalieren, optional z spiegeln.
 *            5. Ecken auf ein Raster runden und über eine HashMap auf Indizes abbilden.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js, dort JavaScript (Node)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java StlWelder.java [datei.stl]
 * Geprüft:   ja, am 2026-11-15 mit java StlWelder.java
 */
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class StlWelder {

    static final int HEADER_BYTES = 84;    // 80 Byte Freitext + uint32 Dreieckszahl
    static final int TRIANGLE_BYTES = 50;  // 12 Floats (Normale + 3 Ecken) + 2 Byte Attribut

    record Mesh(List<double[]> vertices, List<int[]> faces) { }

    /**
     * Rasterpunkt als Map-Schlüssel. Ein record bringt equals/hashCode über alle Felder mit.
     * Ein double[] oder long[] als Schlüssel ginge schief: Arrays vergleichen nur die Identität.
     */
    record GridPoint(long x, long y, long z) { }

    /** Liefert je Dreieck 9 Werte: x, y, z der drei Ecken. */
    static List<double[]> parse(byte[] data) {
        // ByteBuffer ist ab Werk Big-Endian, STL ist Little-Endian.
        ByteBuffer buffer = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        // Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
        // melden eine falsche Dreieckszahl. Verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
        // toUnsignedLong: Java kennt kein uint32, getInt würde große Zahlen negativ liefern.
        long count = data.length >= HEADER_BYTES ? Integer.toUnsignedLong(buffer.getInt(80)) : 0;

        List<double[]> triangles = new ArrayList<>();
        if (data.length >= HEADER_BYTES && data.length == HEADER_BYTES + count * TRIANGLE_BYTES) {
            for (int i = 0; i < count; i++) {
                int p = HEADER_BYTES + i * TRIANGLE_BYTES + 12; // +12: Normale überspringen
                double[] triangle = new double[9];
                for (int j = 0; j < 9; j++) triangle[j] = buffer.getFloat(p + j * 4);
                triangles.add(triangle);
            }
        } else {
            String text = new String(data, StandardCharsets.UTF_8);
            // Lieber abbrechen als still Müll liefern.
            if (!text.substring(0, Math.min(text.length(), 4096)).contains("facet")) {
                throw new IllegalArgumentException("weder binäres noch ASCII-STL (" + data.length + " Byte)");
            }
            // Alle "vertex x y z"-Zeilen sammeln und in Dreierpakete schneiden.
            List<Double> values = new ArrayList<>();
            for (String line : text.split("\n")) {
                String[] parts = line.trim().split("\\s+");
                if (parts[0].equals("vertex")) {
                    for (int k = 1; k <= 3; k++) values.add(Double.parseDouble(parts[k]));
                }
            }
            for (int i = 0; i + 8 < values.size(); i += 9) {
                double[] triangle = new double[9];
                for (int j = 0; j < 9; j++) triangle[j] = values.get(i + j);
                triangles.add(triangle);
            }
        }
        if (triangles.isEmpty()) throw new IllegalArgumentException("keine Dreiecke enthalten");
        return triangles;
    }

    /**
     * @param size  halbe Ausdehnung des Ergebnisses: 1.2 heißt, das Modell reicht von -1.2 bis +1.2
     * @param flipZ z spiegeln, falls Exportprogramm und Renderer die Tiefe verschieden herum zählen
     * @param steps Rasterschritte pro Einheit; 1000 = auf drei Nachkommastellen runden
     */
    static Mesh weld(List<double[]> triangles, double size, boolean flipZ, int steps) {
        double[] lo = {Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY};
        double[] hi = {Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY, Double.NEGATIVE_INFINITY};
        for (double[] triangle : triangles) {
            for (int j = 0; j < 9; j++) {
                lo[j % 3] = Math.min(lo[j % 3], triangle[j]);
                hi[j % 3] = Math.max(hi[j % 3], triangle[j]);
            }
        }
        double maxHalf = 0;
        double[] mid = new double[3];
        for (int k = 0; k < 3; k++) {
            mid[k] = (lo[k] + hi[k]) / 2;
            maxHalf = Math.max(maxHalf, (hi[k] - lo[k]) / 2);
        }
        // Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
        double scale = maxHalf > 0 ? size / maxHalf : 1;
        double[] sign = {1, 1, flipZ ? -1 : 1};

        // Schlüssel sind die ganzzahligen Rasterkoordinaten. Damit entfällt jeder Float-Vergleich
        // mit Toleranz: zwei Ecken sind genau dann gleich, wenn sie im selben Rasterpunkt landen.
        Mesh mesh = new Mesh(new ArrayList<>(), new ArrayList<>());
        Map<GridPoint, Integer> indexByPoint = new HashMap<>();
        for (double[] triangle : triangles) {
            int[] face = new int[3];
            for (int corner = 0; corner < 3; corner++) {
                long[] grid = new long[3];
                for (int k = 0; k < 3; k++) {
                    grid[k] = Math.round((triangle[corner * 3 + k] - mid[k]) * scale * sign[k] * steps);
                }
                // computeIfAbsent legt die Ecke nur an, wenn der Rasterpunkt neu ist.
                face[corner] = indexByPoint.computeIfAbsent(new GridPoint(grid[0], grid[1], grid[2]), point -> {
                    mesh.vertices().add(new double[] {grid[0] / (double) steps, grid[1] / (double) steps, grid[2] / (double) steps});
                    return mesh.vertices().size() - 1;
                });
            }
            mesh.faces().add(face);
        }
        return mesh;
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0) {
            Mesh mesh = weld(parse(Files.readAllBytes(Path.of(args[0]))), 1.2, true, 1000);
            System.out.println(mesh.faces().size() * 3 + " rohe Ecken -> " + mesh.vertices().size());
            return;
        }

        // Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
        float[][] tetra = {
                {0, 0, 0, 0, 2, 0, 2, 0, 0},
                {0, 0, 0, 2, 0, 0, 0, 0, 4},
                {2, 0, 0, 0, 2, 0, 0, 0, 4},
                {0, 0, 0, 0, 0, 4, 0, 2, 0}};

        ByteBuffer binary = ByteBuffer.allocate(HEADER_BYTES + tetra.length * TRIANGLE_BYTES).order(ByteOrder.LITTLE_ENDIAN);
        binary.put("solid sieht aus wie ASCII, ist aber binaer".getBytes(StandardCharsets.US_ASCII)); // der Header lügt
        binary.putInt(80, tetra.length);
        for (int i = 0; i < tetra.length; i++) {
            for (int j = 0; j < 9; j++) binary.putFloat(HEADER_BYTES + i * TRIANGLE_BYTES + 12 + j * 4, tetra[i][j]);
        }

        StringBuilder ascii = new StringBuilder("solid demo\n");
        for (float[] t : tetra) {
            ascii.append("facet normal 0 0 0\nouter loop\n");
            for (int c = 0; c < 3; c++) ascii.append("vertex ").append(t[c * 3]).append(' ').append(t[c * 3 + 1]).append(' ').append(t[c * 3 + 2]).append('\n');
            ascii.append("endloop\nendfacet\n");
        }
        ascii.append("endsolid demo\n");

        for (byte[] data : List.of(binary.array(), ascii.toString().getBytes(StandardCharsets.UTF_8))) {
            List<double[]> triangles = parse(data);
            check(triangles.size() == 4, "vier Dreiecke gelesen");
            Mesh mesh = weld(triangles, 1.2, true, 1000);
            check(mesh.vertices().size() == 4, "12 rohe Ecken werden zu 4");
            check(Arrays.deepToString(mesh.faces().toArray()).equals("[[0, 1, 2], [0, 2, 3], [2, 1, 3], [0, 3, 1]]"), "Flächen");
            // Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
            check(Arrays.equals(mesh.vertices().get(0), new double[] {-0.6, -0.6, 1.2}), "zentriert, skaliert, gespiegelt");
        }

        boolean rejected = false;
        try {
            parse(Arrays.copyOf(binary.array(), 100)); // abgeschnittene Datei
        } catch (IllegalArgumentException e) {
            rejected = true;
        }
        check(rejected, "kaputte Datei wird abgelehnt");
        System.out.println("ok");
    }
}

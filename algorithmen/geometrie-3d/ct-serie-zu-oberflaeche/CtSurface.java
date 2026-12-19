/*
 * CT-Volumen per Schwellwert in eine STL-Oberfläche wandeln (Kern des Verfahrens, ohne DICOM-Leser)
 * Wozu:      Ein CT ist ein Stapel Graustufenbilder, kein 3D-Modell. Alles, was dichter ist als ein Schwellwert
 *            (z. B. Knochen ab etwa 300 Hounsfield), wird zum Körper, dessen Hülle als Dreiecksnetz in ein STL geht.
 *            Diese Fassung zeigt die drei Rechenschritte auf einem Volumen im Speicher. Das Einlesen der
 *            DICOM-Dateien steht nur in der Python-Fassung (ct-serie-zu-oberflaeche.py).
 * Ablauf:    1. Volumen = Schichten gleicher Größe mit Rohwerten; Schwelle roh = (HU - Intercept) / Slope.
 *            2. Optional nur die größte zusammenhängende Struktur behalten (Flutfüllung, 6 Nachbarn), damit
 *               Tisch und Kopfstütze wegfallen.
 *            3. Marching Tetrahedra: jede Gitterzelle in 6 Tetraeder teilen, pro Tetraeder die Schnittfläche bilden.
 *            4. Binäres STL erzeugen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/dcm2stl.py (Python, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 21)
 * Starten:   java CtSurface.java
 * Geprüft:   ja, am 2026-11-15 mit java CtSurface.java (künstliches Volumen)
 *
 * Grenzen:   Nur CT (kalibrierte Skala), nicht MR. Die Dreiecke sind nicht einheitlich orientiert und tragen
 *            keine Normalen.
 */
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class CtSurface {
    /** slices[k][y * width + x] = Rohwert; zs = z-Position jeder Schicht in mm (aus der Datei, nicht aus dem Index). */
    record Volume(int width, int height, float[][] slices, double[] zs, double dx, double dy) {}

    record Point(double x, double y, double z) {}
    record Triangle(Point a, Point b, Point c) {}

    /**
     * Setzt alles über der Schwelle, was nicht zur größten Struktur gehört, auf airValue. Ändert das Volumen.
     * airValue ist der Rohwert von Luft (-1000 HU), nicht irgendein sehr negativer Wert: er geht in die
     * Interpolation ein, wenn eine Zelle eine behaltene und eine verworfene Ecke hat.
     * Liefert {Anzahl Strukturen, Voxel der größten}.
     */
    static int[] keepLargestComponent(Volume vol, float threshold, float airValue) {
        int w = vol.width(), h = vol.height(), nz = vol.slices().length, plane = w * h;
        int[] label = new int[plane * nz];               // 0 = noch nicht besucht
        List<Integer> sizes = new ArrayList<>(List.of(0));
        ArrayDeque<Integer> stack = new ArrayDeque<>();
        int[] offsets = {-1, 1, -w, w, -plane, plane};

        for (int start = 0; start < label.length; start++) {
            if (label[start] != 0 || vol.slices()[start / plane][start % plane] < threshold) continue;
            int id = sizes.size(), count = 0;
            label[start] = id;
            stack.push(start);
            // Flutfüllung mit eigenem Stapel statt Rekursion: eine große Struktur sprengt sonst den Aufrufstapel.
            while (!stack.isEmpty()) {
                int i = stack.pop();
                count++;
                int x = i % w, y = (i / w) % h, k = i / plane;
                boolean[] allowed = {x > 0, x < w - 1, y > 0, y < h - 1, k > 0, k < nz - 1};
                for (int d = 0; d < 6; d++) {
                    if (!allowed[d]) continue;
                    int n = i + offsets[d];
                    if (label[n] == 0 && vol.slices()[n / plane][n % plane] >= threshold) {
                        label[n] = id;                   // beim EINLEGEN markieren, sonst landet ein Voxel mehrfach im Stapel
                        stack.push(n);
                    }
                }
            }
            sizes.add(count);
        }
        if (sizes.size() == 1) return new int[] {0, 0};
        int best = 1;
        for (int id = 2; id < sizes.size(); id++) if (sizes.get(id) > sizes.get(best)) best = id;
        for (int i = 0; i < label.length; i++)
            if (label[i] != 0 && label[i] != best) vol.slices()[i / plane][i % plane] = airValue;
        return new int[] {sizes.size() - 1, sizes.get(best)};
    }

    // Jeder Würfel wird in 6 Tetraeder zerlegt, die alle die Raumdiagonale 0-6 teilen. Warum nicht Marching Cubes:
    // dort braucht man eine Tabelle mit 256 Fällen, einige davon mehrdeutig (falsch gewählt = Löcher). Ein Tetraeder
    // hat nur drei Fälle. Weil alle Würfel dieselbe Diagonale nehmen, passen Nachbarzellen lückenlos zusammen.
    // Preis: etwa doppelt so viele Dreiecke.
    private static final int[][] CUBE_CORNERS = {{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 1}, {1, 1, 1}, {0, 1, 1}};
    private static final int[][] TETRAHEDRA = {{0, 1, 2, 6}, {0, 2, 3, 6}, {0, 3, 7, 6}, {0, 7, 4, 6}, {0, 4, 5, 6}, {0, 5, 1, 6}};

    static List<Triangle> marchingTetrahedra(Volume vol, float threshold) {
        int w = vol.width();
        List<Triangle> out = new ArrayList<>();
        double[] f = new double[8];
        Point[] pts = new Point[8];
        for (int k = 0; k < vol.slices().length - 1; k++) {
            for (int y = 0; y < vol.height() - 1; y++) {
                for (int x = 0; x < w - 1; x++) {
                    int insideCount = 0;
                    for (int c = 0; c < 8; c++) {
                        int[] o = CUBE_CORNERS[c];
                        f[c] = vol.slices()[k + o[2]][(y + o[1]) * w + x + o[0]] - threshold;   // >= 0 heißt "drin"
                        if (f[c] >= 0) insideCount++;
                    }
                    if (insideCount == 0 || insideCount == 8) continue;   // keine Fläche in dieser Zelle (der Normalfall)
                    for (int c = 0; c < 8; c++) {
                        int[] o = CUBE_CORNERS[c];
                        pts[c] = new Point((x + o[0]) * vol.dx(), (y + o[1]) * vol.dy(), vol.zs()[k + o[2]]);
                    }
                    for (int[] tet : TETRAHEDRA) {
                        int[] in = Arrays.stream(tet).filter(i -> f[i] >= 0).toArray();
                        int[] ex = Arrays.stream(tet).filter(i -> f[i] < 0).toArray();
                        if (in.length == 1) {
                            emit(out, cut(f, pts, in[0], ex[0]), cut(f, pts, in[0], ex[1]), cut(f, pts, in[0], ex[2]));
                        } else if (in.length == 3) {
                            emit(out, cut(f, pts, in[0], ex[0]), cut(f, pts, in[1], ex[0]), cut(f, pts, in[2], ex[0]));
                        } else if (in.length == 2) {   // zwei drin, zwei draußen: Viereck aus zwei Dreiecken
                            Point q0 = cut(f, pts, in[0], ex[0]), q1 = cut(f, pts, in[0], ex[1]);
                            Point q2 = cut(f, pts, in[1], ex[1]), q3 = cut(f, pts, in[1], ex[0]);
                            emit(out, q0, q1, q2);
                            emit(out, q0, q2, q3);
                        }
                    }
                }
            }
        }
        return out;
    }

    /** Punkt auf der Kante i -> o, an dem der Wert genau die Schwelle trifft. Immer von innen nach außen rechnen:
     *  so liefert dieselbe Kante in jeder Nachbarzelle bitgleich denselben Punkt, und die Fläche bleibt dicht. */
    private static Point cut(double[] f, Point[] pts, int i, int o) {
        double t = f[i] / (f[i] - f[o]);
        Point a = pts[i], b = pts[o];
        return new Point(a.x() + t * (b.x() - a.x()), a.y() + t * (b.y() - a.y()), a.z() + t * (b.z() - a.z()));
    }

    /** Liegt eine Ecke GENAU auf der Schwelle, fallen Schnittpunkte zusammen. Dreiecke ohne Fläche weglassen. */
    private static void emit(List<Triangle> out, Point a, Point b, Point c) {
        if (a.equals(b) || b.equals(c) || a.equals(c)) return;
        out.add(new Triangle(a, b, c));
    }

    /** Normale und Attribut bleiben 0. ByteBuffer ist ab Werk BIG_ENDIAN, STL ist Little-Endian. */
    static byte[] toBinaryStl(List<Triangle> triangles) {
        ByteBuffer buf = ByteBuffer.allocate(84 + triangles.size() * 50).order(ByteOrder.LITTLE_ENDIAN);
        buf.putInt(80, triangles.size());
        int p = 84;
        for (Triangle t : triangles) {
            p += 12;
            for (Point v : List.of(t.a(), t.b(), t.c())) {
                buf.putFloat(p, (float) v.x()).putFloat(p + 4, (float) v.y()).putFloat(p + 8, (float) v.z());
                p += 12;
            }
            p += 2;
        }
        return buf.array();
    }

    // ---- Demo ----
    /** Künstlicher "Patient": eine Kugel (Knochen) und darüber eine getrennte Platte (Tisch). Rohwerte wie bei
     *  einem CT mit Intercept -1024: roh = HU + 1024. */
    static Volume makeTestVolume() {
        int width = 24, height = 24, depth = 20;
        float[][] slices = new float[depth][width * height];
        double[] zs = new double[depth];
        for (int k = 0; k < depth; k++) {
            zs[k] = k * 1.5;
            for (int y = 0; y < height; y++) {
                for (int x = 0; x < width; x++) {
                    int d2 = (x - 12) * (x - 12) + (y - 12) * (y - 12) + (k - 9) * (k - 9);
                    boolean table = k == 18 && x >= 4 && x <= 19 && y >= 4 && y <= 19;
                    slices[k][y * width + x] = table ? 1500 : Math.max(0, 2000 - 12 * d2);
                }
            }
        }
        return new Volume(width, height, slices, zs, 1, 1);
    }

    /** Geschlossene Fläche: jede Kante gehört zu einer geraden Zahl von Dreiecken (normalerweise genau zwei). */
    static boolean isClosed(List<Triangle> triangles) {
        Map<List<Point>, Integer> edges = new HashMap<>();
        for (Triangle t : triangles) {
            Point[] p = {t.a(), t.b(), t.c()};
            for (int i = 0; i < 3; i++) {
                Point a = p[i], b = p[(i + 1) % 3];
                // Kante ohne Richtung: die beiden Enden in eine feste Reihenfolge bringen.
                boolean swap = Arrays.compare(new double[] {a.x(), a.y(), a.z()}, new double[] {b.x(), b.y(), b.z()}) > 0;
                edges.merge(swap ? List.of(b, a) : List.of(a, b), 1, Integer::sum);
            }
        }
        return edges.values().stream().allMatch(n -> n % 2 == 0);
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        float intercept = -1024, slope = 1;
        float threshold = (300 - intercept) / slope;   // einmal die Schwelle umrechnen statt jedes Voxel
        float air = (-1000 - intercept) / slope;
        check(threshold == 1324, "Schwelle in Rohwerten");

        Volume vol = makeTestVolume();
        List<Triangle> withTable = marchingTetrahedra(vol, threshold);
        check(withTable.size() == 10680, "mit Tisch: " + withTable.size());

        int[] parts = keepLargestComponent(vol, threshold, air);
        check(parts[0] == 2 && parts[1] == 1791, "zwei Strukturen, Kugel = 1791 Voxel");
        List<Triangle> triangles = marchingTetrahedra(vol, threshold);
        check(triangles.size() == 6336, "ohne Tisch: " + triangles.size());
        check(isClosed(triangles) && isClosed(withTable), "Fläche ist geschlossen");
        double zMax = triangles.stream().flatMap(t -> List.of(t.a(), t.b(), t.c()).stream()).mapToDouble(Point::z).max().orElseThrow();
        check(zMax < 17 * 1.5, "die Platte bei z = 27 mm ist weg");

        check(toBinaryStl(triangles).length == 84 + 50 * 6336, "STL-Größe");
        System.out.println("ok: " + triangles.size() + " Dreiecke (mit Tisch " + withTable.size() + ")");
    }
}

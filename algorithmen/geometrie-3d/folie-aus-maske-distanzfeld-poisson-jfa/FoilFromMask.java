/*
 * Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe und Nähte per Jump Flooding
 * (Java-Fassung)
 *
 * Wozu:      Ein Umriss (Buchstabe, Logo, Fläche) soll aussehen wie eine aufgeblasene Folie: in der Mitte
 *            gewölbt, am Rand verschweißt, mit Falten, die von der Naht nach innen laufen. Daraus wird
 *            eine Höhen- und eine Faltentextur für einen Shader (oder ein Relief für den 3D-Druck).
 * Ablauf:    1. Exaktes euklidisches Distanzfeld (Felzenszwalb/Huttenlocher, zwei 1D-Durchläufe über
 *               untere Parabel-Hüllen, O(n)); damit die Maske um `grow` Pixel verbreitern (Schweißnaht).
 *            2. Höhe: Poisson-Gleichung Δh = -1 in der Maske, h = 0 außerhalb, Gauß-Seidel mit
 *               Überrelaxation (SOR, omega 1.88).
 *            3. Nächster Randpunkt je Pixel per Jump Flooding (Schritte N/2, N/4 … 1, je 8 Nachbarn).
 *            4. Falten: Rauschen am Randpunkt lesen, so bleibt der Wert entlang Rand → innen konstant.
 * Herkunft:  eigenes Projekt (privat): src/intro/balloon-field.worker.ts (TypeScript im Web Worker, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java FoilFromMask.java
 * Geprüft:   ja, am 2026-12-02 mit java FoilFromMask.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung
 *
 * Höhe und Falten liegen wie im Original in float (Float32Array): gerechnet wird in double, gespeichert
 * gerundet. Deshalb steht in den Formeln unten überall ein double-Zwischenwert; float + float würde in float
 * rechnen und andere Zahlen geben als die anderen Fassungen.
 * Grenze: JFA ist nicht immer exakt (selten ein Pixel daneben, bei sehr schmalen Formen). Für Falten egal;
 * wer exakte Randpunkte braucht, nimmt einen zweiten JFA-Lauf mit Schritt 1 ("JFA+1") oder Brute Force.
 */
import java.util.Arrays;
import java.util.Locale;

public class FoilFromMask {

    static final double INF = 1e20;

    // --- 1. Distanzfeld (Felzenszwalb) -----------------------------------------------------------------
    // f: Kosten je Stelle (0 = Saat, INF = keine). d bekommt min_q' ((q - q')² + f[q']).
    // v: Stellen der Parabeln in der unteren Hülle, z: Grenzen zwischen ihnen. Puffer kommen von außen,
    // damit die Zeilen- und Spaltendurchläufe nichts neu anlegen.
    static void edt1d(double[] f, int n, double[] d, int[] v, double[] z) {
        int k = 0;
        v[0] = 0; z[0] = -INF; z[1] = INF;
        for (int q = 1; q < n; q++) {
            double s;
            // Schnittpunkt der neuen Parabel mit der obersten der Hülle; liegt er links von deren Beginn,
            // ist die oberste ganz verdeckt und fliegt raus.
            for (;;) {
                int r = v[k];
                s = (f[q] + (double) q * q - (f[r] + (double) r * r)) / (2.0 * q - 2.0 * r);
                if (s > z[k] || k == 0) break;
                k--;
            }
            if (s <= z[k]) { // k == 0 und trotzdem verdeckt: die neue Parabel ersetzt die erste
                v[0] = q; z[0] = -INF; z[1] = INF;
                continue;
            }
            k++; v[k] = q; z[k] = s; z[k + 1] = INF;
        }
        k = 0;
        for (int q = 0; q < n; q++) {
            while (z[k + 1] < q) k++;
            int r = v[k];
            d[q] = (double) (q - r) * (q - r) + f[r];
        }
    }

    /** Quadrierter Abstand jedes Pixels zum nächsten Saat-Pixel (seed[i] = 1). Erst Spalten, dann Zeilen. */
    static double[] distanceSquared(byte[] seed, int W, int H) {
        double[] grid = new double[W * H];
        for (int i = 0; i < W * H; i++) grid[i] = seed[i] != 0 ? 0 : INF;
        int m = Math.max(W, H);
        double[] f = new double[m], d = new double[m], z = new double[m + 1];
        int[] v = new int[m];
        for (int x = 0; x < W; x++) {
            for (int y = 0; y < H; y++) f[y] = grid[y * W + x];
            edt1d(f, H, d, v, z);
            for (int y = 0; y < H; y++) grid[y * W + x] = d[y];
        }
        for (int y = 0; y < H; y++) {
            for (int x = 0; x < W; x++) f[x] = grid[y * W + x];
            edt1d(f, W, d, v, z);
            for (int x = 0; x < W; x++) grid[y * W + x] = d[x];
        }
        return grid;
    }

    /** Maske um grow Pixel verbreitern (runde Ecken, nicht quadratisch wie bei einem Box-Filter). */
    static byte[] dilate(byte[] mask, int W, int H, double grow) {
        double[] d = distanceSquared(mask, W, H);
        byte[] out = new byte[W * H];
        for (int i = 0; i < W * H; i++) out[i] = (byte) (d[i] <= grow * grow ? 1 : 0);
        return out;
    }

    // --- 2. Poisson-Höhe per SOR -----------------------------------------------------------------------
    /** Löst Δh = -1 in der Maske (Rand und Außen bleiben 0) und normiert auf Maximum 1. */
    static float[] poissonHeight(byte[] mask, int W, int H, int sweeps, double omega) {
        float[] h = new float[W * H];
        for (int it = 0; it < sweeps; it++) {
            // Der äußerste Bildrand wird nie angefasst: dort gilt h = 0, auch wenn die Maske bis an den Rand geht.
            for (int y = 1; y < H - 1; y++) {
                for (int x = 1; x < W - 1; x++) {
                    int i = y * W + x;
                    if (mask[i] == 0) continue;
                    // Gauß-Seidel-Wert (Mittel der Nachbarn + Quelle/4), omega > 1 schießt bewusst darüber hinaus.
                    double gs = ((double) h[i - 1] + h[i + 1] + h[i - W] + h[i + W] + 1) / 4;
                    double hi = h[i];
                    h[i] = (float) (hi + omega * (gs - hi));
                }
            }
        }
        double top = 0;
        for (int i = 0; i < W * H; i++) if (h[i] > top) top = h[i];
        if (top > 0) for (int i = 0; i < W * H; i++) h[i] = (float) (h[i] / top);
        return h;
    }

    // --- 3. Nächster Randpunkt per Jump Flooding -------------------------------------------------------
    /** Randpixel: in der Maske, aber mindestens ein 4-Nachbar außerhalb (oder am Bildrand). */
    static boolean isRim(byte[] mask, int W, int H, int x, int y) {
        int i = y * W + x;
        if (mask[i] == 0) return false;
        if (x == 0 || y == 0 || x == W - 1 || y == H - 1) return true;
        return !(mask[i - 1] != 0 && mask[i + 1] != 0 && mask[i - W] != 0 && mask[i + W] != 0);
    }

    record Rim(int[] rx, int[] ry) {}

    /** Für jedes Maskenpixel die Koordinate seines (fast) nächsten Randpixels; -1 außerhalb der Maske. */
    static Rim nearestRim(byte[] mask, int W, int H) {
        int[] rx = new int[W * H], ry = new int[W * H];
        Arrays.fill(rx, -1);
        Arrays.fill(ry, -1);
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
            if (isRim(mask, W, H, x, y)) { rx[y * W + x] = x; ry[y * W + x] = y; }
        }
        int step = 1;
        while (step * 2 < Math.max(W, H)) step *= 2; // erster Schritt: halbe Bildgröße (aufgerundet auf 2^k)
        int[][] dirs = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, -1}, {1, -1}, {-1, 1}};
        for (; step >= 1; step >>= 1) {
            // In place (Quelle macht es auch so): Werte aus diesem Durchlauf dürfen schon weitergereicht werden,
            // das beschleunigt eher, als dass es schadet.
            for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
                int i = y * W + x;
                if (mask[i] == 0) continue;
                int bx = rx[i], by = ry[i];
                long best = bx < 0 ? Long.MAX_VALUE : (long) (bx - x) * (bx - x) + (long) (by - y) * (by - y);
                for (int[] dir : dirs) {
                    int a = x + dir[0] * step, b = y + dir[1] * step;
                    if (a < 0 || b < 0 || a >= W || b >= H) continue;
                    int o = b * W + a;
                    if (rx[o] < 0) continue;
                    long dist = (long) (rx[o] - x) * (rx[o] - x) + (long) (ry[o] - y) * (ry[o] - y);
                    if (dist < best) { best = dist; bx = rx[o]; by = ry[o]; }
                }
                rx[i] = bx; ry[i] = by;
            }
        }
        return new Rim(rx, ry);
    }

    // --- 4. Falten: Rauschen am Randpunkt lesen --------------------------------------------------------
    static double hash(double i, double salt) {
        double v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
        return v - Math.floor(v);
    }

    static double h2(double a, double b) { return hash(a * 57 + b * 131, 9); }

    static double valueNoise(double x, double y) {
        double i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j;
        double u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
        return (h2(i, j) * (1 - u) + h2(i + 1, j) * u) * (1 - v) + (h2(i, j + 1) * (1 - u) + h2(i + 1, j + 1) * u) * v;
    }

    /** 0..1 je Maskenpixel: schmale Grate (1 - |2a-1|) aus feinem Rauschen, gewichtet mit grobem Rauschen. */
    static float[] creases(byte[] mask, int W, int H, Rim rim, double scale) {
        float[] out = new float[W * H];
        for (int i = 0; i < W * H; i++) {
            int x = rim.rx()[i], y = rim.ry()[i];
            if (mask[i] == 0 || x < 0) continue;
            double a = valueNoise(x * 0.13 / scale, y * 0.13 / scale);
            double b = valueNoise(x * 0.045 / scale + 3, y * 0.045 / scale);
            out[i] = (float) ((1 - Math.abs(2 * a - 1)) * (0.35 + 0.65 * b));
        }
        return out;
    }

    record Foil(byte[] mask, float[] height, Rim rim, float[] crease) {}

    /** Alles zusammen: Glyphenmaske rein, Höhe und Falten raus (je 0..1). */
    static Foil foilFromMask(byte[] glyph, int W, int H, double grow, int sweeps) {
        byte[] mask = dilate(glyph, W, H, grow);
        float[] height = poissonHeight(mask, W, H, sweeps, 1.88);
        Rim rim = nearestRim(mask, W, H);
        return new Foil(mask, height, rim, creases(mask, W, H, rim, 1));
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    static long seed = 7;

    /** Park-Miller; long statt double, gleiche Zahlen wie die anderen Fassungen. */
    static double rnd() {
        seed = (seed * 16807) % 2147483647;
        return (double) seed / 2147483647;
    }

    public static void main(String[] args) {
        // Ein "L" als Glyphe, 48 x 32 Pixel.
        int W = 48, H = 32;
        byte[] glyph = new byte[W * H];
        for (int y = 6; y < 26; y++) for (int x = 8; x < 16; x++) glyph[y * W + x] = 1;
        for (int y = 18; y < 26; y++) for (int x = 8; x < 38; x++) glyph[y * W + x] = 1;

        Foil foil = foilFromMask(glyph, W, H, 2, 300);
        String shades = " .:-=+*#%@";
        for (int y = 0; y < H; y += 2) {
            StringBuilder row = new StringBuilder();
            for (int x = 0; x < W; x++)
                row.append(foil.mask()[y * W + x] != 0 ? shades.charAt(Math.min(9, (int) Math.floor(foil.height()[y * W + x] * 9.99))) : ' ');
            System.out.println(row.toString().stripTrailing());
        }

        // EDT gegen Brute Force auf zufälliger Maske (fester Seed, damit alle Fassungen dieselbe Maske bauen).
        int RW = 23, RH = 17;
        byte[] pts = new byte[RW * RH];
        for (int i = 0; i < RW * RH; i++) pts[i] = (byte) (rnd() < 0.04 ? 1 : 0);
        pts[5] = 1; // mindestens eine Saat
        double[] edt = distanceSquared(pts, RW, RH);
        boolean edtOk = true;
        for (int y = 0; y < RH; y++) for (int x = 0; x < RW; x++) {
            double best = Double.POSITIVE_INFINITY;
            for (int i = 0; i < RW * RH; i++)
                if (pts[i] != 0) best = Math.min(best, (i % RW - x) * (i % RW - x) + (i / RW - y) * (i / RW - y));
            if (edt[y * RW + x] != best) edtOk = false;
        }
        check(edtOk, "Distanzfeld exakt wie Brute Force");

        // JFA gegen Brute Force: Abstand zum gefundenen Randpunkt vs. echter kleinster Abstand.
        int exact = 0, inside = 0;
        double worst = 0;
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
            int i = y * W + x;
            if (foil.mask()[i] == 0) continue;
            inside++;
            int best = Integer.MAX_VALUE;
            for (int b = 0; b < H; b++) for (int a = 0; a < W; a++)
                if (isRim(foil.mask(), W, H, a, b)) best = Math.min(best, (a - x) * (a - x) + (b - y) * (b - y));
            int dx = foil.rim().rx()[i] - x, dy = foil.rim().ry()[i] - y;
            int got = dx * dx + dy * dy;
            if (got == best) exact++;
            worst = Math.max(worst, Math.sqrt(got) - Math.sqrt(best));
        }
        check((double) exact / inside > 0.98 && worst < 1.5, "Jump Flooding fast exakt");

        // Poisson: außen 0, innen > 0, das Maximum liegt in der Ecke des L (dort ist die Form am breitesten).
        float[] height = foil.height();
        int peak = 0;
        for (int i = 1; i < W * H; i++) if (height[i] > height[peak]) peak = i;
        check(height[0] == 0 && height[peak] == 1, "Höhe normiert, außen 0");
        check(peak % W < 20 && peak / W > 14, "höchste Stelle in der Ecke des L");
        double creaseSum = 0;
        for (float c : foil.crease()) creaseSum += c;
        check(creaseSum > 0, "Falten vorhanden");
        System.out.println(String.format(Locale.ROOT, "inside=%d jfaExact=%d peak=%d,%d creaseSum=%.2f",
                inside, exact, peak % W, peak / W, creaseSum));
        System.out.println("ok");
    }
}

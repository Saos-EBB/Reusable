/*
 * Gleich breite, gewundene Linien aus einem Rauschfeld: Wert durch Gradientenbetrag teilen (Java-Fassung)
 *
 * Wozu:      Lange, gewundene Linien ohne Kurven zu zeichnen (Furchen, Risse, Adern, Flussläufe): die Nulllinien
 *            eines Rauschfelds. "Wert nahe 0" allein macht sie in flachen Gegenden dick und fleckig, in steilen
 *            haarfein. Wert / Steigung ist der ungefähre Abstand zur Linie, damit wird sie überall gleich breit.
 * Ablauf:    1. Feld v(x, y) auswerten (Perlin-Rauschen mit Seed, leicht in sich verzerrt).
 *            2. Steigung |∇v| per Vorwärtsdifferenzen mit kleinem Schritt h.
 *            3. Abstand ≈ v / max(|∇v|, minSlope) (Untergrenze gegen Kleckse in flachen Mulden).
 *            4. Linienstärke = exp(-(Abstand / Breite)²).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, 3D-Rauschen; hier 2D und nach Java übertragen)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java EvenWidthNoiseLines.java
 * Geprüft:   ja, am 2026-12-02 mit java EvenWidthNoiseLines.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung (gleicher Seed, mulberry32 bitgleich)
 */
import java.util.Locale;
import java.util.function.DoubleBinaryOperator;
import java.util.function.DoubleSupplier;

public class EvenWidthNoiseLines {

    /** Ein Feld v(x, y). */
    interface Field extends DoubleBinaryOperator {}

    // mulberry32 (siehe Eintrag seed-rng-mulberry32). int rechnet von selbst modulo 2^32, >>> statt >>.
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

    static double gradient(int h, double x, double y) {
        switch (h & 7) { // 8 Richtungen
            case 0: return x + y; case 1: return -x + y; case 2: return x - y; case 3: return -x - y;
            case 4: return x; case 5: return -x; case 6: return y; default: return -y;
        }
    }

    static double fade(double t) { return t * t * t * (t * (t * 6 - 15) + 10); }

    /** Klassisches 2D-Perlin-Rauschen (Werte etwa -1..1) mit gemischter Permutation aus einem Seed. */
    static Field perlin2(int seed) {
        DoubleSupplier rnd = mulberry32(seed);
        int[] p = new int[256];
        for (int i = 0; i < 256; i++) p[i] = i;
        for (int i = 255; i > 0; i--) {
            int j = (int) Math.floor(rnd.getAsDouble() * (i + 1));
            int tmp = p[i]; p[i] = p[j]; p[j] = tmp;
        }
        int[] perm = new int[512];
        for (int i = 0; i < 512; i++) perm[i] = p[i & 255];
        return (x, y) -> {
            int X = (int) Math.floor(x) & 255, Y = (int) Math.floor(y) & 255;
            double xf = x - Math.floor(x), yf = y - Math.floor(y);
            double u = fade(xf), v = fade(yf);
            int aa = perm[perm[X] + Y], ab = perm[perm[X] + Y + 1], ba = perm[perm[X + 1] + Y], bb = perm[perm[X + 1] + Y + 1];
            double x1 = gradient(aa, xf, yf) + u * (gradient(ba, xf - 1, yf) - gradient(aa, xf, yf));
            double x2 = gradient(ab, xf, yf - 1) + u * (gradient(bb, xf - 1, yf - 1) - gradient(ab, xf, yf - 1));
            return x1 + v * (x2 - x1);
        };
    }

    /** Feld leicht in sich selbst verzerren (domain warp): die Nulllinien werden länger und gewundener. */
    static Field warped(Field noise, double amount, double scale) {
        return (x, y) -> noise.applyAsDouble(x + amount * noise.applyAsDouble(x * scale + 3, y * scale),
                y + amount * noise.applyAsDouble(x * scale, y * scale + 9));
    }

    static Field warped(Field noise) { return warped(noise, 0.9, 0.45); }

    /** Naiv: nur der Wert. Breite schwankt mit der Steigung des Felds. */
    static double naiveLine(Field f, double x, double y, double width) {
        double d = f.applyAsDouble(x, y) / width;
        return Math.exp(-(d * d));
    }

    /** Gleich breit: Wert / Steigung ist der Abstand zur Nulllinie. */
    static double evenLine(Field f, double x, double y, double width, double minSlope, double h) {
        double v = f.applyAsDouble(x, y);
        double slope = Math.hypot(f.applyAsDouble(x + h, y) - v, f.applyAsDouble(x, y + h) - v) / h;
        double d = v / Math.max(slope, minSlope) / width;
        return Math.exp(-(d * d));
    }

    static double evenLine(Field f, double x, double y, double width) { return evenLine(f, x, y, width, 0.25, 0.01); }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    /** Wie viele von 10000 Proben über x in 0..1 liegen über 0.5. */
    static double lineWidth(DoubleBinaryOperator line, double y) {
        int n = 0;
        for (int i = 0; i < 10000; i++) if (line.applyAsDouble(i / 10000.0, y) > 0.5) n++;
        return n / 10000.0;
    }

    public static void main(String[] args) {
        // 1. Messbar: Feld mit gerader Nulllinie bei x = 0.5, Steigung 0.5 oben bis 2.5 unten.
        Field ramp = (x, y) -> (x - 0.5) * (0.5 + 2 * y);
        double W0 = 0.05;
        DoubleBinaryOperator naive = (x, y) -> naiveLine(ramp, x, y, W0);
        DoubleBinaryOperator even = (x, y) -> evenLine(ramp, x, y, W0);
        double naiveRatio = lineWidth(naive, 0) / lineWidth(naive, 1);
        double evenRatio = lineWidth(even, 0) / lineWidth(even, 1);
        check(naiveRatio > 4, "naiv: flach = fünfmal so breit");
        check(Math.abs(evenRatio - 1) < 0.02, "geteilt: gleich breit");
        System.out.println(String.format(Locale.ROOT, "Breite oben/unten: naiv %.2f, geteilt %.2f", naiveRatio, evenRatio));

        // 2. Zum Ansehen: dasselbe Rauschfeld, links naiv, rechts gleich breit.
        Field field = warped(perlin2(7));
        String shades = " .:-=+*#%@";
        double sx = 0.11, sy = 0.22; // eine Textzelle ist etwa doppelt so hoch wie breit
        for (int r = 0; r < 18; r++) {
            StringBuilder left = new StringBuilder(), right = new StringBuilder();
            for (int c = 0; c < 38; c++) {
                left.append(shades.charAt(Math.min(9, (int) Math.floor(naiveLine(field, c * sx, r * sy, 0.08) * 9.99))));
                right.append(shades.charAt(Math.min(9, (int) Math.floor(evenLine(field, c * sx, r * sy, 0.08) * 9.99))));
            }
            System.out.println(left + " | " + right);
        }
        System.out.println("ok");
    }
}

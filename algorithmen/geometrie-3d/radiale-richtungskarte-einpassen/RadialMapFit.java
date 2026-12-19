/*
 * Ein Modell in einen Hohlraum einpassen: radiale Richtungskarte (Radius je Richtung), bilinear mit Azimut-Wrap
 * (Java-Fassung)
 *
 * Wozu:      Ein Modell (Inhalt) soll in eine Hülle anderer Form passen: überall nah an der Wand, nie hindurch.
 *            Beide Formen werden als "wie weit reicht sie in jede Richtung" um einen Mittelpunkt beschrieben,
 *            dann wird je Richtung skaliert.
 * Ablauf:    1. Karte: Raster über Polarwinkel θ (NT Zeilen) und Azimut φ (NP Spalten, läuft im Kreis).
 *            2. Aus Punkten bauen: weitester Punkt je Zelle (Inhalt) bzw. nächster (Hülle), Löcher aus Nachbarn
 *               füllen, glätten (Hülle nur absenkend).
 *            3. Nachschlagen bilinear: θ am Pol geklemmt, φ über die Naht.
 *            4. Einpassen: voll = Wand * Rand / Inhalt; Faktor = min(voll, Median * (voll / Median)^warp).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, hier nach Java übertragen; Hüllen-Karte konservativ)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java RadialMapFit.java
 * Geprüft:   ja, am 2026-12-02 mit java RadialMapFit.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung
 *
 * Grenze: funktioniert für sternförmige Formen (vom Mittelpunkt aus sieht man jede Stelle der Oberfläche).
 * Überhänge und Taschen kennt eine Radius-Karte nicht. Mit beiden Karten als OUTER (wie in der Quelle)
 * ragt der Inhalt in der Demo trotz margin 0.96 um 1,4 % durch die Wand; die Gegenprobe zeigt das.
 * Math.hypot gibt es in Java nur mit zwei Argumenten; len3 rechnet sqrt(x² + y² + z²). Das kann in der
 * letzten Stelle von JS-Math.hypot abweichen, an der Ausgabe (3 Nachkommastellen) ändert es nichts.
 */
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.function.Function;

public class RadialMapFit {

    record RadialMap(int nt, int np, double[] r) {}

    enum Kind { OUTER, INNER }

    /** p: neuer Punkt; s: lokaler Faktor (z. B. für Radien von Kugeln). */
    record Fitted(double[] p, double s) {}

    static double clamp(double x, double lo, double hi) { return Math.min(Math.max(x, lo), hi); }
    static long jsRound(double x) { return (long) Math.floor(x + 0.5); } // wie Math.round in JS
    static double len3(double[] v) { return Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); }

    /** Kontinuierliche Zellkoordinate einer Richtung (Einheitsvektor). Zellmitten liegen auf ganzen Zahlen. */
    static double[] cellOf(RadialMap m, double[] d) {
        double t = Math.acos(clamp(d[1], -1, 1)) / Math.PI * m.nt() - 0.5;
        double p = ((Math.atan2(d[0], d[2]) / (Math.PI * 2)) % 1 + 1) % 1 * m.np();
        return new double[] {t, p};
    }

    /** Radius in Richtung d, bilinear; φ läuft über die Naht, θ wird geklemmt. */
    static double radiusAt(RadialMap m, double[] d) {
        double[] tp = cellOf(m, d);
        double t = tp[0], p = tp[1];
        int nt = m.nt(), np = m.np();
        double[] r = m.r();
        int t0 = Math.min(Math.max((int) Math.floor(t), 0), nt - 1), t1 = Math.min(t0 + 1, nt - 1);
        double ft = clamp(t - t0, 0, 1);
        int p0 = (int) Math.floor(p) % np, p1 = (p0 + 1) % np;
        double fp = p - Math.floor(p);
        return (r[t0 * np + p0] * (1 - fp) + r[t0 * np + p1] * fp) * (1 - ft)
                + (r[t1 * np + p0] * (1 - fp) + r[t1 * np + p1] * fp) * ft;
    }

    /**
     * Karte aus einer Punktwolke um c: Löcher füllen, smooth Mal glätten.
     * OUTER (für den Inhalt): weitester Punkt je Zelle, frei geglättet.
     * INNER (für die Hülle): nächster Punkt je Zelle, Glätten darf nur absenken. So unterschätzt die
     * Karte die Wand eher, und der Inhalt bleibt drinnen (in der Quelle beide OUTER: bis gut 1 % durch die Wand).
     */
    static RadialMap buildRadialMap(List<double[]> points, double[] c, int nt, int np, Kind kind, int smooth) {
        boolean inner = kind == Kind.INNER;
        double[] r = new double[nt * np];
        Arrays.fill(r, Double.NaN);
        RadialMap m = new RadialMap(nt, np, r);
        for (double[] q : points) {
            double[] v = {q[0] - c[0], q[1] - c[1], q[2] - c[2]};
            double len = len3(v);
            if (len == 0) continue;
            double[] tp = cellOf(m, new double[] {v[0] / len, v[1] / len, v[2] / len});
            int k = (int) (Math.min(Math.max(jsRound(tp[0]), 0), nt - 1) * np + jsRound(tp[1]) % np);
            // NaN-sicher: "nicht größer-gleich" bzw. "nicht kleiner-gleich" trifft auch leere Zellen
            if (inner ? !(r[k] <= len) : !(r[k] >= len)) r[k] = len;
        }
        for (int pass = 0; pass < nt + np; pass++) { // jede Runde füllt einen Ring um die bekannten Zellen
            int holes = 0;
            double[] next = r.clone();
            for (int t = 0; t < nt; t++) for (int p = 0; p < np; p++) {
                if (!Double.isNaN(r[t * np + p])) continue;
                holes++;
                double sum = 0;
                int n = 0;
                for (double x : new double[] {at(m, t - 1, p), at(m, t + 1, p), at(m, t, p - 1), at(m, t, p + 1)})
                    if (!Double.isNaN(x)) { sum += x; n++; }
                if (n > 0) next[t * np + p] = sum / n;
            }
            System.arraycopy(next, 0, r, 0, r.length);
            if (holes == 0) break;
        }
        if (Arrays.stream(r).anyMatch(Double::isNaN)) throw new IllegalStateException("keine Punkte: Karte bleibt leer");
        for (int pass = 0; pass < smooth; pass++) {
            double[] next = r.clone();
            for (int t = 0; t < nt; t++) for (int p = 0; p < np; p++) {
                double avg = (at(m, t, p) * 4 + at(m, t - 1, p) + at(m, t + 1, p) + at(m, t, p - 1) + at(m, t, p + 1)) / 8;
                next[t * np + p] = inner ? Math.min(at(m, t, p), avg) : avg;
            }
            System.arraycopy(next, 0, r, 0, r.length);
        }
        return m;
    }

    static RadialMap buildRadialMap(List<double[]> points, double[] c, int nt, int np, Kind kind) {
        return buildRadialMap(points, c, nt, np, kind, 3);
    }

    /** Zelle mit geklemmtem θ und umlaufendem φ. */
    static double at(RadialMap m, int t, int p) {
        return m.r()[Math.min(Math.max(t, 0), m.nt() - 1) * m.np() + ((p + m.np()) % m.np())];
    }

    /** Abbildung Inhalt → Hülle. */
    static Function<double[], Fitted> makeFit(RadialMap content, double[] contentCenter, RadialMap shell, double[] shellCenter,
                                              double margin, double warp) {
        double[] ratios = new double[content.r().length];
        for (int i = 0; i < ratios.length; i++) ratios[i] = shell.r()[i] * margin / content.r()[i];
        Arrays.sort(ratios);
        double median = ratios[ratios.length >> 1]; // gleiche Rasterung beider Karten vorausgesetzt
        return q -> {
            double[] v = {q[0] - contentCenter[0], q[1] - contentCenter[1], q[2] - contentCenter[2]};
            double len = len3(v);
            if (len == 0) len = 1e-6;
            double[] d = {v[0] / len, v[1] / len, v[2] / len};
            double full = radiusAt(shell, d) * margin / radiusAt(content, d);
            double s = Math.min(full, median * Math.pow(full / median, warp));
            return new Fitted(new double[] {shellCenter[0] + d[0] * len * s, shellCenter[1] + d[1] * len * s,
                    shellCenter[2] + d[2] * len * s}, s);
        };
    }

    static Function<double[], Fitted> makeFit(RadialMap content, double[] contentCenter, RadialMap shell, double[] shellCenter) {
        return makeFit(content, contentCenter, shell, shellCenter, 0.96, 0.5);
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    /** Gleichmäßige Richtungen ohne Zufall (Fibonacci-Kugel). */
    static List<double[]> directions(int n) {
        List<double[]> out = new ArrayList<>();
        double golden = Math.PI * (3 - Math.sqrt(5));
        for (int i = 0; i < n; i++) {
            double y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), a = i * golden;
            out.add(new double[] {Math.cos(a) * r, y, Math.sin(a) * r});
        }
        return out;
    }

    // Hülle: Ellipsoid mit einer Delle oben, Mittelpunkt verschoben. Inhalt: kleine Kugel mit zwei Ausbuchtungen.
    static double shellR(double[] d) {
        return 1 / len3(new double[] {d[0] / 1.3, d[1] / 1.0, d[2] / 1.6}) * (1 - 0.15 * Math.pow(Math.max(0, d[1]), 4));
    }

    static double contentR(double[] d) {
        double a = d[0] - 0.8, b = d[2] + 0.9;
        return 0.5 * (1 + 0.3 * Math.exp(-(a * a + d[1] * d[1]) * 4) + 0.2 * Math.exp(-(b * b) * 6));
    }

    static final double[] SC = {0.2, -0.1, 0.3}, CC = {0, 0, 0};

    /** Wie weit reicht der eingepasste Punkt relativ zur echten Wand? */
    static double fillOf(Function<double[], Fitted> f, double[] d) {
        double c = contentR(d);
        double[] p = f.apply(new double[] {d[0] * c, d[1] * c, d[2] * c}).p();
        double[] v = {p[0] - SC[0], p[1] - SC[1], p[2] - SC[2]};
        double len = len3(v);
        return len / shellR(new double[] {v[0] / len, v[1] / len, v[2] / len});
    }

    public static void main(String[] args) {
        List<double[]> dirs = directions(4000);
        List<double[]> shellPoints = new ArrayList<>(), contentPoints = new ArrayList<>();
        for (double[] d : dirs) {
            double s = shellR(d), c = contentR(d);
            shellPoints.add(new double[] {SC[0] + d[0] * s, SC[1] + d[1] * s, SC[2] + d[2] * s});
            contentPoints.add(new double[] {d[0] * c, d[1] * c, d[2] * c});
        }
        RadialMap shell = buildRadialMap(shellPoints, SC, 16, 32, Kind.INNER);
        RadialMap content = buildRadialMap(contentPoints, CC, 16, 32, Kind.OUTER);
        Function<double[], Fitted> fit = makeFit(content, CC, shell, SC);

        // Wrap: knapp links und knapp rechts der Naht (φ = 0) liefert dasselbe.
        double eps = 1e-7;
        double left = radiusAt(shell, new double[] {-Math.sin(eps), 0, Math.cos(eps)});
        double right = radiusAt(shell, new double[] {Math.sin(eps), 0, Math.cos(eps)});
        check(Math.abs(left - right) < 1e-5, "keine Naht bei φ = 0");

        double worst = 0, sum = 0, before = 0;
        for (double[] d : dirs) {
            double fill = fillOf(fit, d);
            worst = Math.max(worst, fill);
            sum += fill;
        }
        for (double[] d : dirs) before += contentR(d) / shellR(d);
        before /= dirs.size();
        System.out.println(String.format(Locale.ROOT, "Füllung vorher %.3f, nachher Mittel %.3f, größte %.3f",
                before, sum / dirs.size(), worst));
        check(worst <= 1.0, "kein Punkt durch die Wand");
        check(sum / dirs.size() > 0.8, "im Mittel nah an der Wand");
        // Gegenprobe mit der Quell-Variante (Hülle ebenfalls OUTER): dort ragen Punkte durch die Wand.
        Function<double[], Fitted> fitOuter = makeFit(content, CC, buildRadialMap(shellPoints, SC, 16, 32, Kind.OUTER), SC);
        double worstOuter = 0;
        for (double[] d : dirs) worstOuter = Math.max(worstOuter, fillOf(fitOuter, d));
        System.out.println(String.format(Locale.ROOT, "Hülle als 'outer' wie in der Quelle: größte %.3f", worstOuter));
        check(worstOuter > 1, "Gegenprobe: ohne inner geht es durch die Wand");
        boolean failed = false;
        try { buildRadialMap(List.of(), CC, 4, 8, Kind.OUTER); } catch (IllegalStateException e) { failed = true; }
        check(failed, "leere Punktwolke: Fehler statt NaN-Karte");
        System.out.println("ok");
    }
}

/*
 * Gleich breite, gewundene Linien aus einem Rauschfeld: Wert durch Gradientenbetrag teilen (C#-Fassung)
 *
 * Wozu:      Lange, gewundene Linien ohne Kurven zu zeichnen (Furchen, Risse, Adern, Flussläufe): die Nulllinien
 *            eines Rauschfelds. "Wert nahe 0" allein macht sie in flachen Gegenden dick und fleckig, in steilen
 *            haarfein. Wert / Steigung ist der ungefähre Abstand zur Linie, damit wird sie überall gleich breit.
 * Ablauf:    1. Feld v(x, y) auswerten (Perlin-Rauschen mit Seed, leicht in sich verzerrt).
 *            2. Steigung |∇v| per Vorwärtsdifferenzen mit kleinem Schritt h.
 *            3. Abstand ≈ v / max(|∇v|, minSlope) (Untergrenze gegen Kleckse in flachen Mulden).
 *            4. Linienstärke = exp(-(Abstand / Breite)²).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, 3D-Rauschen; hier 2D und nach C# übertragen)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Gleicher Seed und mulberry32
 *            wie die anderen Fassungen, erwartete erste Zeile: Breite oben/unten: naiv 5.00, geteilt 1.01
 */
#nullable enable
using System;
using System.Globalization;
using System.Text;

public static class EvenWidthNoiseLines
{
    public delegate double Field(double x, double y);

    // mulberry32 (siehe Eintrag seed-rng-mulberry32). uint rechnet von selbst modulo 2^32 (unchecked).
    static Func<double> Mulberry32(uint seed)
    {
        uint s = seed;
        return () =>
        {
            unchecked
            {
                s += 0x6d2b79f5u;
                uint t = s;
                t = (t ^ (t >> 15)) * (t | 1u);
                t ^= t + (t ^ (t >> 7)) * (t | 61u);
                return (t ^ (t >> 14)) / 4294967296.0;
            }
        };
    }

    static double Grad(int h, double x, double y) => (h & 7) switch // 8 Richtungen
    {
        0 => x + y, 1 => -x + y, 2 => x - y, 3 => -x - y,
        4 => x, 5 => -x, 6 => y, _ => -y,
    };

    static double Fade(double t) => t * t * t * (t * (t * 6 - 15) + 10);

    /// <summary>Klassisches 2D-Perlin-Rauschen (Werte etwa -1..1) mit gemischter Permutation aus einem Seed.</summary>
    public static Field Perlin2(uint seed)
    {
        var rnd = Mulberry32(seed);
        var p = new int[256];
        for (int i = 0; i < 256; i++) p[i] = i;
        for (int i = 255; i > 0; i--)
        {
            int j = (int)Math.Floor(rnd() * (i + 1));
            (p[i], p[j]) = (p[j], p[i]);
        }
        var perm = new int[512];
        for (int i = 0; i < 512; i++) perm[i] = p[i & 255];
        return (x, y) =>
        {
            int X = (int)Math.Floor(x) & 255, Y = (int)Math.Floor(y) & 255;
            double xf = x - Math.Floor(x), yf = y - Math.Floor(y);
            double u = Fade(xf), v = Fade(yf);
            int aa = perm[perm[X] + Y], ab = perm[perm[X] + Y + 1], ba = perm[perm[X + 1] + Y], bb = perm[perm[X + 1] + Y + 1];
            double x1 = Grad(aa, xf, yf) + u * (Grad(ba, xf - 1, yf) - Grad(aa, xf, yf));
            double x2 = Grad(ab, xf, yf - 1) + u * (Grad(bb, xf - 1, yf - 1) - Grad(ab, xf, yf - 1));
            return x1 + v * (x2 - x1);
        };
    }

    /// <summary>Feld leicht in sich selbst verzerren (domain warp): die Nulllinien werden länger und gewundener.</summary>
    public static Field Warped(Field noise, double amount = 0.9, double scale = 0.45) =>
        (x, y) => noise(x + amount * noise(x * scale + 3, y * scale), y + amount * noise(x * scale, y * scale + 9));

    /// <summary>Naiv: nur der Wert. Breite schwankt mit der Steigung des Felds.</summary>
    public static double NaiveLine(Field f, double x, double y, double width)
    {
        double d = f(x, y) / width;
        return Math.Exp(-(d * d));
    }

    /// <summary>Gleich breit: Wert / Steigung ist der Abstand zur Nulllinie.</summary>
    public static double EvenLine(Field f, double x, double y, double width, double minSlope = 0.25, double h = 0.01)
    {
        double v = f(x, y);
        double dx = f(x + h, y) - v, dy = f(x, y + h) - v;
        double slope = Math.Sqrt(dx * dx + dy * dy) / h; // .NET hat kein Math.Hypot für double
        double d = v / Math.Max(slope, minSlope) / width;
        return Math.Exp(-(d * d));
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    /// <summary>Wie viele von 10000 Proben über x in 0..1 liegen über 0.5.</summary>
    static double LineWidth(Func<double, double, double> line, double y)
    {
        int n = 0;
        for (int i = 0; i < 10000; i++) if (line(i / 10000.0, y) > 0.5) n++;
        return n / 10000.0;
    }

    public static void Main()
    {
        // 1. Messbar: Feld mit gerader Nulllinie bei x = 0.5, Steigung 0.5 oben bis 2.5 unten.
        Field ramp = (x, y) => (x - 0.5) * (0.5 + 2 * y);
        const double W0 = 0.05;
        Func<double, double, double> naive = (x, y) => NaiveLine(ramp, x, y, W0);
        Func<double, double, double> even = (x, y) => EvenLine(ramp, x, y, W0);
        double naiveRatio = LineWidth(naive, 0) / LineWidth(naive, 1);
        double evenRatio = LineWidth(even, 0) / LineWidth(even, 1);
        Check(naiveRatio > 4, "naiv: flach = fünfmal so breit");
        Check(Math.Abs(evenRatio - 1) < 0.02, "geteilt: gleich breit");
        Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "Breite oben/unten: naiv {0:F2}, geteilt {1:F2}", naiveRatio, evenRatio));

        // 2. Zum Ansehen: dasselbe Rauschfeld, links naiv, rechts gleich breit.
        Field field = Warped(Perlin2(7));
        const string shades = " .:-=+*#%@";
        const double sx = 0.11, sy = 0.22; // eine Textzelle ist etwa doppelt so hoch wie breit
        for (int r = 0; r < 18; r++)
        {
            var left = new StringBuilder();
            var right = new StringBuilder();
            for (int c = 0; c < 38; c++)
            {
                left.Append(shades[Math.Min(9, (int)Math.Floor(NaiveLine(field, c * sx, r * sy, 0.08) * 9.99))]);
                right.Append(shades[Math.Min(9, (int)Math.Floor(EvenLine(field, c * sx, r * sy, 0.08) * 9.99))]);
            }
            Console.WriteLine($"{left} | {right}");
        }
        Console.WriteLine("ok");
    }
}

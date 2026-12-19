/*
 * Ein Modell in einen Hohlraum einpassen: radiale Richtungskarte (Radius je Richtung), bilinear mit Azimut-Wrap
 * (C#-Fassung)
 *
 * Wozu:      Ein Modell (Inhalt) soll in eine Hülle anderer Form passen: überall nah an der Wand, nie hindurch.
 *            Beide Formen werden als "wie weit reicht sie in jede Richtung" um einen Mittelpunkt beschrieben,
 *            dann wird je Richtung skaliert.
 * Ablauf:    1. Karte: Raster über Polarwinkel θ (NT Zeilen) und Azimut φ (NP Spalten, läuft im Kreis).
 *            2. Aus Punkten bauen: weitester Punkt je Zelle (Inhalt) bzw. nächster (Hülle), Löcher aus Nachbarn
 *               füllen, glätten (Hülle nur absenkend).
 *            3. Nachschlagen bilinear: θ am Pol geklemmt, φ über die Naht.
 *            4. Einpassen: voll = Wand * Rand / Inhalt; Faktor = min(voll, Median * (voll / Median)^warp).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, hier nach C# übertragen; Hüllen-Karte konservativ)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Erwartete Ausgabe wie die
 *            anderen Fassungen: Füllung vorher 0.446, nachher Mittel 0.880, größte 0.967 / größte 1.014 / ok
 *
 * Grenze: funktioniert für sternförmige Formen (vom Mittelpunkt aus sieht man jede Stelle der Oberfläche).
 * Überhänge und Taschen kennt eine Radius-Karte nicht. Mit beiden Karten als Outer (wie in der Quelle)
 * ragt der Inhalt in der Demo trotz margin 0.96 um 1,4 % durch die Wand; die Gegenprobe zeigt das.
 * Math.Round rundet in .NET halb auf gerade; JsRound unten rundet wie Math.round in JS halb nach oben.
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

public sealed record RadialMap(int Nt, int Np, double[] R);

public enum Kind { Outer, Inner }

/// <param name="P">neuer Punkt</param>
/// <param name="S">lokaler Faktor (z. B. für Radien von Kugeln)</param>
public sealed record Fitted(double[] P, double S);

public static class RadialMapFit
{
    static double Clamp(double x, double lo, double hi) => Math.Min(Math.Max(x, lo), hi);
    static long JsRound(double x) => (long)Math.Floor(x + 0.5);
    static double Len3(double[] v) => Math.Sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);

    /// <summary>Kontinuierliche Zellkoordinate einer Richtung (Einheitsvektor). Zellmitten liegen auf ganzen Zahlen.</summary>
    static (double T, double P) CellOf(RadialMap m, double[] d)
    {
        double t = Math.Acos(Clamp(d[1], -1, 1)) / Math.PI * m.Nt - 0.5;
        double p = ((Math.Atan2(d[0], d[2]) / (Math.PI * 2)) % 1 + 1) % 1 * m.Np;
        return (t, p);
    }

    /// <summary>Radius in Richtung d, bilinear; φ läuft über die Naht, θ wird geklemmt.</summary>
    public static double RadiusAt(RadialMap m, double[] d)
    {
        var (t, p) = CellOf(m, d);
        int nt = m.Nt, np = m.Np;
        var r = m.R;
        int t0 = Math.Min(Math.Max((int)Math.Floor(t), 0), nt - 1), t1 = Math.Min(t0 + 1, nt - 1);
        double ft = Clamp(t - t0, 0, 1);
        int p0 = (int)Math.Floor(p) % np, p1 = (p0 + 1) % np;
        double fp = p - Math.Floor(p);
        return (r[t0 * np + p0] * (1 - fp) + r[t0 * np + p1] * fp) * (1 - ft)
             + (r[t1 * np + p0] * (1 - fp) + r[t1 * np + p1] * fp) * ft;
    }

    /// <summary>Zelle mit geklemmtem θ und umlaufendem φ.</summary>
    static double At(RadialMap m, int t, int p) => m.R[Math.Min(Math.Max(t, 0), m.Nt - 1) * m.Np + ((p + m.Np) % m.Np)];

    /// <summary>
    /// Karte aus einer Punktwolke um c: Löcher füllen, smooth Mal glätten.
    /// Outer (für den Inhalt): weitester Punkt je Zelle, frei geglättet.
    /// Inner (für die Hülle): nächster Punkt je Zelle, Glätten darf nur absenken. So unterschätzt die
    /// Karte die Wand eher, und der Inhalt bleibt drinnen (in der Quelle beide Outer: bis gut 1 % durch die Wand).
    /// </summary>
    public static RadialMap BuildRadialMap(IReadOnlyList<double[]> points, double[] c, int nt, int np, Kind kind, int smooth = 3)
    {
        bool inner = kind == Kind.Inner;
        var r = new double[nt * np];
        Array.Fill(r, double.NaN);
        var m = new RadialMap(nt, np, r);
        foreach (var q in points)
        {
            double[] v = { q[0] - c[0], q[1] - c[1], q[2] - c[2] };
            double len = Len3(v);
            if (len == 0) continue;
            var (t, p) = CellOf(m, new[] { v[0] / len, v[1] / len, v[2] / len });
            int k = (int)(Math.Min(Math.Max(JsRound(t), 0), nt - 1) * np + JsRound(p) % np);
            // NaN-sicher: "nicht größer-gleich" bzw. "nicht kleiner-gleich" trifft auch leere Zellen
            if (inner ? !(r[k] <= len) : !(r[k] >= len)) r[k] = len;
        }
        for (int pass = 0; pass < nt + np; pass++) // jede Runde füllt einen Ring um die bekannten Zellen
        {
            int holes = 0;
            var next = (double[])r.Clone();
            for (int t = 0; t < nt; t++)
                for (int p = 0; p < np; p++)
                {
                    if (!double.IsNaN(r[t * np + p])) continue;
                    holes++;
                    var n = new[] { At(m, t - 1, p), At(m, t + 1, p), At(m, t, p - 1), At(m, t, p + 1) }.Where(x => !double.IsNaN(x)).ToArray();
                    if (n.Length > 0) next[t * np + p] = n.Aggregate((a, b) => a + b) / n.Length;
                }
            Array.Copy(next, r, r.Length);
            if (holes == 0) break;
        }
        if (r.Any(double.IsNaN)) throw new InvalidOperationException("keine Punkte: Karte bleibt leer");
        for (int pass = 0; pass < smooth; pass++)
        {
            var next = (double[])r.Clone();
            for (int t = 0; t < nt; t++)
                for (int p = 0; p < np; p++)
                {
                    double avg = (At(m, t, p) * 4 + At(m, t - 1, p) + At(m, t + 1, p) + At(m, t, p - 1) + At(m, t, p + 1)) / 8;
                    next[t * np + p] = inner ? Math.Min(At(m, t, p), avg) : avg;
                }
            Array.Copy(next, r, r.Length);
        }
        return m;
    }

    /// <summary>Abbildung Inhalt → Hülle.</summary>
    public static Func<double[], Fitted> MakeFit(RadialMap content, double[] contentCenter, RadialMap shell, double[] shellCenter,
        double margin = 0.96, double warp = 0.5)
    {
        var ratios = content.R.Select((k, i) => shell.R[i] * margin / k).OrderBy(x => x).ToArray();
        double median = ratios[ratios.Length >> 1]; // gleiche Rasterung beider Karten vorausgesetzt
        return q =>
        {
            double[] v = { q[0] - contentCenter[0], q[1] - contentCenter[1], q[2] - contentCenter[2] };
            double len = Len3(v);
            if (len == 0) len = 1e-6;
            double[] d = { v[0] / len, v[1] / len, v[2] / len };
            double full = RadiusAt(shell, d) * margin / RadiusAt(content, d);
            double s = Math.Min(full, median * Math.Pow(full / median, warp));
            return new Fitted(new[] { shellCenter[0] + d[0] * len * s, shellCenter[1] + d[1] * len * s, shellCenter[2] + d[2] * len * s }, s);
        };
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    /// <summary>Gleichmäßige Richtungen ohne Zufall (Fibonacci-Kugel).</summary>
    static List<double[]> Directions(int n)
    {
        var output = new List<double[]>();
        double golden = Math.PI * (3 - Math.Sqrt(5));
        for (int i = 0; i < n; i++)
        {
            double y = 1 - 2 * (i + 0.5) / n, r = Math.Sqrt(1 - y * y), a = i * golden;
            output.Add(new[] { Math.Cos(a) * r, y, Math.Sin(a) * r });
        }
        return output;
    }

    // Hülle: Ellipsoid mit einer Delle oben, Mittelpunkt verschoben. Inhalt: kleine Kugel mit zwei Ausbuchtungen.
    static double ShellR(double[] d) =>
        1 / Len3(new[] { d[0] / 1.3, d[1] / 1.0, d[2] / 1.6 }) * (1 - 0.15 * Math.Pow(Math.Max(0, d[1]), 4));

    static double ContentR(double[] d)
    {
        double a = d[0] - 0.8, b = d[2] + 0.9;
        return 0.5 * (1 + 0.3 * Math.Exp(-(a * a + d[1] * d[1]) * 4) + 0.2 * Math.Exp(-(b * b) * 6));
    }

    static readonly double[] SC = { 0.2, -0.1, 0.3 }, CC = { 0, 0, 0 };

    /// <summary>Wie weit reicht der eingepasste Punkt relativ zur echten Wand?</summary>
    static double FillOf(Func<double[], Fitted> f, double[] d)
    {
        double c = ContentR(d);
        var p = f(new[] { d[0] * c, d[1] * c, d[2] * c }).P;
        double[] v = { p[0] - SC[0], p[1] - SC[1], p[2] - SC[2] };
        double len = Len3(v);
        return len / ShellR(new[] { v[0] / len, v[1] / len, v[2] / len });
    }

    public static void Main()
    {
        var dirs = Directions(4000);
        var shellPoints = dirs.Select(d => { double s = ShellR(d); return new[] { SC[0] + d[0] * s, SC[1] + d[1] * s, SC[2] + d[2] * s }; }).ToList();
        var contentPoints = dirs.Select(d => { double c = ContentR(d); return new[] { d[0] * c, d[1] * c, d[2] * c }; }).ToList();
        var shell = BuildRadialMap(shellPoints, SC, 16, 32, Kind.Inner);
        var content = BuildRadialMap(contentPoints, CC, 16, 32, Kind.Outer);
        var fit = MakeFit(content, CC, shell, SC);

        // Wrap: knapp links und knapp rechts der Naht (φ = 0) liefert dasselbe.
        const double eps = 1e-7;
        double left = RadiusAt(shell, new[] { -Math.Sin(eps), 0, Math.Cos(eps) });
        double right = RadiusAt(shell, new[] { Math.Sin(eps), 0, Math.Cos(eps) });
        Check(Math.Abs(left - right) < 1e-5, "keine Naht bei φ = 0");

        double worst = 0, sum = 0, before = 0;
        foreach (var d in dirs)
        {
            double fill = FillOf(fit, d);
            worst = Math.Max(worst, fill);
            sum += fill;
        }
        foreach (var d in dirs) before += ContentR(d) / ShellR(d);
        before /= dirs.Count;
        var inv = CultureInfo.InvariantCulture;
        Console.WriteLine(string.Format(inv, "Füllung vorher {0:F3}, nachher Mittel {1:F3}, größte {2:F3}", before, sum / dirs.Count, worst));
        Check(worst <= 1.0, "kein Punkt durch die Wand");
        Check(sum / dirs.Count > 0.8, "im Mittel nah an der Wand");
        // Gegenprobe mit der Quell-Variante (Hülle ebenfalls Outer): dort ragen Punkte durch die Wand.
        var fitOuter = MakeFit(content, CC, BuildRadialMap(shellPoints, SC, 16, 32, Kind.Outer), SC);
        double worstOuter = dirs.Max(d => FillOf(fitOuter, d));
        Console.WriteLine(string.Format(inv, "Hülle als 'outer' wie in der Quelle: größte {0:F3}", worstOuter));
        Check(worstOuter > 1, "Gegenprobe: ohne inner geht es durch die Wand");
        bool failed = false;
        try { BuildRadialMap(new List<double[]>(), CC, 4, 8, Kind.Outer); } catch (InvalidOperationException) { failed = true; }
        Check(failed, "leere Punktwolke: Fehler statt NaN-Karte");
        Console.WriteLine("ok");
    }
}

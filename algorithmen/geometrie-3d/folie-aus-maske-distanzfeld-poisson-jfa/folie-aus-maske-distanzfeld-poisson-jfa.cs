/*
 * Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe und Nähte per Jump Flooding
 * (C#-Fassung)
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
 * Herkunft:  eigenes Projekt (privat): src/intro/balloon-field.worker.ts (TypeScript im Web Worker, hier nach C# übertragen)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Erwartete letzte Zeilen wie
 *            in den anderen Fassungen: inside=537 jfaExact=537 peak=14,20 creaseSum=232.19 und ok
 *
 * Höhe und Falten liegen wie im Original in float (Float32Array): gerechnet wird in double, gespeichert
 * gerundet. Deshalb steht in den Formeln unten überall ein double-Zwischenwert.
 * Grenze: JFA ist nicht immer exakt (selten ein Pixel daneben, bei sehr schmalen Formen). Für Falten egal;
 * wer exakte Randpunkte braucht, nimmt einen zweiten JFA-Lauf mit Schritt 1 ("JFA+1") oder Brute Force.
 */
#nullable enable
using System;
using System.Globalization;
using System.Text;

public sealed record Rim(int[] Rx, int[] Ry);

public sealed record Foil(byte[] Mask, float[] Height, Rim Rim, float[] Crease);

public static class FoilFromMask
{
    const double INF = 1e20;

    // --- 1. Distanzfeld (Felzenszwalb) -----------------------------------------------------------------
    // f: Kosten je Stelle (0 = Saat, INF = keine). d bekommt min_q' ((q - q')² + f[q']).
    // v: Stellen der Parabeln in der unteren Hülle, z: Grenzen zwischen ihnen. Puffer kommen von außen,
    // damit die Zeilen- und Spaltendurchläufe nichts neu anlegen.
    static void Edt1d(double[] f, int n, double[] d, int[] v, double[] z)
    {
        int k = 0;
        v[0] = 0; z[0] = -INF; z[1] = INF;
        for (int q = 1; q < n; q++)
        {
            double s;
            // Schnittpunkt der neuen Parabel mit der obersten der Hülle; liegt er links von deren Beginn,
            // ist die oberste ganz verdeckt und fliegt raus.
            for (;;)
            {
                int r = v[k];
                s = (f[q] + (double)q * q - (f[r] + (double)r * r)) / (2.0 * q - 2.0 * r);
                if (s > z[k] || k == 0) break;
                k--;
            }
            if (s <= z[k]) // k == 0 und trotzdem verdeckt: die neue Parabel ersetzt die erste
            {
                v[0] = q; z[0] = -INF; z[1] = INF;
                continue;
            }
            k++; v[k] = q; z[k] = s; z[k + 1] = INF;
        }
        k = 0;
        for (int q = 0; q < n; q++)
        {
            while (z[k + 1] < q) k++;
            int r = v[k];
            d[q] = (double)(q - r) * (q - r) + f[r];
        }
    }

    /// <summary>Quadrierter Abstand jedes Pixels zum nächsten Saat-Pixel (seed[i] = 1). Erst Spalten, dann Zeilen.</summary>
    public static double[] DistanceSquared(byte[] seed, int W, int H)
    {
        var grid = new double[W * H];
        for (int i = 0; i < W * H; i++) grid[i] = seed[i] != 0 ? 0 : INF;
        int m = Math.Max(W, H);
        double[] f = new double[m], d = new double[m], z = new double[m + 1];
        var v = new int[m];
        for (int x = 0; x < W; x++)
        {
            for (int y = 0; y < H; y++) f[y] = grid[y * W + x];
            Edt1d(f, H, d, v, z);
            for (int y = 0; y < H; y++) grid[y * W + x] = d[y];
        }
        for (int y = 0; y < H; y++)
        {
            for (int x = 0; x < W; x++) f[x] = grid[y * W + x];
            Edt1d(f, W, d, v, z);
            for (int x = 0; x < W; x++) grid[y * W + x] = d[x];
        }
        return grid;
    }

    /// <summary>Maske um grow Pixel verbreitern (runde Ecken, nicht quadratisch wie bei einem Box-Filter).</summary>
    public static byte[] Dilate(byte[] mask, int W, int H, double grow)
    {
        var d = DistanceSquared(mask, W, H);
        var output = new byte[W * H];
        for (int i = 0; i < W * H; i++) output[i] = (byte)(d[i] <= grow * grow ? 1 : 0);
        return output;
    }

    // --- 2. Poisson-Höhe per SOR -----------------------------------------------------------------------
    /// <summary>Löst Δh = -1 in der Maske (Rand und Außen bleiben 0) und normiert auf Maximum 1.</summary>
    public static float[] PoissonHeight(byte[] mask, int W, int H, int sweeps, double omega = 1.88)
    {
        var h = new float[W * H];
        for (int it = 0; it < sweeps; it++)
        {
            // Der äußerste Bildrand wird nie angefasst: dort gilt h = 0, auch wenn die Maske bis an den Rand geht.
            for (int y = 1; y < H - 1; y++)
                for (int x = 1; x < W - 1; x++)
                {
                    int i = y * W + x;
                    if (mask[i] == 0) continue;
                    // Gauß-Seidel-Wert (Mittel der Nachbarn + Quelle/4), omega > 1 schießt bewusst darüber hinaus.
                    double gs = ((double)h[i - 1] + h[i + 1] + h[i - W] + h[i + W] + 1) / 4;
                    double hi = h[i];
                    h[i] = (float)(hi + omega * (gs - hi));
                }
        }
        double top = 0;
        for (int i = 0; i < W * H; i++) if (h[i] > top) top = h[i];
        if (top > 0) for (int i = 0; i < W * H; i++) h[i] = (float)(h[i] / top);
        return h;
    }

    // --- 3. Nächster Randpunkt per Jump Flooding -------------------------------------------------------
    /// <summary>Randpixel: in der Maske, aber mindestens ein 4-Nachbar außerhalb (oder am Bildrand).</summary>
    public static bool IsRim(byte[] mask, int W, int H, int x, int y)
    {
        int i = y * W + x;
        if (mask[i] == 0) return false;
        if (x == 0 || y == 0 || x == W - 1 || y == H - 1) return true;
        return !(mask[i - 1] != 0 && mask[i + 1] != 0 && mask[i - W] != 0 && mask[i + W] != 0);
    }

    /// <summary>Für jedes Maskenpixel die Koordinate seines (fast) nächsten Randpixels; -1 außerhalb der Maske.</summary>
    public static Rim NearestRim(byte[] mask, int W, int H)
    {
        var rx = new int[W * H];
        var ry = new int[W * H];
        Array.Fill(rx, -1);
        Array.Fill(ry, -1);
        for (int y = 0; y < H; y++)
            for (int x = 0; x < W; x++)
                if (IsRim(mask, W, H, x, y)) { rx[y * W + x] = x; ry[y * W + x] = y; }
        int step = 1;
        while (step * 2 < Math.Max(W, H)) step *= 2; // erster Schritt: halbe Bildgröße (aufgerundet auf 2^k)
        int[,] dirs = { { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 }, { 1, 1 }, { -1, -1 }, { 1, -1 }, { -1, 1 } };
        for (; step >= 1; step >>= 1)
        {
            // In place (Quelle macht es auch so): Werte aus diesem Durchlauf dürfen schon weitergereicht werden,
            // das beschleunigt eher, als dass es schadet.
            for (int y = 0; y < H; y++)
                for (int x = 0; x < W; x++)
                {
                    int i = y * W + x;
                    if (mask[i] == 0) continue;
                    int bx = rx[i], by = ry[i];
                    long best = bx < 0 ? long.MaxValue : (long)(bx - x) * (bx - x) + (long)(by - y) * (by - y);
                    for (int k = 0; k < 8; k++)
                    {
                        int a = x + dirs[k, 0] * step, b = y + dirs[k, 1] * step;
                        if (a < 0 || b < 0 || a >= W || b >= H) continue;
                        int o = b * W + a;
                        if (rx[o] < 0) continue;
                        long dist = (long)(rx[o] - x) * (rx[o] - x) + (long)(ry[o] - y) * (ry[o] - y);
                        if (dist < best) { best = dist; bx = rx[o]; by = ry[o]; }
                    }
                    rx[i] = bx; ry[i] = by;
                }
        }
        return new Rim(rx, ry);
    }

    // --- 4. Falten: Rauschen am Randpunkt lesen --------------------------------------------------------
    static double Hash(double i, double salt)
    {
        double v = Math.Sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
        return v - Math.Floor(v);
    }

    static double H2(double a, double b) => Hash(a * 57 + b * 131, 9);

    static double ValueNoise(double x, double y)
    {
        double i = Math.Floor(x), j = Math.Floor(y), f = x - i, g = y - j;
        double u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
        return (H2(i, j) * (1 - u) + H2(i + 1, j) * u) * (1 - v) + (H2(i, j + 1) * (1 - u) + H2(i + 1, j + 1) * u) * v;
    }

    /// <summary>0..1 je Maskenpixel: schmale Grate (1 - |2a-1|) aus feinem Rauschen, gewichtet mit grobem Rauschen.</summary>
    public static float[] Creases(byte[] mask, int W, int H, Rim rim, double scale = 1)
    {
        var output = new float[W * H];
        for (int i = 0; i < W * H; i++)
        {
            int x = rim.Rx[i], y = rim.Ry[i];
            if (mask[i] == 0 || x < 0) continue;
            double a = ValueNoise(x * 0.13 / scale, y * 0.13 / scale);
            double b = ValueNoise(x * 0.045 / scale + 3, y * 0.045 / scale);
            output[i] = (float)((1 - Math.Abs(2 * a - 1)) * (0.35 + 0.65 * b));
        }
        return output;
    }

    /// <summary>Alles zusammen: Glyphenmaske rein, Höhe und Falten raus (je 0..1).</summary>
    public static Foil Make(byte[] glyph, int W, int H, double grow, int sweeps)
    {
        var mask = Dilate(glyph, W, H, grow);
        var height = PoissonHeight(mask, W, H, sweeps);
        var rim = NearestRim(mask, W, H);
        return new Foil(mask, height, rim, Creases(mask, W, H, rim));
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    public static void Main()
    {
        // Ein "L" als Glyphe, 48 x 32 Pixel.
        const int W = 48, H = 32;
        var glyph = new byte[W * H];
        for (int y = 6; y < 26; y++) for (int x = 8; x < 16; x++) glyph[y * W + x] = 1;
        for (int y = 18; y < 26; y++) for (int x = 8; x < 38; x++) glyph[y * W + x] = 1;

        var foil = Make(glyph, W, H, 2, 300);
        const string shades = " .:-=+*#%@";
        for (int y = 0; y < H; y += 2)
        {
            var row = new StringBuilder();
            for (int x = 0; x < W; x++)
                row.Append(foil.Mask[y * W + x] != 0 ? shades[Math.Min(9, (int)Math.Floor(foil.Height[y * W + x] * 9.99))] : ' ');
            Console.WriteLine(row.ToString().TrimEnd());
        }

        // EDT gegen Brute Force auf zufälliger Maske (fester Seed, damit alle Fassungen dieselbe Maske bauen).
        long seed = 7;
        double Rnd() { seed = seed * 16807 % 2147483647; return (double)seed / 2147483647; } // Park-Miller
        const int RW = 23, RH = 17;
        var pts = new byte[RW * RH];
        for (int i = 0; i < RW * RH; i++) pts[i] = (byte)(Rnd() < 0.04 ? 1 : 0);
        pts[5] = 1; // mindestens eine Saat
        var edt = DistanceSquared(pts, RW, RH);
        bool edtOk = true;
        for (int y = 0; y < RH; y++)
            for (int x = 0; x < RW; x++)
            {
                double best = double.PositiveInfinity;
                for (int i = 0; i < RW * RH; i++)
                    if (pts[i] != 0) best = Math.Min(best, (i % RW - x) * (i % RW - x) + (i / RW - y) * (i / RW - y));
                if (edt[y * RW + x] != best) edtOk = false;
            }
        Check(edtOk, "Distanzfeld exakt wie Brute Force");

        // JFA gegen Brute Force: Abstand zum gefundenen Randpunkt vs. echter kleinster Abstand.
        int exact = 0, inside = 0;
        double worst = 0;
        for (int y = 0; y < H; y++)
            for (int x = 0; x < W; x++)
            {
                int i = y * W + x;
                if (foil.Mask[i] == 0) continue;
                inside++;
                int best = int.MaxValue;
                for (int b = 0; b < H; b++)
                    for (int a = 0; a < W; a++)
                        if (IsRim(foil.Mask, W, H, a, b)) best = Math.Min(best, (a - x) * (a - x) + (b - y) * (b - y));
                int dx = foil.Rim.Rx[i] - x, dy = foil.Rim.Ry[i] - y;
                int got = dx * dx + dy * dy;
                if (got == best) exact++;
                worst = Math.Max(worst, Math.Sqrt(got) - Math.Sqrt(best));
            }
        Check((double)exact / inside > 0.98 && worst < 1.5, "Jump Flooding fast exakt");

        // Poisson: außen 0, innen > 0, das Maximum liegt in der Ecke des L (dort ist die Form am breitesten).
        int peak = 0;
        for (int i = 1; i < W * H; i++) if (foil.Height[i] > foil.Height[peak]) peak = i;
        Check(foil.Height[0] == 0 && foil.Height[peak] == 1, "Höhe normiert, außen 0");
        Check(peak % W < 20 && peak / W > 14, "höchste Stelle in der Ecke des L");
        double creaseSum = 0;
        foreach (float c in foil.Crease) creaseSum += c;
        Check(creaseSum > 0, "Falten vorhanden");
        Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "inside={0} jfaExact={1} peak={2},{3} creaseSum={4:F2}",
            inside, exact, peak % W, peak / W, creaseSum));
        Console.WriteLine("ok");
    }
}

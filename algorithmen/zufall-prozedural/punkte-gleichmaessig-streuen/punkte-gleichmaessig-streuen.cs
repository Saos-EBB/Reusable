/*
 * Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)
 *
 * Wozu:      Eine Oberfläche als Punktwolke zeichnen (oder Gras, Bäume, Partikel darauf setzen). Rein
 *            zufällige Punkte klumpen und lassen Löcher. Mit Mindestabstand ("Dart Throwing", ergibt
 *            eine Poisson-Disk-Verteilung) wirkt die Fläche gleichmäßig; mit festem Seed sitzen die
 *            Punkte bei jedem Lauf an derselben Stelle.
 * Ablauf:    1. Fläche jedes Dreiecks ausrechnen und aufsummieren (kumulierte Flächen).
 *            2. Pro Wurf: Dreieck proportional zur Fläche wählen (binäre Suche in den kumulierten Flächen).
 *            3. Gleichverteilten Punkt im Dreieck bestimmen (baryzentrische Gewichte mit Wurzel-Trick).
 *            4. Im Gitter (Zellgröße = Abstand) die 27 Nachbarzellen absuchen: liegt schon ein Punkt
 *               näher als spacing auf derselben Seite der Fläche, wird der Wurf verworfen.
 *            5. Sonst behalten und ins Gitter eintragen. Ende bei Obergrenze der Punkte oder der Würfe.
 * Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (mulberry, scatter), Nutzung src/ct/skull.ts
 *            (dort TypeScript mit interpolierten Vertex-Normalen; hier genügt die Dreiecks-Normale)
 * Braucht:   .NET 6 oder neuer (record struct, C# 10), keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung (erwartete Ausgabe wie in den anderen Fassungen:
 *            dots=121 front=60 back=61 checksum=236354)
 *
 * Zum Zeichnen (nicht Teil dieser Datei): Das Mesh zusätzlich NUR in den Tiefenpuffer zeichnen
 * (Farbausgabe aus), dann verdeckt die Vorderwand die Punkte der Rückwand. Farbe je Region als
 * Uniform, dann ist ein Highlight nur ein Uniform-Update. Ausgeführt (three.js, mit polygonOffset, Schnitt
 * und mitwanderndem Okkluder) in gamedev/partikel-shader/punktwolke-schnitt-und-tiefen-okkluder.
 */

using System;
using System.Collections.Generic;
using System.Linq;

public readonly record struct Dot(double X, double Y, double Z, double Nx, double Ny, double Nz, int Triangle);

public static class ScatterDots
{
    /// <summary>
    /// mulberry32 (siehe Eintrag seed-rng-mulberry32). new Random(seed) ginge auch, liefert aber andere
    /// Zahlen als die Fassungen in den anderen Sprachen (und je nach .NET-Version verschiedene).
    /// uint läuft ohne checked-Kontext still über, genau das braucht der Algorithmus.
    /// </summary>
    public static Func<double> MakeRng(uint seed)
    {
        uint state = seed;
        return () =>
        {
            unchecked
            {
                state += 0x6d2b79f5u;
                uint t = state;
                t = (t ^ (t >> 15)) * (t | 1u);
                t ^= t + (t ^ (t >> 7)) * (t | 61u);
                return (t ^ (t >> 14)) / 4294967296.0;
            }
        };
    }

    /// <param name="positions">x, y, z je Vertex</param>
    /// <param name="indices">drei Vertex-Nummern je Dreieck</param>
    public static List<Dot> Scatter(IReadOnlyList<double> positions, IReadOnlyList<int> indices, double spacing, Func<double> rand)
    {
        var pos = positions;
        int triCount = indices.Count / 3;
        var cumulative = new double[triCount]; // Fläche aller Dreiecke bis einschließlich t
        var normals = new double[triCount * 3];
        double area = 0;
        for (int t = 0; t < triCount; t++)
        {
            int a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
            double ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
            double vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
            // Kreuzprodukt: seine Länge ist die doppelte Dreiecksfläche, seine Richtung die Normale.
            double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            double len = Math.Sqrt(cx * cx + cy * cy + cz * cz);
            area += len / 2;
            cumulative[t] = area;
            if (len > 0)
            {
                normals[t * 3] = cx / len;
                normals[t * 3 + 1] = cy / len;
                normals[t * 3 + 2] = cz / len;
            }
        }
        var dots = new List<Dot>();
        if (!(area > 0) || !(spacing > 0)) return dots; // auch NaN landet hier

        // Obergrenzen, damit die Schleife sicher endet: Auf eine Fläche passen etwa area / spacing² Punkte;
        // gegen Ende trifft fast jeder Wurf einen belegten Platz, deshalb ist nach 4 Würfen je Platz Schluss.
        int cap = (int)Math.Ceiling(1.2 * area / (spacing * spacing)) + 1;
        long maxThrows = cap * 4L;

        // Gitter mit Zellen so breit wie der Abstand: Ein störender Nachbar kann dann nur in der eigenen
        // oder einer der 26 angrenzenden Zellen liegen. Ohne Gitter müsste jeder Wurf gegen ALLE Punkte
        // geprüft werden (quadratisch). Ein Werte-Tupel ist als Schlüssel fertig vergleichbar.
        var grid = new Dictionary<(int, int, int), List<int>>();
        double minDist2 = spacing * spacing; // Quadrate vergleichen spart die Wurzel

        for (long i = 0; i < maxThrows && dots.Count < cap; i++)
        {
            // Die Reihenfolge der drei rand()-Aufrufe ist fest: sie zu ändern, verschiebt alle Punkte.
            // Dreieck wählen: große Dreiecke öfter. Erstes t mit cumulative[t] >= target.
            // (Array.BinarySearch passt hier nicht: es sucht einen exakten Treffer.)
            double target = rand() * area;
            int lo = 0, hi = triCount - 1;
            while (lo < hi)
            {
                int mid = (lo + hi) / 2;
                if (cumulative[mid] < target) lo = mid + 1; else hi = mid;
            }
            // Punkt im Dreieck. Die WURZEL ist nötig: ohne sie würden sich die Punkte an der Ecke a häufen.
            double s = Math.Sqrt(rand());
            double q = rand();
            double wa = 1 - s, wb = s * (1 - q), wc = s * q; // drei Gewichte, Summe 1
            int a = indices[lo * 3] * 3, b = indices[lo * 3 + 1] * 3, c = indices[lo * 3 + 2] * 3;
            double x = pos[a] * wa + pos[b] * wb + pos[c] * wc;
            double y = pos[a + 1] * wa + pos[b + 1] * wb + pos[c + 1] * wc;
            double z = pos[a + 2] * wa + pos[b + 2] * wb + pos[c + 2] * wc;
            double nx = normals[lo * 3], ny = normals[lo * 3 + 1], nz = normals[lo * 3 + 2];

            // Math.Floor, nicht (int)-Abschneiden: bei negativen Koordinaten wären sonst die Zellen um 0
            // doppelt so breit.
            int ix = (int)Math.Floor(x / spacing), iy = (int)Math.Floor(y / spacing), iz = (int)Math.Floor(z / spacing);
            bool free = true;
            for (int dx = -1; dx <= 1 && free; dx++)
            for (int dy = -1; dy <= 1 && free; dy++)
            for (int dz = -1; dz <= 1 && free; dz++)
            {
                if (!grid.TryGetValue((ix + dx, iy + dy, iz + dz), out var cell)) continue;
                foreach (int j in cell)
                {
                    Dot d = dots[j];
                    double ex = d.X - x, ey = d.Y - y, ez = d.Z - z;
                    // Nur Punkte auf DERSELBEN Seite zählen (Normalen zeigen in dieselbe Halbkugel). Bei einer
                    // dünnen Wand lägen Vorder- und Rückseite sonst näher als spacing und eine Seite bliebe leer.
                    if (ex * ex + ey * ey + ez * ez < minDist2 && d.Nx * nx + d.Ny * ny + d.Nz * nz > 0)
                    {
                        free = false;
                        break;
                    }
                }
            }
            if (!free) continue;

            if (!grid.TryGetValue((ix, iy, iz), out var bucket)) grid[(ix, iy, iz)] = bucket = new List<int>();
            bucket.Add(dots.Count);
            dots.Add(new Dot(x, y, z, nx, ny, nz, lo));
        }
        return dots;
    }

    // --- Demo: eine dünne Wand, 2 x 2 groß, Vorderseite bei z = 0, Rückseite bei z = -0.05 ---
    public static void Main()
    {
        double[] wallPositions = { 0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, /* Rückseite */ 0, 0, -0.05, 2, 0, -0.05, 2, 2, -0.05, 0, 2, -0.05 };
        // Umlaufsinn bestimmt die Normale: vorne gegen den Uhrzeigersinn (+z), hinten andersherum (-z).
        int[] wallIndices = { 0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6 };
        const double spacing = 0.2;

        List<Dot> dots = Scatter(wallPositions, wallIndices, spacing, MakeRng(42));
        int front = dots.Count(d => d.Nz > 0);
        // Ganzzahlige Prüfsumme (auf Tausendstel), damit sich die Sprachfassungen vergleichen lassen.
        long checksum = dots.Sum(d => (long)Math.Floor(d.X * 1000) + (long)Math.Floor(d.Y * 1000));
        Console.WriteLine($"dots={dots.Count} front={front} back={dots.Count - front} checksum={checksum}");

        double closestSameSide = double.MaxValue, closestOtherSide = double.MaxValue;
        for (int i = 0; i < dots.Count; i++)
        for (int j = i + 1; j < dots.Count; j++)
        {
            Dot a = dots[i], b = dots[j];
            double dist = Math.Sqrt(Math.Pow(a.X - b.X, 2) + Math.Pow(a.Y - b.Y, 2) + Math.Pow(a.Z - b.Z, 2));
            if (a.Nz * b.Nz > 0) closestSameSide = Math.Min(closestSameSide, dist);
            else closestOtherSide = Math.Min(closestOtherSide, dist);
        }
        Check(closestSameSide >= spacing, "Mindestabstand auf derselben Seite eingehalten");
        Check(closestOtherSide < spacing, "Vorder- und Rückseite behindern sich nicht");
        // 4 Flächeneinheiten je Seite: bei Abstand 0.2 passen grob 60 bis 100 Punkte auf jede.
        Check(front > 50 && dots.Count - front > 50 && dots.Count <= 241, "plausible Anzahl");
        Check(dots.All(d => d.X >= 0 && d.X <= 2 && d.Y >= 0 && d.Y <= 2), "alle Punkte liegen auf der Fläche");

        // record struct vergleicht feldweise, SequenceEqual die Listen Element für Element.
        Check(Scatter(wallPositions, wallIndices, spacing, MakeRng(42)).SequenceEqual(dots), "gleicher Seed, gleiche Punkte");
        Check(Scatter(wallPositions, wallIndices, spacing, MakeRng(43))[0].X != dots[0].X, "anderer Seed, andere Punkte");
        Check(Scatter(new double[] { 0, 0, 0, 1, 0, 0, 2, 0, 0 }, new[] { 0, 1, 2 }, spacing, MakeRng(1)).Count == 0, "entartetes Dreieck: nichts");
        Console.WriteLine("ok");
    }

    // Debug.Assert verschwindet im Release-Build, deshalb eine eigene Prüfung.
    private static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException($"Prüfung fehlgeschlagen: {what}");
    }
}

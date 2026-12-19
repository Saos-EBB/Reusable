/*
 * Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos² (C#-Fassung)
 *
 * Wozu:      Ein Modell ist in Regionen eingeteilt (Bausatz-Teile, Länder, Zonen). Die Grenzen sollen als
 *            weiche Rille sichtbar werden, die genau der Grenze folgt. Dazu braucht jeder Eckpunkt seinen
 *            Abstand zur nächsten Grenze, gemessen über die Fläche.
 * Ablauf:    1. Nachbarliste je Eckpunkt aus den Dreiecken.
 *            2. Saat: Eckpunkte mit einem Nachbarn anderer Region (Abstand 0).
 *            3. Multi-source BFS, nur in der eigenen Region, nur bis `width` Kanten.
 *            4. Entlang der negativen Normale eindrücken: Tiefe * cos²(d / (width + 1) * π/2).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript mit three.js, hier nach C# übertragen)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Erwartete letzte Zeilen wie
 *            in den anderen Fassungen: seeds=124 touched=462 perDistance=124,122,117,99 und ok
 *
 * Abstand in Kanten statt in Metern: bei gleichmäßigem Netz reicht das, ohne Prioritätswarteschlange.
 * Bei sehr ungleichen Kantenlängen Dijkstra nehmen. Das Netz muss verschweißt sein (gemeinsame Ecken).
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

/// <param name="Positions">x, y, z je Eckpunkt (wird verändert)</param>
/// <param name="Region">Region je Eckpunkt</param>
public record RegionMesh(double[] Positions, int[] Indices, int[] Region);

public static class RegionSeamGrooves
{
    /// <summary>Flächengewichtete Eckpunkt-Normalen (Summe der Dreiecks-Kreuzprodukte, dann normiert).</summary>
    public static double[] VertexNormals(double[] p, int[] indices)
    {
        var n = new double[p.Length];
        for (int t = 0; t + 2 < indices.Length; t += 3)
        {
            int a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
            double ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
            double vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
            double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            foreach (int i in new[] { a, b, c }) { n[i] += cx; n[i + 1] += cy; n[i + 2] += cz; }
        }
        for (int i = 0; i < n.Length; i += 3)
        {
            double len = Math.Sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
            if (len == 0) len = 1;
            n[i] /= len; n[i + 1] /= len; n[i + 2] /= len;
        }
        return n;
    }

    /// <summary>Abstand jedes Eckpunkts zur nächsten Regionsgrenze in Kanten; PositiveInfinity = weiter als width.</summary>
    public static double[] BorderDistance(RegionMesh mesh, int width)
    {
        int count = mesh.Positions.Length / 3;
        int[] idx = mesh.Indices, region = mesh.Region;
        var adj = new List<int>[count];
        for (int i = 0; i < count; i++) adj[i] = new List<int>();
        for (int t = 0; t + 2 < idx.Length; t += 3)
        {
            int a = idx[t], b = idx[t + 1], c = idx[t + 2];
            adj[a].Add(b); adj[a].Add(c); // Doppelte stören nicht
            adj[b].Add(a); adj[b].Add(c);
            adj[c].Add(a); adj[c].Add(b);
        }
        var dist = new double[count];
        Array.Fill(dist, double.PositiveInfinity);
        var queue = new List<int>();
        for (int a = 0; a < count; a++)
        {
            if (adj[a].Any(b => region[b] != region[a])) { dist[a] = 0; queue.Add(a); }
        }
        // Liste als Warteschlange mit Lesezeiger (Queue<int> ginge auch).
        for (int head = 0; head < queue.Count; head++)
        {
            int a = queue[head];
            if (dist[a] >= width) continue;
            foreach (int b in adj[a])
            {
                // Nur in der eigenen Region weiter: jede Seite der Grenze bekommt ihre eigene Rillenhälfte.
                if (region[b] == region[a] && dist[b] > dist[a] + 1) { dist[b] = dist[a] + 1; queue.Add(b); }
            }
        }
        return dist;
    }

    /// <summary>Rillen eindrücken; liefert den Abstand je Eckpunkt.</summary>
    public static double[] CarveSeams(RegionMesh mesh, double depth, int width)
    {
        var dist = BorderDistance(mesh, width);
        var nrm = VertexNormals(mesh.Positions, mesh.Indices); // Normalen VOR dem Eindrücken
        var p = mesh.Positions;
        for (int i = 0; i < dist.Length; i++)
        {
            if (!(dist[i] <= width)) continue;
            double c = Math.Cos(dist[i] / (width + 1) * Math.PI / 2);
            double s = depth * c * c;
            p[i * 3] -= nrm[i * 3] * s;
            p[i * 3 + 1] -= nrm[i * 3 + 1] * s;
            p[i * 3 + 2] -= nrm[i * 3 + 2] * s;
        }
        return dist;
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    public static void Main()
    {
        // Ebene aus N x N Eckpunkten (Normale +z). Region: drei Streifen, die Grenze dazwischen verläuft schräg.
        const int N = 24;
        var positions = new double[N * N * 3];
        var region = new int[N * N];
        var indices = new List<int>();
        for (int y = 0; y < N; y++)
            for (int x = 0; x < N; x++)
            {
                int i = y * N + x;
                positions[i * 3] = x;
                positions[i * 3 + 1] = y;
                double k = x + y / 2.0;
                region[i] = k < 9 ? 0 : k < 20 ? 1 : 2;
            }
        for (int y = 0; y < N - 1; y++)
            for (int x = 0; x < N - 1; x++)
            {
                int i = y * N + x;
                indices.AddRange(new[] { i, i + 1, i + N + 1, i, i + N + 1, i + N }); // gegen den Uhrzeigersinn: Normale +z
            }
        const int WIDTH = 3;
        const double DEPTH = 1;
        var dist = CarveSeams(new RegionMesh(positions, indices.ToArray(), region), DEPTH, WIDTH);

        const string shades = "@%#*+=-:. ";
        for (int y = 0; y < N; y += 2)
        {
            var row = new StringBuilder();
            for (int x = 0; x < N; x++)
            {
                double z = positions[(y * N + x) * 3 + 2];
                row.Append(shades[Math.Min(9, (int)Math.Floor((z + DEPTH) * 9.99))]);
            }
            Console.WriteLine(row);
        }

        int seeds = 0, touched = 0;
        for (int i = 0; i < N * N; i++)
        {
            double z = positions[i * 3 + 2];
            if (dist[i] == 0) { seeds++; Check(Math.Abs(z + DEPTH) < 1e-12, "an der Grenze volle Tiefe"); }
            if (dist[i] > WIDTH) Check(z == 0, "außerhalb der Breite unverändert");
            if (z != 0) touched++;
        }
        // Profil: Abstand 0..3 ergibt Tiefen 1, cos²(π/8), cos²(π/4), cos²(3π/8), danach 0. Streng fallend.
        var profile = Enumerable.Range(0, 4).Select(d => { double c = Math.Cos((double)d / (WIDTH + 1) * Math.PI / 2); return c * c; }).ToArray();
        var perDistance = new int[4];
        for (int i = 0; i < N * N; i++)
        {
            if (dist[i] <= WIDTH)
            {
                int d = (int)dist[i];
                perDistance[d]++;
                Check(Math.Abs(-positions[i * 3 + 2] - profile[d]) < 1e-12, "cos²-Profil");
            }
        }
        Check(perDistance.All(c => c > 0) && profile[0] > profile[1] && profile[2] > profile[3], "alle Abstände kommen vor, weich auslaufend");
        // Jede Seite hat ihre eigene Rillenhälfte: Saaten in beiden Regionen einer Grenze.
        var seedRegions = new HashSet<int>();
        for (int i = 0; i < N * N; i++) if (dist[i] == 0) seedRegions.Add(region[i]);
        Check(seedRegions.Count == 3, "Saaten in allen Regionen");
        Console.WriteLine($"seeds={seeds} touched={touched} perDistance={string.Join(",", perDistance)}");
        Console.WriteLine("ok");
    }
}

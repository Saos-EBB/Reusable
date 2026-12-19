/*
 * Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken
 * (C#-Fassung)
 *
 * Wozu:      Ein Level soll jedes Mal anders aussehen, aber man darf sich nicht verirren: genau ein Weg vom
 *            Start zum Ziel, lang und kurvig genug. Nischen von einem Feld Tiefe sehen aus wie Abzweige,
 *            Gegenstände liegen an Ecken mit Abstand zueinander.
 * Ablauf:    1. Raster: Gänge auf ungeraden Zeichen, Wände auf geraden.
 *            2. Zufällige Tiefensuche vom Start, Nachbarn per Fisher-Yates gemischt; am Ziel zählt der Weg nur
 *               mit Mindestlänge und Mindestzahl an Ecken, sonst Rückweg.
 *            3. Schrittdeckel je Versuch, dann neuer Versuch; nach allen Versuchen ein klarer Fehler.
 *            4. Pfad ausschneiden, Gegenstände je 3 bis 7 Ecken nach dem vorigen (gedeckelt).
 *            5. Nischen: Wandstück neben einer Pfadzelle öffnen, wenn dahinter eine ungenutzte Zelle liegt.
 * Herkunft:  eigenes Projekt (privat): src/games/eigenes Projekt (privat)/horror-maze.ts (TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Gleicher Seed (2024), mulberry32
 *            und gleiche Reihenfolge der Zufallsaufrufe wie die anderen Fassungen; erwartet dasselbe Labyrinth,
 *            letzte Zeilen: open=59 und ok
 *
 * Nicht System.Random nehmen: andere Zahlenfolge (und nicht über .NET-Versionen zugesichert), derselbe Seed
 * gäbe ein anderes Labyrinth als die anderen Fassungen.
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>Zellkoordinate (nicht Zeichen): Zeichen = 2 * c + 1.</summary>
public readonly record struct Cell(int X, int Z);

/// <param name="Items">ein Zeichen je Gegenstand, in Reihenfolge entlang des Weges</param>
/// <param name="GapMin">Ecken zwischen zwei Gegenständen, mindestens</param>
/// <param name="GapMax">Ecken zwischen zwei Gegenständen, höchstens</param>
public sealed record MazeOptions(int Cols, int Rows, Cell Start, Cell End, int MinLength, int MinTurns, string Items,
    int GapMin, int GapMax, double NicheChance, int Attempts, int StepCap);

public static class SinglePathMaze
{
    // mulberry32: kleiner Generator mit Seed (siehe Eintrag seed-rng-mulberry32). uint rechnet modulo 2^32.
    public static Func<double> Mulberry32(uint seed)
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

    static int RandInt(Func<double> rnd, int n) => (int)Math.Floor(rnd() * n); // 0 .. n-1

    /// <summary>Fisher-Yates mit dem eigenen Generator (auf einer Kopie).</summary>
    static List<T> Shuffle<T>(IEnumerable<T> input, Func<double> rnd)
    {
        var a = input.ToList();
        for (int i = a.Count - 1; i > 0; i--)
        {
            int j = RandInt(rnd, i + 1);
            (a[i], a[j]) = (a[j], a[i]);
        }
        return a;
    }

    /// <summary>Indizes der Pfadzellen, an denen sich die Richtung ändert.</summary>
    public static List<int> Corners(IReadOnlyList<Cell> p)
    {
        var output = new List<int>();
        for (int i = 1; i < p.Count - 1; i++)
        {
            int ax = p[i].X - p[i - 1].X, az = p[i].Z - p[i - 1].Z;
            int bx = p[i + 1].X - p[i].X, bz = p[i + 1].Z - p[i].Z;
            if (ax != bx || az != bz) output.Add(i);
        }
        return output;
    }

    static readonly Cell[] STEPS = { new(1, 0), new(-1, 0), new(0, 1), new(0, -1) };

    public static List<Cell> FindPath(MazeOptions o, Func<double> rnd)
    {
        for (int attempt = 0; attempt < o.Attempts; attempt++)
        {
            var path = new List<Cell> { o.Start };
            var used = new bool[o.Cols * o.Rows];
            used[o.Start.Z * o.Cols + o.Start.X] = true;
            int steps = 0;
            bool Walk()
            {
                if (++steps > o.StepCap) return false; // dieser Versuch hat sich festgefressen
                var here = path[^1];
                if (here == o.End) return path.Count >= o.MinLength && Corners(path).Count >= o.MinTurns;
                foreach (var d in Shuffle(STEPS, rnd))
                {
                    int nx = here.X + d.X, nz = here.Z + d.Z;
                    if (nx < 0 || nz < 0 || nx >= o.Cols || nz >= o.Rows || used[nz * o.Cols + nx]) continue;
                    path.Add(new Cell(nx, nz));
                    used[nz * o.Cols + nx] = true;
                    if (Walk()) return true;
                    path.RemoveAt(path.Count - 1);
                    used[nz * o.Cols + nx] = false;
                }
                return false;
            }
            if (Walk()) return path;
        }
        throw new InvalidOperationException($"kein Weg mit Länge >= {o.MinLength} und >= {o.MinTurns} Ecken nach {o.Attempts} Versuchen");
    }

    public static List<string> CarveMaze(MazeOptions o, Func<double> rnd)
    {
        int W = 2 * o.Cols + 1, H = 2 * o.Rows + 1;
        var g = Enumerable.Range(0, H).Select(_ => Enumerable.Repeat('#', W).ToArray()).ToArray();
        var path = FindPath(o, rnd);

        for (int i = 0; i < path.Count; i++)
        {
            var c = path[i];
            g[2 * c.Z + 1][2 * c.X + 1] = '.';
            if (i > 0) // das Wandstück zwischen dieser und der vorigen Zelle
            {
                var p = path[i - 1];
                g[c.Z + p.Z + 1][c.X + p.X + 1] = '.';
            }
        }
        g[2 * o.Start.Z + 1][2 * o.Start.X + 1] = 'S';
        g[2 * o.End.Z + 1][2 * o.End.X + 1] = 'Z';

        var turns = Corners(path);
        int nItems = o.Items.Length;
        if (turns.Count < nItems) throw new InvalidOperationException("zu wenige Ecken für alle Gegenstände");
        int t = 0;
        for (int n = 0; n < nItems; n++)
        {
            int gap = o.GapMin + RandInt(rnd, o.GapMax - o.GapMin + 1);
            t = Math.Min(t + gap, turns.Count - (nItems - 1 - n)); // für die restlichen bleibt eine Ecke je Stück
            var c = path[turns[t - 1]];
            g[2 * c.Z + 1][2 * c.X + 1] = o.Items[n];
        }

        foreach (var c in path)
        {
            if (rnd() > o.NicheChance) continue;
            int x = 2 * c.X + 1, z = 2 * c.Z + 1;
            var open = STEPS.Where(d =>
            {
                int bx = x + 2 * d.X, bz = z + 2 * d.Z;
                return bx > 0 && bz > 0 && bx < W - 1 && bz < H - 1 && g[bz][bx] == '#' && g[z + d.Z][x + d.X] == '#';
            }).ToList();
            if (open.Count > 0)
            {
                var d = open[RandInt(rnd, open.Count)];
                g[z + d.Z][x + d.X] = '.';
            }
        }
        return g.Select(r => new string(r)).ToList();
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    public static void Main()
    {
        var OPTIONS = new MazeOptions(7, 6, new Cell(0, 2), new Cell(6, 3), 24, 15, "abc", 3, 7, 0.25, 200, 3000);
        var map = CarveMaze(OPTIONS, Mulberry32(2024));
        map.ForEach(Console.WriteLine);

        // Genau ein Weg: Gangfelder bilden einen Baum ohne Kreis (Kanten = Knoten - 1) und hängen zusammen;
        // Start und Ziel haben je einen Nachbarn, Sackgassen sind höchstens ein Feld tief (Nischen).
        int H = map.Count, W = map[0].Length;
        bool Open(int x, int z) => x >= 0 && z >= 0 && x < W && z < H && map[z][x] != '#';
        int nodes = 0, edges = 0;
        for (int z = 0; z < H; z++)
            for (int x = 0; x < W; x++)
            {
                if (!Open(x, z)) continue;
                nodes++;
                if (Open(x + 1, z)) edges++;
                if (Open(x, z + 1)) edges++;
            }
        Check(edges == nodes - 1, "keine Kreise");
        var seen = new HashSet<Cell> { new(1, 5) };
        var queue = new Queue<Cell>();
        queue.Enqueue(new Cell(1, 5));
        while (queue.Count > 0)
        {
            var c = queue.Dequeue();
            foreach (var d in STEPS)
            {
                var n = new Cell(c.X + d.X, c.Z + d.Z);
                if (Open(n.X, n.Z) && seen.Add(n)) queue.Enqueue(n);
            }
        }
        Check(seen.Count == nodes, "alles erreichbar");
        string all = string.Concat(map);
        Check(all.Contains('a') && all.Contains('b') && all.Contains('c'), "alle Gegenstände liegen");
        Check(CarveMaze(OPTIONS, Mulberry32(2024)).SequenceEqual(map), "gleicher Seed, gleiches Labyrinth");
        bool failed = false;
        try
        {
            CarveMaze(OPTIONS with { Cols = 3, Rows = 3, Start = new Cell(0, 0), End = new Cell(2, 2), Attempts = 5 }, Mulberry32(1));
        }
        catch (InvalidOperationException) { failed = true; }
        Check(failed, "unmögliche Vorgaben: Fehler statt leerer Karte");
        Console.WriteLine($"open={nodes}");
        Console.WriteLine("ok");
    }
}

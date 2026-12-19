/*
 * Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu" (C#-Fassung)
 *
 * Wozu:      Zufällige Karten sollen immer spielbar sein: alles erreichbar, Start frei, Ziel weit genug
 *            weg. Statt einen Generator zu bauen, der das garantiert, würfelt man ein Layout, prüft es
 *            und würfelt bei Problemen neu. Die Regeln stehen an EINER Stelle (der Prüfung).
 * Ablauf:    1. Seed für den Versuch ableiten: MixSeed(name, seed, versuch).
 *            2. Layout aufs Raster würfeln (zufällige Rechteck-Räume bzw. zufällige Wand-Kanten).
 *            3. Prüfen: BFS ab dem Start. Erreichte Felder = alle Bodenfelder? Fernstes Feld weit genug weg?
 *            4. Bei Problem: nächster Versuch, höchstens Tries Mal.
 *            5. Danach: Notlösung (leere Halle) statt Endlosschleife, und das Problem melden.
 * Herkunft:  AoeGrinder: src/mapgen/grid.ts, src/mapgen/genZone.ts; eigenes Projekt (privat): PainInTextForm/logik/map/gen.ts
 *            (TypeScript-Originale)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

// mulberry32, bitgleich zur JS-Fassung. System.Random(seed) ginge auch, aber dessen Zahlenfolge ist
// zwischen .NET-Versionen nicht garantiert gleich: alte Seeds könnten nach einem Update andere Karten geben.
public sealed class Rng
{
    private uint _state;

    public Rng(uint seed) => _state = seed;

    public double Next() // 0 <= x < 1
    {
        // unchecked: uint soll hier ausdrücklich überlaufen (modulo 2^32), auch wenn das Projekt
        // Überlaufprüfung eingeschaltet hat.
        unchecked
        {
            _state += 0x6d2b79f5u;
            var t = _state;
            t = (t ^ (t >> 15)) * (t | 1u);
            t ^= t + (t ^ (t >> 7)) * (t | 61u);
            return (t ^ (t >> 14)) / 4294967296.0;
        }
    }

    public int Range(int a, int b) => (int)Math.Floor(a + Next() * (b - a + 1)); // a..b inklusive
}

public record Rules(int Tries = 20, int Rooms = 8, int MinExitSteps = 16);

public sealed class CaveLayout
{
    public bool[] Floor { get; }      // Index = y * Size + x
    public int Spawn { get; }
    public int Exit { get; set; }     // von CheckCave gesetzt: das vom Start am weitesten entfernte Feld

    public CaveLayout(bool[] floor, int spawn, int exit) => (Floor, Spawn, Exit) = (floor, spawn, exit);
}

public static class MapGen
{
    // Aus Name + Seed + Versuchsnummer einen neuen Seed mischen (FNV-1a): derselbe Start-Seed liefert
    // dieselbe Karte, auch wenn sie erst im dritten Versuch gelingt.
    // NICHT string.GetHashCode() nehmen: der Wert ändert sich in .NET bei jedem Programmstart.
    public static uint MixSeed(params object[] parts)
    {
        var h = 2166136261u;
        foreach (var ch in string.Join("|", parts))
        {
            unchecked
            {
                h ^= ch;
                h *= 16777619u;
            }
        }
        return h;
    }

    // ------------------------------------------------------------ Variante A: Zellen-Raster
    // Das Raster des Generators muss deckungsgleich mit dem Raster von Kollision und Wegsuche sein
    // (gleiche Zellgröße, gleicher Ursprung), sonst steht eine Figur in der Wand.
    public const int Size = 20;

    private static readonly (int Dx, int Dy)[] Dirs = { (1, 0), (-1, 0), (0, 1), (0, -1) };

    // Schritte vom Start zu jedem Bodenfeld, -1 = unerreichbar. Liefert Erreichbarkeit (Flood-Fill)
    // und Abstände in einem Durchlauf.
    public static int[] BfsSteps(bool[] floor, int start)
    {
        var dist = Enumerable.Repeat(-1, Size * Size).ToArray();
        if (!floor[start]) return dist;
        dist[start] = 0;
        var queue = new Queue<int>();
        queue.Enqueue(start);
        while (queue.Count > 0)
        {
            var k = queue.Dequeue();
            int x = k % Size, y = k / Size;
            foreach (var (dx, dy) in Dirs)
            {
                int nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= Size || ny >= Size) continue; // sonst läuft x in die Nachbarzeile
                var nk = ny * Size + nx;
                if (floor[nk] && dist[nk] == -1)
                {
                    dist[nk] = dist[k] + 1;
                    queue.Enqueue(nk);
                }
            }
        }
        return dist;
    }

    // Räume als Rechtecke an zufällige Stellen; ob sie zusammenhängen, ist dem Würfeln egal. Die
    // Reihenfolge der Zufallsaufrufe ist Teil des Formats: wer sie ändert, bekommt andere Karten.
    public static CaveLayout RollCave(Rng rng, Rules rules)
    {
        var floor = new bool[Size * Size];
        var spawn = 0;
        for (var r = 0; r < rules.Rooms; r++)
        {
            var w = rng.Range(3, 6);
            var h = rng.Range(3, 6);
            var x0 = rng.Range(1, Size - 1 - w); // der Rand bleibt immer Wand
            var y0 = rng.Range(1, Size - 1 - h);
            for (var y = y0; y < y0 + h; y++)
                for (var x = x0; x < x0 + w; x++)
                    floor[y * Size + x] = true;
            if (r == 0) spawn = (y0 + 1) * Size + (x0 + 1); // mitten im ersten Raum: 3x3 um den Start ist frei
        }
        return new CaveLayout(floor, spawn, spawn);
    }

    // Gibt den Grund zurück oder null, wenn alles passt (Text statt bool: man sieht, woran es scheitert).
    public static string? CheckCave(CaveLayout layout, Rules rules)
    {
        var dist = BfsSteps(layout.Floor, layout.Spawn);
        int floorCount = 0, reached = 0, far = layout.Spawn;
        for (var k = 0; k < dist.Length; k++)
        {
            if (layout.Floor[k]) floorCount++;
            if (dist[k] < 0) continue;
            reached++;
            if (dist[k] > dist[far]) far = k; // bei Gleichstand bleibt der kleinere Index: eindeutig
        }
        if (reached != floorCount) return $"Boden nicht verbunden ({reached}/{floorCount})";
        if (dist[far] < rules.MinExitSteps) return $"Ausgang zu nah ({dist[far]} Schritte)";
        layout.Exit = far;
        return null;
    }

    public static (CaveLayout Layout, int Tries, string? Problem) GenerateCave(uint seed, Rules? rules = null)
    {
        rules ??= new Rules();
        string? problem = null;
        for (var n = 0; n < rules.Tries; n++)
        {
            var layout = RollCave(new Rng(MixSeed("cave", seed, n)), rules);
            problem = CheckCave(layout, rules);
            if (problem is null) return (layout, n + 1, null);
        }
        // Obergrenze erreicht: lieber eine leere Halle als eine Endlosschleife. Das Problem geht mit zurück.
        var hall = new bool[Size * Size];
        for (var y = 1; y < Size - 1; y++)
            for (var x = 1; x < Size - 1; x++)
                hall[y * Size + x] = true;
        return (new CaveLayout(hall, Size + 1, (Size - 2) * Size + Size - 2), rules.Tries, problem);
    }

    public static string DrawCave(CaveLayout l)
    {
        var sb = new StringBuilder();
        for (var y = 0; y < Size; y++)
        {
            if (y > 0) sb.Append('\n');
            for (var x = 0; x < Size; x++)
            {
                var k = y * Size + x;
                sb.Append(k == l.Spawn ? 'S' : k == l.Exit ? 'E' : l.Floor[k] ? '.' : '#');
            }
        }
        return sb.ToString();
    }

    // ------------------------------------------------------------ Variante B: Wände als Kanten
    // Jedes Feld ist begehbar, Wände stehen ZWISCHEN zwei Feldern: eine Menge von Kanten. Das Tupel
    // (kleineres Feld, größeres Feld) ist ein Werttyp mit eingebautem Vergleich und taugt direkt als
    // Schlüssel. So gibt es genau eine Wahrheit pro Wand.
    public const int N = 6;
    public const double WallChance = 0.3;

    public static (int, int) EdgeKey(int a, int b) => a < b ? (a, b) : (b, a);

    public static IEnumerable<int> Neighbors(int k)
    {
        int x = k % N, y = k / N;
        if (x + 1 < N) yield return k + 1;
        if (x > 0) yield return k - 1;
        if (y + 1 < N) yield return k + N;
        if (y > 0) yield return k - N;
    }

    public static HashSet<(int, int)> RollWalls(Rng rng)
    {
        var walls = new HashSet<(int, int)>();
        for (var k = 0; k < N * N; k++)
        {
            // Nur nach Osten und Süden schauen: so kommt jede Kante genau einmal dran.
            if (k % N + 1 < N && rng.Next() < WallChance) walls.Add(EdgeKey(k, k + 1));
            if (k + N < N * N && rng.Next() < WallChance) walls.Add(EdgeKey(k, k + N));
        }
        return walls;
    }

    public static int ReachableCount(HashSet<(int, int)> walls, int start)
    {
        var seen = new HashSet<int> { start };
        var queue = new Queue<int>();
        queue.Enqueue(start);
        while (queue.Count > 0)
        {
            var cur = queue.Dequeue();
            foreach (var next in Neighbors(cur))
            {
                // seen.Add liefert false, wenn das Feld schon drin war: Prüfen und Merken in einem Schritt.
                if (walls.Contains(EdgeKey(cur, next)) || !seen.Add(next)) continue;
                queue.Enqueue(next);
            }
        }
        return seen.Count;
    }

    public static (HashSet<(int, int)> Walls, int Tries) GenerateBoard(uint seed, int tries = 100)
    {
        for (var n = 0; n < tries; n++)
        {
            var walls = RollWalls(new Rng(MixSeed("board", seed, n)));
            if (ReachableCount(walls, 0) == N * N) return (walls, n + 1);
        }
        return (new HashSet<(int, int)>(), tries); // Notlösung: Feld ohne Wände
    }
}

public static class Program
{
    public static void Main()
    {
        var cave = MapGen.GenerateCave(3);
        var steps = MapGen.BfsSteps(cave.Layout.Floor, cave.Layout.Spawn)[cave.Layout.Exit];
        // Erwartet (wie in den anderen Sprachfassungen): cave seed=3 tries=2 spawn=132 exit=367 steps=17
        Console.WriteLine($"cave seed=3 tries={cave.Tries} spawn={cave.Layout.Spawn} exit={cave.Layout.Exit} steps={steps}");
        Console.WriteLine(MapGen.DrawCave(cave.Layout));
        Check(cave.Problem is null && cave.Tries == 2 && cave.Layout.Spawn == 132 && cave.Layout.Exit == 367 && steps == 17);
        Check(MapGen.CheckCave(cave.Layout, new Rules()) is null);
        Check(MapGen.DrawCave(MapGen.GenerateCave(3).Layout) == MapGen.DrawCave(cave.Layout)); // gleicher Seed
        Check(MapGen.DrawCave(MapGen.GenerateCave(4).Layout) != MapGen.DrawCave(cave.Layout)); // anderer Seed

        var hall = MapGen.GenerateCave(3, new Rules(Tries: 3, MinExitSteps: 999)); // unerfüllbare Regel: Notlösung
        Check(hall.Problem is not null && hall.Tries == 3);

        var board = MapGen.GenerateBoard(3);
        Console.WriteLine($"board seed=3 tries={board.Tries} walls={board.Walls.Count}");
        Check(MapGen.ReachableCount(board.Walls, 0) == MapGen.N * MapGen.N && board.Tries == 2 && board.Walls.Count == 15);
        Check(MapGen.EdgeKey(3, 9) == MapGen.EdgeKey(9, 3));
        Console.WriteLine("ok");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

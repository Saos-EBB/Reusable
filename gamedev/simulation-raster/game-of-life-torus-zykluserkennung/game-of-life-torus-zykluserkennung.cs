/*
 * Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung
 *
 * Wozu:      Grundmuster für jeden Zellautomaten und jede Raster-Simulation: aus einem Feld das nächste berechnen,
 *            ohne dass sich Lesen und Schreiben stören, Ränder ohne Sonderfälle behandeln und erkennen, wann sich
 *            die Simulation nur noch wiederholt.
 * Ablauf:    1. Startfeld als bool[,] anlegen.
 *            2. Für jede Zelle die 8 Nachbarn zählen; über den Rand hinaus geht es auf der anderen Seite weiter (Torus).
 *            3. Regel anwenden und das Ergebnis in ein NEUES Feld schreiben.
 *            4. Jedes Feld unter einem Schlüssel mit seiner Generationsnummer in einem Dictionary merken.
 *            5. Taucht ein Schlüssel wieder auf, wiederholt sich ab hier alles: abbrechen und die Generation nennen.
 * Herkunft:  eigenes Projekt (privat): GameOfLife/GameOfLife.java (Java; hier nach C# übertragen).
 *            Abweichung: Dictionary vom Feld auf die Generation statt Vergleich mit der ganzen Historie.
 * Braucht:   .NET 8, C# 12.
 * Starten:   dotnet new console -o life && diese Datei als Program.cs hineinkopieren && dotnet run --project life
 *            dotnet run --project life -- watch    (zufälliges Feld als Animation im Terminal)
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading;

// ---------------------------------------------------------------- Demo (Top-Level-Anweisungen müssen vor den Typen stehen)
if (args.Length > 0 && args[0] == "watch")
{
    var random = new Random();
    var start = new bool[Life.Rows, Life.Cols];
    for (int x = 0; x < Life.Rows; x++)
        for (int y = 0; y < Life.Cols; y++) start[x, y] = random.NextDouble() < Life.AliveProbability;

    Result r = Life.Run(start, Life.MaxGenerations, grid =>
    {
        Console.Write("\u001b[2J\u001b[H" + Life.Render(grid));
        Thread.Sleep(Life.FrameMs);
    });
    Console.WriteLine(r.RepeatsGeneration is int g
        ? $"Generation {r.Generations} gleicht Generation {g}"
        : $"Keine Wiederholung in {r.Generations} Generationen");
    return;
}

// Blinker: wechselt zwischen waagrecht und senkrecht, Periode 2.
bool[,] blinker = Life.Parse(".....", ".....", ".###.", ".....", ".....");
Require(Life.Render(Life.NextGeneration(blinker)) == ".....\n..#..\n..#..\n..#..\n.....\n", "Blinker dreht sich");
Require(Life.Run(blinker, 100) == new Result(2, 0), "Generation 2 gleicht Generation 0");

// Block: Stillleben, schon die nächste Generation ist gleich.
Require(Life.Run(Life.Parse("....", ".##.", ".##.", "...."), 100) == new Result(1, 0), "Block steht still");

// Umlauf: der Blinker liegt über dem Rand (Spalten 4, 0, 1) und verhält sich wie in der Mitte.
bool[,] wrapped = Life.Parse(".....", ".....", "##..#", ".....", ".....");
Require(Life.CountNeighbors(wrapped, 2, 0) == 2, "Nachbarn über den Rand hinweg");
Require(Life.Render(Life.NextGeneration(wrapped)) == ".....\n#....\n#....\n#....\n.....\n", "Blinker über dem Rand");

// Gleiter auf einem 6x6-Torus: wandert je 4 Generationen ein Feld diagonal, nach 24 ist er wieder am Start.
string[] glider = [".#....", "..#...", "###...", "......", "......", "......"];
Require(Life.Run(Life.Parse(glider), 100) == new Result(24, 0), "Gleiter kommt nach 24 Generationen zurück");
Require(Life.Run(Life.Parse(glider), 3) == new Result(3, null), "Obergrenze greift");

Console.WriteLine("demo ok: Blinker, Block, Umlauf und Gleiter geprüft");

static void Require(bool ok, string what) { if (!ok) throw new Exception("fehlgeschlagen: " + what); }

// ---------------------------------------------------------------- Muster
/// <summary>Wie viele Generationen gerechnet wurden und welcher früheren die letzte gleicht (null = keiner).</summary>
public readonly record struct Result(int Generations, int? RepeatsGeneration);

public static class Life
{
    // Einstellwerte an einer Stelle oben.
    public const int Rows = 20;
    public const int Cols = 50;
    public const int MaxGenerations = 1000;
    public const double AliveProbability = 0.2;
    public const int FrameMs = 120;

    // bool[,] (rechteckiges Feld) statt bool[][] (Feld von Feldern): ein Speicherblock, alle Zeilen garantiert gleich lang.
    // Nachbarn zählen mit Umlauf am Rand.
    // (x + dx + rows) % rows: das "+ rows" ist nötig, weil -1 % rows in C# -1 ergibt und nicht rows - 1.
    public static int CountNeighbors(bool[,] grid, int x, int y)
    {
        int rows = grid.GetLength(0), cols = grid.GetLength(1), count = 0;
        for (int dx = -1; dx <= 1; dx++)
        {
            for (int dy = -1; dy <= 1; dy++)
            {
                if (dx == 0 && dy == 0) continue;           // die Zelle selbst ist kein Nachbar
                if (grid[(x + dx + rows) % rows, (y + dy + cols) % cols]) count++;
            }
        }
        return count;
    }

    // Conways Regeln in einer Zeile: Geburt bei genau 3 Nachbarn, Überleben bei 2 oder 3.
    public static bool Rule(bool alive, int neighbors) => neighbors == 3 || (alive && neighbors == 2);

    // Immer in ein neues Feld schreiben. Ändert man das gelesene Feld, zählen die Zellen weiter unten
    // schon mit den neuen Nachbarn oben.
    public static bool[,] NextGeneration(bool[,] grid)
    {
        int rows = grid.GetLength(0), cols = grid.GetLength(1);
        var next = new bool[rows, cols];
        for (int x = 0; x < rows; x++)
            for (int y = 0; y < cols; y++)
                next[x, y] = Rule(grid[x, y], CountNeighbors(grid, x, y));
        return next;
    }

    // Schlüssel für das Dictionary. Ein Array selbst taugt nicht: Arrays vergleichen nach Verweis,
    // zwei Felder mit gleichem Inhalt wären verschiedene Schlüssel. Ein string vergleicht nach Inhalt.
    public static string Render(bool[,] grid)
    {
        var sb = new StringBuilder();
        for (int x = 0; x < grid.GetLength(0); x++)
        {
            for (int y = 0; y < grid.GetLength(1); y++) sb.Append(grid[x, y] ? '#' : '.');
            sb.Append('\n');
        }
        return sb.ToString();
    }

    /// <summary>Rechnet, bis sich ein Feld wiederholt oder maxGenerations erreicht ist. onFrame bekommt jede Generation.</summary>
    public static Result Run(bool[,] start, int maxGenerations, Action<bool[,]>? onFrame = null)
    {
        var seen = new Dictionary<string, int>();
        bool[,] current = start;
        for (int generation = 0; generation < maxGenerations; generation++)
        {
            seen[Render(current)] = generation;
            onFrame?.Invoke(current);
            bool[,] next = NextGeneration(current);
            // Der Automat ist deterministisch: gleiches Feld -> gleiche Zukunft. Ein Treffer heißt Endlosschleife.
            if (seen.TryGetValue(Render(next), out int match)) return new Result(generation + 1, match);
            current = next;
        }
        return new Result(maxGenerations, null);
    }

    /// <summary>Feld aus Textzeilen bauen ('#' = lebt), für Tests und feste Startmuster.</summary>
    public static bool[,] Parse(params string[] lines)
    {
        var grid = new bool[lines.Length, lines[0].Length];
        for (int x = 0; x < lines.Length; x++)
            for (int y = 0; y < lines[x].Length; y++) grid[x, y] = lines[x][y] == '#';
        return grid;
    }
}

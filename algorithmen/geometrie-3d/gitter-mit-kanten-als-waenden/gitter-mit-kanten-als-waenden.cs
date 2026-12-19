/*
 * Gitterkarte: Wände als Kanten-Set
 * Wozu:      Karte aus Feldern, zwischen denen Wände stehen können (Labyrinth, Dungeon). Die Wand gehört zu
 *            keinem der beiden Felder, sondern zur Kante dazwischen. So gibt es genau eine Stelle, an der sie
 *            steht, und "von A nach B gesperrt, von B nach A offen" kann nicht passieren.
 * Ablauf:    1. Feld = record struct Coord(X, Y). Wand = record struct Edge, über Edge.Between() sortiert.
 *            2. Alle Wände liegen in EINEM HashSet<Edge>.
 *            3. Neighbor(): Nachbarfeld über eine Delta-Tabelle pro Richtung, null am Kartenrand.
 *            4. Move(): Nachbar holen, Kante nachschlagen, Ergebnis als Moved | Blocked (abstract record).
 * Herkunft:  eigenes Projekt (privat): games/text-adventure/newPke/logik/map/grid.ts, logik/map/types.ts (TypeScript; dort sind
 *            Felder Strings "x,y" und Kanten sortierte Strings "a|b")
 * Braucht:   .NET 8 (record struct, Top-Level-Statements, nullable aktiviert)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections.Generic;

var map = new GridMap(size: 8, goal: new Coord(7, 7));
map.AddWall(new Coord(2, 0), new Coord(3, 0));
map.AddWall(new Coord(3, 1), new Coord(2, 1));   // "falsch herum" angegeben: Edge.Between sortiert
map.AddWall(new Coord(4, 3), new Coord(4, 4));
map.AddWall(new Coord(5, 3), new Coord(5, 4));

Check(Edge.Between(new Coord(3, 2), new Coord(4, 2)) == Edge.Between(new Coord(4, 2), new Coord(3, 2)), "Kante ist richtungslos");

Check(map.Move(Dir.S) is Blocked, "Kartenrand");
map.Move(Dir.E);
map.Move(Dir.E);
string text = map.Move(Dir.E) switch              // Wand zwischen (2,0) und (3,0)
{
    Moved m => $"moved to {m.To}",
    Blocked => "Blocked.",
    _ => throw new InvalidOperationException(),   // C# kennt keine geschlossenen Hierarchien, darum der Default
};
Check(text == "Blocked." && map.Steps == 2, "blockierter Zug zählt nicht");
Check(!map.CanMove(new Coord(3, 0), Dir.W), "dieselbe Wand von der anderen Seite");
Check(!map.CanMove(new Coord(3, 1), Dir.W), "Reihenfolge beim Anlegen ist egal");

// Breitensuche über CanMove: kürzester Weg zum Ziel trotz Wänden.
var start = new Coord(0, 0);
var dist = new Dictionary<Coord, int> { [start] = 0 };
var queue = new Queue<Coord>();
queue.Enqueue(start);
while (queue.Count > 0)
{
    Coord cur = queue.Dequeue();
    foreach (Dir dir in Enum.GetValues<Dir>())
    {
        if (!map.CanMove(cur, dir)) continue;
        Coord next = map.Neighbor(cur, dir)!.Value;
        if (dist.TryAdd(next, dist[cur] + 1)) queue.Enqueue(next);
    }
}
Check(dist.Count == 64, "jedes Feld erreichbar");
Check(dist[new Coord(7, 7)] == 14, "kürzester Weg = 14");
Console.WriteLine("ok");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

/// record struct: Gleichheit und Hashcode nach Inhalt, ohne Heap-Objekt. Taugt direkt als Set-Schlüssel.
public readonly record struct Coord(int X, int Y);

public enum Dir { N, E, S, W }

/// Kante mit sortierten Enden: Between(a, b) == Between(b, a), darum reicht EIN Eintrag pro Wand.
/// Immer über Between bauen; der Konstruktor selbst sortiert nicht.
public readonly record struct Edge(Coord A, Coord B)
{
    public static Edge Between(Coord a, Coord b) =>
        (a.X, a.Y).CompareTo((b.X, b.Y)) <= 0 ? new Edge(a, b) : new Edge(b, a);
}

/// Ergebnis als zwei Fälle statt Exception: gegen die Wand laufen ist ein normaler Spielzug.
public abstract record MoveResult;
public sealed record Moved(Coord To, bool Goal) : MoveResult;
public sealed record Blocked : MoveResult;

public sealed class GridMap
{
    private static readonly Dictionary<Dir, (int Dx, int Dy)> Delta = new()
    {
        [Dir.N] = (0, 1), [Dir.E] = (1, 0), [Dir.S] = (0, -1), [Dir.W] = (-1, 0),
    };

    private readonly int size;
    private readonly Coord goal;
    // EINE Wahrheit für Wände: Kanten, keine Booleans pro Feld (die wären pro Wand zwei Einträge, die
    // auseinanderlaufen können).
    private readonly HashSet<Edge> walls = new();

    public Coord Pos { get; private set; } = new(0, 0);
    public int Steps { get; private set; }

    public GridMap(int size, Coord goal)
    {
        this.size = size;
        this.goal = goal;
    }

    public void AddWall(Coord a, Coord b) => walls.Add(Edge.Between(a, b));

    public Coord? Neighbor(Coord from, Dir dir)
    {
        var (dx, dy) = Delta[dir];
        int nx = from.X + dx, ny = from.Y + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) return null;
        return new Coord(nx, ny);
    }

    public bool CanMove(Coord from, Dir dir) =>
        Neighbor(from, dir) is Coord to && !walls.Contains(Edge.Between(from, to));

    public MoveResult Move(Dir dir)
    {
        if (Neighbor(Pos, dir) is not Coord to || walls.Contains(Edge.Between(Pos, to)))
            return new Blocked();   // Zustand bleibt unverändert
        Pos = to;
        Steps++;
        return new Moved(to, to == goal);
    }
}

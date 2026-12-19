/*
 * Stoffgitter mit Verlet-Integration und Distanz-Constraints (nur die Physik, ohne Anzeige)
 *
 * Wozu:      Ein Gitter aus Knoten, das sich wie Stoff verhält: Ein Knoten wird gezogen, die Nachbarn
 *            folgen als Kegel, losgelassen schwingt alles in die Ruhelage zurück. Ohne
 *            Physik-Bibliothek und stabil bei jedem Ziehen.
 *            Verfahren nach Thomas Jakobsen, "Advanced Character Physics" (2001).
 * Ablauf:    1. Verlet-Schritt: Es wird keine Geschwindigkeit gespeichert. Jeder Knoten merkt sich
 *               seine vorige Position; Geschwindigkeit = aktuelle minus vorige Position.
 *            2. Anker-Feder: jeder Knoten wird ein Stück zu seinem Ruhepunkt gezogen.
 *            3. Genau EIN Knoten wird pro Schritt zu einem Zielpunkt gezogen (Zeiger oder Skript).
 *            4. Constraints: für jede Gitterkante den Abstand in Richtung Ruhelänge korrigieren,
 *               mehrmals pro Schritt. Erst dadurch folgen die Nachbarn.
 * Herkunft:  eigenes Projekt (privat): src/hero/cloth.ts (update, satisfyConstraints, buildGrid), dort TypeScript.
 *            Canvas, Zeiger-Bedienung, Drift und geskriptete Züge stehen in verlet-stoff.ts daneben.
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp verlet-stoff.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Linq;

/// <summary>Der eine Knoten, der in diesem Schritt gezogen wird. Strength 0..1 = Anteil des Wegs pro Schritt.</summary>
public readonly record struct Pin(int Index, double X, double Y, double Strength);

public sealed class ClothSim
{
    public const double Spacing = 23;    // Ruheabstand zweier Nachbarknoten
    public const int Iterations = 4;     // Constraint-Durchgänge pro Schritt: mehr = steiferer Stoff
    public const double Damping = 0.98;  // Anteil der Geschwindigkeit, der pro Schritt erhalten bleibt
    public const double AnchorK = 0.02;  // Stärke der Feder zum Ruhepunkt; 0 = Stoff bleibt liegen

    public int Cols { get; }
    public int Rows { get; }
    public int Count { get; }
    // Ein Array je Feld statt eines Objekts je Knoten: die Schleifen laufen pro Schritt mehrmals
    // über alle Knoten und Kanten; double[] liegt dicht im Speicher, Objekte wären verstreut.
    public double[] X { get; }
    public double[] Y { get; }
    public double[] RestX { get; }
    public double[] RestY { get; }
    private readonly double[] _prevX, _prevY;
    /// <summary>Jede Gitterkante als Paar von Knotenindizes; alle haben die Ruhelänge Spacing.</summary>
    public (int A, int B)[] Edges { get; }

    public ClothSim(int cols, int rows)
    {
        Cols = cols;
        Rows = rows;
        Count = cols * rows;
        RestX = Enumerable.Range(0, Count).Select(i => (i % cols) * Spacing).ToArray();
        RestY = Enumerable.Range(0, Count).Select(i => (i / cols) * Spacing).ToArray();
        // Clone(), nicht "X = RestX": sonst wären es dieselben Arrays.
        // Vorige = aktuelle Position heißt: Startgeschwindigkeit 0.
        X = (double[])RestX.Clone();
        Y = (double[])RestY.Clone();
        _prevX = (double[])RestX.Clone();
        _prevY = (double[])RestY.Clone();

        Edges = Enumerable.Range(0, Count).SelectMany(i => new[]
        {
            (A: i, B: i + 1, Ok: i % cols < cols - 1),  // nach rechts
            (A: i, B: i + cols, Ok: i + cols < Count),  // nach unten
        }).Where(e => e.Ok).Select(e => (e.A, e.B)).ToArray();
    }

    /// <summary>Nächster Knoten zu (px, py) innerhalb von maxDistance, sonst -1.</summary>
    public int Nearest(double px, double py, double maxDistance)
    {
        int best = -1;
        double bestSq = maxDistance * maxDistance; // Quadrate vergleichen spart die Wurzel
        for (int i = 0; i < Count; i++)
        {
            double dx = X[i] - px, dy = Y[i] - py;
            if (dx * dx + dy * dy < bestSq)
            {
                bestSq = dx * dx + dy * dy;
                best = i;
            }
        }
        return best;
    }

    public void Step(Pin? pin = null)
    {
        for (int i = 0; i < Count; i++)
        {
            double cx = X[i], cy = Y[i];
            // Verlet: die Geschwindigkeit steckt im Unterschied zur vorigen Position. Wird ein
            // Knoten später von einem Constraint verschoben, ändert sich seine Geschwindigkeit
            // automatisch mit. Deshalb bleibt das Verfahren stabil, wo
            // "Position += Geschwindigkeit" explodiert.
            double vx = (cx - _prevX[i]) * Damping;
            double vy = (cy - _prevY[i]) * Damping;
            _prevX[i] = cx;
            _prevY[i] = cy;
            double mx = cx + vx, my = cy + vy; // hier käme Schwerkraft dazu (my += g)
            X[i] = mx + (RestX[i] - mx) * AnchorK;
            Y[i] = my + (RestY[i] - my) * AnchorK;
        }
        if (pin is Pin p)
        {
            X[p.Index] += (p.X - X[p.Index]) * p.Strength;
            Y[p.Index] += (p.Y - Y[p.Index]) * p.Strength;
        }
        for (int pass = 0; pass < Iterations; pass++) SatisfyConstraints(pin?.Index ?? -1);
    }

    private void SatisfyConstraints(int pinned)
    {
        foreach (var (a, b) in Edges)
        {
            double dx = X[b] - X[a], dy = Y[b] - Y[a];
            double dist = Math.Sqrt(dx * dx + dy * dy);
            if (dist == 0) dist = 0.0001; // zwei Knoten exakt aufeinander: sonst Division durch 0
            double diff = (dist - Spacing) / dist;
            double halfX = dx * 0.5 * diff, halfY = dy * 0.5 * diff;
            // Normal teilen sich beide Enden die Korrektur. Der gezogene Knoten gilt als
            // unbeweglich: sein Nachbar übernimmt die ganze Korrektur. Sonst würden die
            // Constraints den Knoten vom Zielpunkt wegziehen.
            if (a == pinned)
            {
                X[b] -= halfX * 2;
                Y[b] -= halfY * 2;
            }
            else if (b == pinned)
            {
                X[a] += halfX * 2;
                Y[a] += halfY * 2;
            }
            else
            {
                X[a] += halfX;
                Y[a] += halfY;
                X[b] -= halfX;
                Y[b] -= halfY;
            }
        }
    }

    /// <summary>Auslenkung eines Knotens aus seiner Ruhelage.</summary>
    public double Moved(int i) => Math.Sqrt(Math.Pow(X[i] - RestX[i], 2) + Math.Pow(Y[i] - RestY[i], 2));

    public double MaxMoved() => Enumerable.Range(0, Count).Max(Moved);
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        const int cols = 15;
        var sim = new ClothSim(cols, 11);
        const int center = 5 * cols + 7;

        Check(sim.Edges.Length == 14 * 11 + 15 * 10, "Kantenzahl");
        for (int i = 0; i < 10; i++) sim.Step();
        Check(sim.MaxMoved() < 1e-9, "in Ruhe bewegt sich nichts");

        // Mittleren Knoten 30 Schritte lang 100 Einheiten nach rechts ziehen.
        Check(sim.Nearest(sim.RestX[center] + 3, sim.RestY[center] - 2, 50) == center, "nächster Knoten");
        var target = new Pin(center, sim.RestX[center] + 100, sim.RestY[center], 0.5);
        for (int i = 0; i < 30; i++) sim.Step(target);
        Check(Math.Abs(sim.X[center] - target.X) < 5, "gezogener Knoten ist am Ziel");
        // Kegel: je weiter weg vom gezogenen Knoten, desto weniger Auslenkung.
        Check(sim.Moved(center) > sim.Moved(center + 1) && sim.Moved(center + 1) > sim.Moved(center + 4), "abgestuft");
        Check(sim.Moved(center + 1) > 20 && sim.X[center + 1] > sim.RestX[center + 1], "Nachbar wird mitgezogen");

        // Auslenkung in x entlang der mittleren Zeile: links vom Griff wird der Stoff mitgezogen, rechts staucht er sich.
        Console.WriteLine(string.Join(" ", Enumerable.Range(0, cols)
            .Select(c => (sim.X[5 * cols + c] - sim.RestX[5 * cols + c]).ToString("F0").PadLeft(4))));

        // Loslassen: Anker-Feder und Dämpfung bringen alles zurück in die Ruhelage.
        for (int i = 0; i < 1500; i++) sim.Step();
        Check(sim.MaxMoved() < 0.5, "kehrt in die Ruhelage zurück");
        Console.WriteLine("ok");
    }
}

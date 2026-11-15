/*
 * Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe
 *
 * Wozu:      Eine Spielfigur (Kreis mit Radius, Füße auf Höhe y) soll nicht durch Bäume und Mauern
 *            laufen, aber auf niedrige Dinge hinaufsteigen und oben darauf stehen können. Bei
 *            hunderten Hindernissen darf nicht jedes pro Frame geprüft werden.
 * Ablauf:    1. Jedes Hindernis beim Anlegen in alle Rasterzellen eintragen, die es berührt.
 *            2. Abfrage: nur die Zellen um die Figur durchgehen, Doppelte per Stempel überspringen.
 *            3. groundAt: höchste Oberkante unter dem Punkt, die höchstens eine Stufe über den
 *               Füßen liegt (sonst zählt nur das Gelände).
 *            4. resolve: aus jedem Hindernis herausschieben, dessen Oberkante MEHR als eine Stufe
 *               über den Füßen liegt. Kreis: entlang der Verbindungslinie. Box: Figur in das
 *               Koordinatensystem der Box drehen, nächsten Punkt per clamp bestimmen, zurückdrehen.
 *            5. Bis zu drei Durchgänge, weil das Herausschieben in ein anderes Hindernis führen kann.
 * Herkunft:  AoeGrinder: src/collision.ts (add, near, groundAt, push, resolve), dort TypeScript
 *            Weggelassen: Rampen mit Höhenfunktion, Unterkanten (Durchgänge), Ausweich-Steuerung,
 *            Treppen-Routen, Schwerkraft, Kartenrand.
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp kollision-raster-kreise-boxen.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>Veränderliche Position: Resolve schreibt hinein. Y = Höhe der Füße.</summary>
public sealed class Position
{
    public double X, Y, Z;
    public Position(double x, double y, double z) { X = x; Y = y; Z = z; }
}

public abstract class Collider
{
    public double X { get; }
    public double Z { get; }
    /// <summary>Absolute Höhe der Oberkante; PositiveInfinity = unüberwindbare Wand.</summary>
    public double Top { get; }
    /// <summary>Stempel der letzten Abfrage, die dieses Hindernis gefunden hat.</summary>
    internal long Seen;

    protected Collider(double x, double z, double top) { X = x; Z = z; Top = top; }

    public abstract bool Contains(double px, double pz);

    /// <summary>Schiebt pos heraus; liefert true, wenn geschoben wurde.</summary>
    public abstract bool Push(Position pos, double radius);
}

public sealed class Circle : Collider
{
    public double R { get; }

    public Circle(double x, double z, double r, double top) : base(x, z, top) { R = r; }

    public override bool Contains(double px, double pz)
    {
        double dx = px - X, dz = pz - Z;
        return dx * dx + dz * dz <= R * R; // ohne Wurzel vergleichen
    }

    public override bool Push(Position pos, double radius)
    {
        double dx = pos.X - X, dz = pos.Z - Z;
        double distance = Math.Sqrt(dx * dx + dz * dz), min = R + radius;
        if (distance >= min - CollisionWorld.Eps) return false;
        // Genau im Mittelpunkt gibt es keine Richtung (Division durch 0): dann feste Richtung +x.
        double nx = distance > 1e-4 ? dx / distance : 1, nz = distance > 1e-4 ? dz / distance : 0;
        pos.X = X + nx * min;
        pos.Z = Z + nz * min;
        return true;
    }
}

public sealed class Box : Collider
{
    private readonly double _hw, _hd;   // halbe Breite (lokale x-Achse), halbe Tiefe (lokale z-Achse)
    private readonly double _cos, _sin; // Drehung einmal beim Anlegen ausrechnen, nicht bei jeder Abfrage

    public Box(double x, double z, double w, double d, double ry, double top) : base(x, z, top)
    {
        _hw = w / 2;
        _hd = d / 2;
        _cos = Math.Cos(ry);
        _sin = Math.Sin(ry);
    }

    public override bool Contains(double px, double pz)
    {
        // Punkt in das Koordinatensystem der Box drehen; dort ist sie achsparallel.
        double dx = px - X, dz = pz - Z;
        return Math.Abs(dx * _cos - dz * _sin) <= _hw && Math.Abs(dx * _sin + dz * _cos) <= _hd;
    }

    public override bool Push(Position pos, double radius)
    {
        double dx = pos.X - X, dz = pos.Z - Z;
        double lx = dx * _cos - dz * _sin, lz = dx * _sin + dz * _cos;
        double ox = lx - Math.Clamp(lx, -_hw, _hw); // Abstand zum nächsten Punkt der Box
        double oz = lz - Math.Clamp(lz, -_hd, _hd);
        double distance = Math.Sqrt(ox * ox + oz * oz);
        if (distance >= radius - CollisionWorld.Eps) return false;
        double px, pz;
        if (distance > 1e-4)
        {
            // Mittelpunkt liegt außerhalb: von der nächsten Kante oder Ecke weg.
            px = ox / distance * (radius - distance);
            pz = oz / distance * (radius - distance);
        }
        else
        {
            // Mittelpunkt liegt in der Box: über die nächstgelegene Seite hinaus.
            double exitX = _hw - Math.Abs(lx), exitZ = _hd - Math.Abs(lz);
            px = exitX < exitZ ? Math.CopySign(exitX + radius, lx) : 0;
            pz = exitX < exitZ ? 0 : Math.CopySign(exitZ + radius, lz);
        }
        // Verschiebung zurück ins Weltsystem drehen (Umkehrung der Drehung oben).
        pos.X += px * _cos + pz * _sin;
        pos.Z += -px * _sin + pz * _cos;
        return true;
    }
}

public sealed class CollisionWorld
{
    /// <summary>Stufenhöhe: so viel höher als die Füße darf eine Kante liegen, damit man noch hinaufkommt.</summary>
    public const double Step = 0.6;
    /// <summary>
    /// Kantenlänge einer Rasterzelle. Faustregel: etwas größer als die meisten Hindernisse. Zu klein:
    /// große Hindernisse stehen in sehr vielen Zellen. Zu groß: jede Zelle enthält fast alles.
    /// Im Original dieselbe Zellgröße wie im Kartengenerator, damit beide dasselbe Raster meinen.
    /// </summary>
    public const double Cell = 8;
    /// <summary>
    /// Toleranz für "berührt gerade noch": nach dem Herausschieben ist der Abstand rechnerisch genau
    /// der Radius, durch Rundung manchmal ein Haar kleiner. Ohne Toleranz gäbe es Dauertreffer.
    /// </summary>
    public const double Eps = 1e-9;

    // Ein Tupel aus zwei int ist ein Werttyp mit eingebautem Vergleich und Hash: als Schlüssel
    // ideal, kein Packen in eine Zahl nötig.
    private readonly Dictionary<(int, int), List<Collider>> _grid = new();
    private readonly Func<double, double, double> _terrain;
    private long _stamp;

    public CollisionWorld(Func<double, double, double>? terrain = null)
    {
        _terrain = terrain ?? ((_, _) => 0);
    }

    // Math.Floor, nicht (int)-Cast: der Cast schneidet zur 0 hin ab und legt -0.5 und +0.5 in dieselbe Zelle.
    private static int CellOf(double value) => (int)Math.Floor(value / Cell);

    private static IEnumerable<(int, int)> Cells(double x, double z, double reach)
    {
        for (int ix = CellOf(x - reach); ix <= CellOf(x + reach); ix++)
            for (int iz = CellOf(z - reach); iz <= CellOf(z + reach); iz++)
                yield return (ix, iz);
    }

    private T Add<T>(T collider, double reach) where T : Collider
    {
        foreach (var key in Cells(collider.X, collider.Z, reach))
        {
            if (!_grid.TryGetValue(key, out List<Collider>? cell)) _grid[key] = cell = new List<Collider>();
            cell.Add(collider);
        }
        return collider;
    }

    public Circle AddCircle(double x, double z, double r, double top = double.PositiveInfinity) =>
        Add(new Circle(x, z, r, top), r);

    /// <summary>Box mit Breite w, Tiefe d, um den Winkel ry (Bogenmaß) um die Hochachse gedreht.</summary>
    public Box AddBox(double x, double z, double w, double d, double ry = 0, double top = double.PositiveInfinity) =>
        // Reichweite = halbe Diagonale: der Umkreis deckt die Box in jeder Drehung ab.
        Add(new Box(x, z, w, d, ry, top), Math.Sqrt(w * w + d * d) / 2);

    /// <summary>Hindernisse aus allen Zellen, die der Kreis um (x, z) berührt. Jedes genau einmal.</summary>
    public List<Collider> Near(double x, double z, double r)
    {
        // Ein Hindernis steht in mehreren Zellen. Statt ein HashSet zu füllen, bekommt jede Abfrage
        // eine laufende Nummer; wer sie schon trägt, wurde in dieser Abfrage bereits gefunden.
        // (Nicht threadsicher: zwei gleichzeitige Abfragen würden sich die Stempel überschreiben.)
        _stamp++;
        var found = new List<Collider>();
        foreach (var key in Cells(x, z, r))
        {
            if (!_grid.TryGetValue(key, out List<Collider>? cell)) continue;
            foreach (Collider c in cell)
            {
                if (c.Seen == _stamp) continue;
                c.Seen = _stamp;
                found.Add(c);
            }
        }
        return found;
    }

    /// <summary>Höhe, auf der man an (x, z) steht, wenn die Füße gerade auf currentY sind.</summary>
    public double GroundAt(double x, double z, double currentY)
    {
        double ground = _terrain(x, z);
        foreach (Collider c in Near(x, z, 0))
        {
            // Nur Oberkanten, die man von currentY aus erreicht. Ein Dach über dem Kopf zählt nicht.
            if (c.Contains(x, z) && c.Top > ground && c.Top <= currentY + Step) ground = c.Top;
        }
        return ground;
    }

    /// <summary>
    /// Schiebt pos aus allen blockierenden Hindernissen. Weil nur senkrecht zur Oberfläche geschoben
    /// wird, bleibt die Bewegung parallel zur Wand erhalten: die Figur gleitet daran entlang.
    /// </summary>
    public bool Resolve(Position pos, double radius)
    {
        bool hit = false;
        // Mehrere Durchgänge: das Herausschieben aus A kann in B hineinführen (Ecke zwischen zwei
        // Mauern). Drei reichen in der Praxis; die feste Grenze verhindert eine Endlosschleife.
        for (int pass = 0; pass < 3; pass++)
        {
            bool moved = false;
            foreach (Collider c in Near(pos.X, pos.Z, radius))
            {
                // Niedrig genug zum Hinaufsteigen: blockiert nicht, GroundAt hebt die Figur an.
                if (pos.Y + Step < c.Top && c.Push(pos, radius)) moved = hit = true;
            }
            if (!moved) break;
        }
        return hit;
    }
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    private static bool Close(double a, double b) => Math.Abs(a - b) < 1e-9;

    public static void Main()
    {
        var world = new CollisionWorld();
        Circle tree = world.AddCircle(0, 0, 1); // Wand: top = unendlich
        world.AddCircle(100, 100, 1);
        Circle plaza = world.AddCircle(40, 40, 15, top: 0.3); // großer flacher Kreis über viele Zellen

        // Raster: nur Nahes wird geliefert, und das große Hindernis trotz vieler Zellen nur einmal.
        Check(world.Near(0.5, 0, 0.5).SequenceEqual(new Collider[] { tree }), "nur der Baum ist nah");
        Check(world.Near(40, 40, 20).Count(c => ReferenceEquals(c, plaza)) == 1, "keine Doppelten");
        Check(world.Near(-50, -50, 1).Count == 0, "leere Gegend");

        // Kreis: Figur (Radius 0.5) steckt im Baum und wird an den Rand geschoben.
        var p = new Position(0.5, 0, 0);
        Check(world.Resolve(p, 0.5) && Close(p.X, 1.5) && Close(p.Z, 0), "aus dem Kreis geschoben");
        Check(!world.Resolve(p, 0.5), "danach frei");

        // Stufenhöhe: 0.3 hoch ist begehbar (keine Kollision, Boden hebt sich).
        Check(!world.Resolve(new Position(40, 0, 40), 0.5), "niedrige Kante blockiert nicht");
        Check(world.GroundAt(40, 40, 0) == 0.3, "man steht oben");

        // Kiste 2 hoch: von unten eine Wand, von einer Höhe ab 1.4 aus begehbar.
        world.AddBox(20, 0, 2, 2, top: 2);
        Check(world.GroundAt(20, 0, 0) == 0, "von unten nicht erreichbar");
        Check(world.GroundAt(20, 0, 1.5) == 2, "von 1.5 aus erreichbar");
        var atCrate = new Position(18.8, 0, 0);
        Check(world.Resolve(atCrate, 0.5) && Close(atCrate.X, 18.5), "Kiste blockiert am Boden");
        Check(!world.Resolve(new Position(18.8, 1.5, 0), 0.5), "auf Höhe 1.5 blockiert sie nicht mehr");

        // Gleiten: Mauer bei x = 2..3. Die Figur wird nur in x zurückgeschoben, z bleibt erhalten.
        world.AddBox(2.5, 30, 1, 10);
        var slider = new Position(1.8, 0, 31);
        Check(world.Resolve(slider, 0.5) && Close(slider.X, 1.5) && slider.Z == 31, "gleitet an der Mauer");

        // Gedrehte Box: 4 x 1, um 45 Grad gedreht. Ihre lange Achse zeigt dann nach (cos, -sin).
        double angle = Math.PI / 4;
        world.AddBox(60, 0, 4, 1, angle);
        var inside = new Position(60 + 1.5 * Math.Cos(angle), 0, -1.5 * Math.Sin(angle));
        Check(world.Resolve(inside, 0.3), "Punkt auf der gedrehten Achse steckt in der Box");
        Check(!world.Resolve(inside, 0.3), "nach dem Herausschieben frei");
        Check(!world.Resolve(new Position(61.9, 0, 0), 0.3), "Drehung wird berücksichtigt");

        // Mittelpunkt genau im Kreiszentrum: keine Division durch 0.
        var center = new Position(0, 0, 0);
        Check(world.Resolve(center, 0.5) && Close(center.X, 1.5), "Sonderfall Mittelpunkt");

        // Ecke aus zwei Mauern: nach EINEM Aufruf frei von beiden (dafür die Durchgänge in Resolve).
        world.AddBox(80, 0, 1, 6);      // senkrecht, x = 79.5..80.5
        world.AddBox(82.5, -2.5, 6, 1); // waagrecht, z = -3..-2
        var corner = new Position(80.8, 0, -1.8);
        world.Resolve(corner, 0.5);
        Check(!world.Resolve(corner, 0.5), "in der Ecke frei von beiden");
        Console.WriteLine("ok");
    }
}

/*
 * Abstrakte Basisklasse, Unterklassen, Polymorphie (Formen)
 *
 * Wozu:      Eine abstrakte Klasse legt fest, was jede Form können muss (Fläche, Umfang), und enthält, was
 *            alle gemeinsam haben. Der Aufrufer arbeitet nur mit dem Basistyp.
 * Ablauf:    1. abstract class Shape mit gemeinsamen Eigenschaften und abstrakten Eigenschaften.
 *            2. Circle und Rectangle erben und füllen sie aus; Argumente prüft der Konstruktor.
 *            3. Square erbt von Rectangle und reicht nur die Seitenlänge doppelt durch.
 *            4. Der Aufrufer hält eine Liste von Shape und ruft dieselbe Eigenschaft auf jeder Form ab.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/Shapes/ (Java-Original, hier übertragen)
 * Braucht:   .NET 8 oder neuer (C# 12), nur Basisbibliothek
 * Starten:   dotnet new console -o formen && cp abstrakte-klasse-und-vererbung-formen.cs formen/Program.cs
 *            && dotnet run --project formen
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;

public static class Program
{
    public static void Main()
    {
        // Der Aufrufer kennt nur Shape. Welche Area läuft, entscheidet sich zur Laufzeit am Objekt.
        var shapes = new List<Shape>
        {
            new Circle("blue", true, 3),
            new Rectangle("yellow", true, 10, 5),
            new Square("purple", false, 10),
        };
        foreach (var s in shapes)
        {
            Console.WriteLine($"{s.GetType().Name,-9} Fläche {s.Area,7:F2}  Umfang {s.Perimeter,6:F2}");
        }

        // Im Java-Original waren Kreisfläche/-umfang vertauscht und der Rechteck-Umfang (w * l) * 2.
        Check(Close(shapes[0].Area, Math.PI * 9) && Close(shapes[0].Perimeter, 2 * Math.PI * 3), "Kreis");
        Check(Close(shapes[1].Area, 50) && Close(shapes[1].Perimeter, 30), "Rechteck");
        Check(Close(shapes[2].Area, 100) && Close(shapes[2].Perimeter, 40), "Quadrat");
        Check(shapes[2] is Rectangle, "Square ist ein Rectangle");

        var rejected = false;
        try
        {
            _ = new Square("red", false, 0);
        }
        catch (ArgumentOutOfRangeException)
        {
            rejected = true;
        }
        Check(rejected, "Seite 0 muss abgelehnt werden");
        Console.WriteLine("ok");
    }

    private static bool Close(double a, double b) => Math.Abs(a - b) < 1e-9;

    // Eigene Prüfung statt Debug.Assert: Debug.Assert ist im Release-Build entfernt.
    private static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException(what);
    }
}

public abstract class Shape
{
    protected Shape(string color, bool filled)
    {
        Color = color;
        Filled = filled;
    }

    public string Color { get; }
    public bool Filled { get; }

    // abstract: keine Implementierung hier, jede nicht abstrakte Unterklasse MUSS sie liefern.
    public abstract double Area { get; }
    public abstract double Perimeter { get; }
}

public class Circle : Shape
{
    // ": base(...)" entspricht super(...) in Java und läuft vor dem Rumpf.
    public Circle(string color, bool filled, double radius) : base(color, filled)
    {
        // !(x > 0) statt x <= 0: fängt auch NaN.
        if (!(radius > 0)) throw new ArgumentOutOfRangeException(nameof(radius), "Radius has to be > 0");
        Radius = radius;
    }

    public double Radius { get; }

    // Anders als in Java ist "override" Pflicht. Fehlt es, warnt der Compiler (CS0114) und die Methode
    // VERDECKT die der Basis nur: über eine Shape-Variable liefe dann weiter die Basisfassung.
    public override double Area => Math.PI * Radius * Radius;
    public override double Perimeter => 2 * Math.PI * Radius;
}

public class Rectangle : Shape
{
    public Rectangle(string color, bool filled, double width, double length) : base(color, filled)
    {
        if (!(width > 0)) throw new ArgumentOutOfRangeException(nameof(width), "Value has to be > 0");
        if (!(length > 0)) throw new ArgumentOutOfRangeException(nameof(length), "Value has to be > 0");
        Width = width;
        Length = length;
    }

    public double Width { get; }
    public double Length { get; }

    public override double Area => Width * Length;
    public override double Perimeter => 2 * (Width + Length);
}

// Standardbeispiel zum Ersetzbarkeitsprinzip: mit einem Setter für Width wäre Square kein vollwertiges
// Rectangle mehr. Hier unkritisch, weil die Eigenschaften nur einen Getter haben.
// sealed: von Square soll niemand weiter erben.
public sealed class Square : Rectangle
{
    public Square(string color, bool filled, double side) : base(color, filled, side, side)
    {
    }
}

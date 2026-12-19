/*
 * Eigene Ausnahmeklassen (C#-Gegenstück zu Javas geprüften und ungeprüften Ausnahmen)
 *
 * Wozu:      Eigene Ausnahmen geben einem Fehler einen Namen, den der Aufrufer gezielt fangen kann. C# kennt
 *            keine geprüften Ausnahmen: alle verhalten sich wie Javas RuntimeException. Für erwartbare Fälle,
 *            die der Aufrufer behandeln MUSS, nimmt man das Try-Muster (bool TryX(…, out ergebnis)).
 * Ablauf:    1. Von Exception ableiten, Name endet auf "Exception", die drei üblichen Konstruktoren anbieten.
 *            2. Beim Fangen: spezielle catch-Blöcke vor allgemeinen (falsche Reihenfolge ist ein Compilerfehler).
 *            3. Beim Umverpacken die Ursache als innerException mitgeben; beim Weiterwerfen "throw;".
 *            4. Erwartbare Fälle über TryX statt über Ausnahmen.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/InvalidPersonNameException.java;
 *            eigenes Projekt (privat): calc/calc/NegativeNumberError.java, Calculator.java, CalculatorApp.java
 *            (Java-Originale, hier übertragen)
 * Braucht:   .NET 8 oder neuer (C# 12), nur Basisbibliothek
 * Starten:   dotnet new console -o exc && cp eigene-exceptions-geprueft-und-ungeprueft.cs exc/Program.cs
 *            && dotnet run --project exc
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

public class InvalidNameException : Exception
{
    // Die drei üblichen Konstruktoren. Der dritte ist der wichtige: ohne ihn lässt sich keine Ursache anhängen.
    public InvalidNameException() { }
    public InvalidNameException(string message) : base(message) { }
    public InvalidNameException(string message, Exception innerException) : base(message, innerException) { }
}

public class NegativeNumberException : Exception
{
    public NegativeNumberException(double value)
        : base(string.Create(CultureInfo.InvariantCulture, $"Wurzel aus negativer Zahl nicht möglich: {value}"))
    {
        Value = value;
    }

    public double Value { get; } // Daten zum Fehler als Eigenschaft, nicht nur im Text
}

public static class Calculator
{
    // Dass die Methode wirft, steht nur in der Dokumentation (<exception>-Tag); der Compiler prüft nichts.
    public static double SquareRoot(double a)
    {
        if (a < 0) throw new NegativeNumberException(a);
        return Math.Sqrt(a);
    }

    // Try-Muster: Gegenstück zur geprüften Ausnahme. Der Aufrufer bekommt das Ergebnis nur zusammen mit dem
    // bool und entscheidet an Ort und Stelle. Für häufige Fehlfälle auch deutlich billiger als eine Ausnahme.
    public static bool TrySquareRoot(double a, out double result)
    {
        result = a < 0 ? double.NaN : Math.Sqrt(a);
        return a >= 0;
    }
}

public static class Program
{
    private static string RequireName(string name)
    {
        if (string.IsNullOrWhiteSpace(name)) throw new InvalidNameException("Name darf nicht leer sein");
        return name.Trim();
    }

    private static int ParseAge(string text)
    {
        try
        {
            return int.Parse(text, CultureInfo.InvariantCulture);
        }
        catch (FormatException e)
        {
            // Umverpacken mit Ursache. Zum bloßen Weiterwerfen "throw;" schreiben, nicht "throw e;":
            // "throw e;" setzt den Stacktrace auf diese Zeile zurück.
            throw new InvalidNameException($"Alter ist keine Zahl: {text}", e);
        }
    }

    private static List<string> RunCalculator(IEnumerable<string> inputs)
    {
        var log = new List<string>();
        foreach (var text in inputs)
        {
            try
            {
                // InvariantCulture: sonst erwartet Parse auf einem deutschen System "2,25" statt "2.25".
                var value = double.Parse(text, CultureInfo.InvariantCulture);
                log.Add(string.Create(CultureInfo.InvariantCulture, $"sqrt = {Calculator.SquareRoot(value)}"));
            }
            catch (NegativeNumberException e)
            {
                // Speziell VOR allgemein. Stünde "catch (Exception)" darüber, meldet der Compiler CS0160.
                log.Add($"Fehler: {e.Message}");
            }
            catch (FormatException)
            {
                log.Add("Fehler: ungültige Eingabe");
            }
            // Kein "catch (Exception)" als Auffangnetz: das versteckt Programmierfehler (NullReferenceException).
        }
        return log;
    }

    public static void Main()
    {
        var log = RunCalculator(new[] { "9", "abc", "-4", "2.25" });
        log.ForEach(Console.WriteLine);
        Check(log.SequenceEqual(new[]
        {
            "sqrt = 3",
            "Fehler: ungültige Eingabe",
            "Fehler: Wurzel aus negativer Zahl nicht möglich: -4",
            "sqrt = 1.5",
        }), "Ablauf der Eingabeschleife");

        Check(!Calculator.TrySquareRoot(-4, out _), "Try-Muster: negativ");
        Check(Calculator.TrySquareRoot(9, out var root) && root == 3, "Try-Muster: positiv");

        try
        {
            RequireName("   ");
            Check(false, "hätte werfen müssen");
        }
        catch (InvalidNameException e)
        {
            Check(e.Message.Contains("leer"), "Nachricht");
        }

        try
        {
            ParseAge("zwölf");
            Check(false, "hätte werfen müssen");
        }
        catch (InvalidNameException e) when (e.InnerException is FormatException)
        {
            // "when" filtert, ohne zu fangen: passt die Bedingung nicht, läuft die Ausnahme unberührt weiter.
            Console.WriteLine(e); // ToString() gibt Typ, Nachricht, Stacktrace und die innere Ausnahme aus
        }
        Console.WriteLine("ok");
    }

    // Eigene Prüfung statt Debug.Assert: Debug.Assert ist im Release-Build entfernt.
    private static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException(what);
    }
}

/*
 * Rechner in umgekehrter polnischer Notation (RPN)
 *
 * Wozu:      Ausdrücke wie "3 4 + 2 *" ohne Klammern und ohne Vorrangregeln auswerten. Das ist die
 *            einfachste Form eines Interpreters und zeigt, wie ein Stack als Zwischenspeicher dient.
 * Ablauf:    1. Eingabe an Leerzeichen in Token zerlegen.
 *            2. Token ist eine Zahl -> auf den Stack.
 *            3. Token ist ein Befehl -> prüfen, ob genug Werte auf dem Stack liegen (Stelligkeit).
 *            4. Operanden nur ANSEHEN, Ergebnis berechnen; bei einem Fehler bleibt der Stack unverändert.
 *            5. Erst bei Erfolg die Operanden entfernen und das Ergebnis ablegen.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/TaschenRechnerV42Adv.java (Beschreibung: RPNRechner/README.md), dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp rpn-rechner-mit-stack.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

/// <summary>Fachlicher Fehler (Division durch 0 usw.). Der Stack ist danach unverändert.</summary>
public sealed class RpnException : Exception
{
    public RpnException(string message) : base(message) { }
}

public sealed class RpnCalculator
{
    /// <summary>
    /// Ein Befehl: wie viele Werte er vom Stack braucht und was er dafür zurücklegt.
    /// Die Operanden kommen in Eingabereihenfolge an: a[0] wurde zuerst eingegeben, das letzte
    /// Element lag oben. "5 3 -" ruft also Apply([5, 3]) auf und ergibt 2. Genau hier passiert der
    /// klassische Fehler: wer zweimal Pop() aufruft, bekommt zuerst die 3 und rechnet leicht 3 - 5.
    /// </summary>
    private sealed record Command(int Arity, Func<double[], double[]> Apply);

    private static double Checked(bool ok, string message, double value) =>
        ok ? value : throw new RpnException(message);

    private static double Factorial(double x)
    {
        // Über 170! läuft double über (Infinity).
        if (x < 0 || x > 170 || x != Math.Floor(x))
            throw new RpnException("Fakultät braucht eine ganze Zahl von 0 bis 170");
        double result = 1;
        for (int i = 2; i <= x; i++) result *= i;
        return result;
    }

    private static readonly Dictionary<string, Command> Commands = new()
    {
        ["+"] = new(2, a => new[] { a[0] + a[1] }),
        ["-"] = new(2, a => new[] { a[0] - a[1] }),
        ["*"] = new(2, a => new[] { a[0] * a[1] }),
        // Ohne die Prüfung käme bei double keine DivideByZeroException, sondern Infinity oder NaN.
        ["/"] = new(2, a => new[] { Checked(a[1] != 0, "Division durch 0", a[0] / a[1]) }),
        ["yx"] = new(2, a => new[] { Math.Pow(a[0], a[1]) }),
        ["sqrt"] = new(1, a => new[] { Checked(a[0] >= 0, "Wurzel aus negativer Zahl", Math.Sqrt(a[0])) }),
        ["inv"] = new(1, a => new[] { Checked(a[0] != 0, "Kehrwert von 0", 1 / a[0]) }),
        ["ln"] = new(1, a => new[] { Checked(a[0] > 0, "ln braucht eine positive Zahl", Math.Log(a[0])) }),
        ["fact"] = new(1, a => new[] { Factorial(a[0]) }),
        // Stack-Befehle passen ins selbe Schema: sie legen nur andere Werte zurück.
        ["swap"] = new(2, a => new[] { a[1], a[0] }),
        ["dup"] = new(1, a => new[] { a[0], a[0] }),
        ["drop"] = new(1, _ => Array.Empty<double>()),
        ["pi"] = new(0, _ => new[] { Math.PI }),
    };

    // List statt Stack<double>: Stack<T> erlaubt keinen Zugriff per Index (Anzeige, Operanden ansehen).
    // Ende der Liste = oberstes Element.
    private readonly List<double> _stack = new();

    public IReadOnlyList<double> Stack => _stack;

    public void Enter(string token)
    {
        // InvariantCulture ist Pflicht: mit deutscher Systemsprache würde "2.5" sonst als 25 gelesen
        // (Punkt = Tausendertrenner). NumberStyles.Float erlaubt Vorzeichen, Dezimalpunkt, Exponent;
        // "-3" ist eine Zahl, ein einzelnes "-" nicht. IsFinite schließt "NaN" und "Infinity" aus.
        if (double.TryParse(token, NumberStyles.Float, CultureInfo.InvariantCulture, out double number)
            && double.IsFinite(number))
        {
            _stack.Add(number);
            return;
        }
        if (token == "clear")
        {
            _stack.Clear();
            return;
        }
        if (!Commands.TryGetValue(token, out Command? command))
            throw new RpnException($"Unbekannter Befehl: {token}");
        // Stelligkeit VOR der Ausführung prüfen, sonst scheitert der Zugriff mittendrin.
        if (_stack.Count < command.Arity)
            throw new RpnException($"{token} braucht {command.Arity} Wert(e) auf dem Stack");
        int start = _stack.Count - command.Arity;
        double[] results = command.Apply(_stack.GetRange(start, command.Arity).ToArray()); // wirft bei Fehler; Stack unberührt
        _stack.RemoveRange(start, command.Arity);
        _stack.AddRange(results);
    }

    public void EnterLine(string line)
    {
        // Split ohne Trennzeichen teilt an jedem Leerraum; RemoveEmptyEntries schluckt doppelte Leerzeichen.
        foreach (string token in line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)) Enter(token);
    }

    /// <summary>Die obersten vier Ebenen; Ebene 1 (oben auf dem Stack) steht unten wie beim Taschenrechner.</summary>
    public string Display()
    {
        var output = new StringBuilder();
        for (int level = 4; level >= 1; level--)
        {
            string value = level <= _stack.Count
                ? _stack[^level].ToString("F6", CultureInfo.InvariantCulture).PadLeft(22)
                : "";
            output.Append(level).Append(':').Append(value).Append('\n');
        }
        return output.ToString();
    }
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    private static bool Fails(RpnCalculator calculator, string token)
    {
        try
        {
            calculator.Enter(token);
            return false;
        }
        catch (RpnException)
        {
            return true;
        }
    }

    public static void Main()
    {
        var c = new RpnCalculator();
        bool StackIs(params double[] expected) => c.Stack.SequenceEqual(expected);

        c.EnterLine("3 4 + 2 *");                 // (3 + 4) * 2
        Check(StackIs(14), "(3+4)*2 = 14");
        c.EnterLine("clear 5 3 -");               // Reihenfolge: 5 - 3, nicht 3 - 5
        Check(StackIs(2), "5 3 - = 2");
        c.EnterLine("clear 2 10 yx");
        Check(StackIs(1024), "2 hoch 10");
        c.EnterLine("clear 8 -2 /");              // "-2" ist eine Zahl, kein Minus
        Check(StackIs(-4), "negative Zahl");
        c.EnterLine("clear 1 2 swap dup");
        Check(StackIs(2, 1, 1), "swap und dup");
        c.EnterLine("clear 5 fact 16 sqrt");
        Check(StackIs(120, 4), "fact und sqrt");
        c.EnterLine("clear 9 pi drop");
        Check(StackIs(9), "pi und drop");

        // Fehler lassen den Stack unverändert.
        c.EnterLine("clear 7 0");
        Check(Fails(c, "/") && StackIs(7, 0), "Division durch 0");
        c.EnterLine("clear -4");
        Check(Fails(c, "sqrt") && Fails(c, "ln") && Fails(c, "fact"), "ungültige Operanden");
        Check(Fails(c, "+") && StackIs(-4), "zu wenige Werte");
        Check(Fails(c, "foo") && Fails(c, "NaN"), "unbekannte Token");

        c.EnterLine("clear 1 2 3 4 5");
        Console.Write(c.Display());               // zeigt 2 bis 5, die 1 liegt tiefer
        Check(c.Display().StartsWith("4:", StringComparison.Ordinal), "vier Ebenen");
        Console.WriteLine("ok");
    }
}

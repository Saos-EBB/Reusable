/*
 * MasterMind: schwarze und weiße Stifte korrekt zählen
 *
 * Wozu:      Einen Tipp gegen den Geheimcode bewerten: schwarz = richtige Zahl an richtiger Stelle,
 *            weiß = richtige Zahl an falscher Stelle. Knifflig sind doppelte Zahlen: jede Stelle
 *            des Codes darf nur einen Stift auslösen. Naives Zählen ("kommt die Zahl irgendwo im
 *            Code vor?") vergibt zu viele weiße Stifte.
 * Ablauf:    1. Auf Kopien von Tipp und Code arbeiten.
 *            2. Durchgang 1: alle exakten Treffer zählen und in beiden Kopien als verbraucht markieren.
 *            3. Durchgang 2: für jede übrige Tipp-Stelle die erste noch freie Code-Stelle mit
 *               derselben Zahl suchen, weiß zählen, Code-Stelle markieren, Suche abbrechen.
 * Herkunft:  eigenes Projekt (privat): MasterMind/MasterMind.java (evaluate), Beschreibung MasterMind/README_MasterMind.md, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp mastermind-bewertung.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Linq;
using System.Text.RegularExpressions;

public readonly record struct Pins(int Black, int White);

public static class Mastermind
{
    // Markierungen für "verbraucht". Beide liegen außerhalb des Wertebereichs 1-6 und sind
    // VERSCHIEDEN: wären sie gleich, würde in Durchgang 2 eine markierte Tipp-Stelle auf eine
    // markierte Code-Stelle passen und einen weißen Stift zu viel ergeben.
    private const int UsedInGuess = 0;
    private const int UsedInSecret = 7;

    public static Pins Evaluate(int[] guess, int[] secret)
    {
        if (guess.Length != secret.Length) throw new ArgumentException("Tipp und Code müssen gleich lang sein");
        // Kopien, weil unten markiert wird. Arrays sind Referenztypen; ohne Kopie wäre nach dem
        // ersten Aufruf der Geheimcode des Aufrufers zerstört.
        int[] g = (int[])guess.Clone();
        int[] s = (int[])secret.Clone();
        int black = 0, white = 0;

        // Durchgang 1 muss vollständig durchlaufen, bevor weiß gezählt wird. Sonst könnte eine
        // Tipp-Stelle eine Code-Stelle als "weiß" verbrauchen, die weiter hinten ein exakter
        // Treffer gewesen wäre.
        for (int i = 0; i < g.Length; i++)
        {
            if (g[i] == s[i])
            {
                black++;
                g[i] = UsedInGuess;
                s[i] = UsedInSecret;
            }
        }

        foreach (int value in g)
        {
            if (value == UsedInGuess) continue;
            int j = Array.IndexOf(s, value); // erste noch freie Code-Stelle mit dieser Zahl
            if (j >= 0)
            {
                white++;
                s[j] = UsedInSecret; // eine Code-Stelle löst höchstens einen Stift aus
            }
        }
        return new Pins(black, white);
    }

    /// <summary>Eingabe wie "1234" prüfen und in Zahlen umwandeln; null bei ungültiger Eingabe.</summary>
    public static int[]? ParseCode(string input)
    {
        // \z statt $: "$" passt in .NET auch vor einem abschließenden Zeilenumbruch.
        if (!Regex.IsMatch(input, @"^[1-6]{4}\z")) return null;
        return input.Select(c => c - '0').ToArray(); // Zeichencode minus '0' ergibt den Ziffernwert
    }
}

public static class Program
{
    private static void Check(string guess, string secret, int black, int white)
    {
        Pins pins = Mastermind.Evaluate(Mastermind.ParseCode(guess)!, Mastermind.ParseCode(secret)!);
        if (pins != new Pins(black, white))
            throw new InvalidOperationException($"{guess} gegen {secret}: {pins}");
    }

    public static void Main()
    {
        Check("1234", "1234", 4, 0);
        Check("4321", "1234", 0, 4);
        Check("5555", "1234", 0, 0);
        // Die Doppel-Falle: der Code enthält nur EINE 1, also nur ein Stift (der schwarze).
        Check("1111", "1234", 1, 0);
        // Tipp 1 2 1 1 gegen 1 1 2 2: Stelle 1 schwarz; die 2 und eine der übrigen Einsen weiß.
        Check("1211", "1122", 1, 2);
        Check("1166", "6611", 0, 4);
        // Die erste 2 darf die 2 im Code nicht als weiß verbrauchen: sie gehört dem exakten Treffer dahinter.
        Check("2255", "1234", 1, 0);

        int[] secret = { 1, 1, 2, 2 };
        Mastermind.Evaluate(new[] { 1, 2, 1, 1 }, secret);
        if (!secret.SequenceEqual(new[] { 1, 1, 2, 2 })) throw new InvalidOperationException("Code wurde verändert");
        if (Mastermind.ParseCode("1237") is not null || Mastermind.ParseCode("123") is not null)
            throw new InvalidOperationException("Eingabeprüfung");
        Console.WriteLine("ok");
    }
}

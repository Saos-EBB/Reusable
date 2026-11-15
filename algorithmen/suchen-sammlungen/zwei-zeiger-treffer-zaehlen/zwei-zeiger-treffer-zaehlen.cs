/*
 * Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern (C#-Fassung)
 *
 * Wozu:      Zählen, wie viele Werte in zwei Feldern übereinstimmen (z. B. Tipp gegen Ziehung),
 *            in O(n+m) statt O(n·m).
 * Ablauf:    1. Beide Felder müssen aufsteigend sortiert sein.
 *            2. Zwei Indizes am Anfang; bei Gleichheit zählen und beide weiter.
 *            3. Sonst nur den Index mit dem kleineren Wert weiter.
 *            4. Ende, sobald ein Feld durchlaufen ist.
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (Java-Original)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Linq;

public static class MatchCount
{
    // Vorher: jedes mit jedem.
    public static int CountNaive(int[] a, int[] b)
    {
        var count = 0;
        foreach (var x in a)
            foreach (var y in b)
                if (x == y) count++;
        return count;
    }

    // Nachher: ein Durchlauf. Unsortierte Eingabe liefert still eine zu kleine Zahl, keinen Fehler.
    // ReadOnlySpan nimmt Arrays, Teilbereiche und stackalloc-Puffer ohne Kopie an.
    public static int CountSorted(ReadOnlySpan<int> a, ReadOnlySpan<int> b)
    {
        int count = 0, i = 0, j = 0;
        while (i < a.Length && j < b.Length)
        {
            if (a[i] == b[j]) { count++; i++; j++; }
            else if (a[i] < b[j]) i++;
            else j++;
        }
        return count;
    }

    // Der LINQ-Weg ohne Sortierung: Intersect baut intern ein HashSet (O(n+m), aber Zusatzspeicher,
    // und Duplikate zählen nur einmal).
    public static int CountWithLinq(int[] a, int[] b) => a.Intersect(b).Count();
}

public static class Program
{
    public static void Main()
    {
        int[] tip = { 3, 11, 17, 24, 38, 45 };
        int[] draw = { 5, 11, 24, 30, 38, 41 };
        Check(MatchCount.CountNaive(tip, draw) == 3);
        Check(MatchCount.CountSorted(tip, draw) == 3);
        Check(MatchCount.CountWithLinq(tip, draw) == 3);
        Check(MatchCount.CountSorted(Array.Empty<int>(), draw) == 0);

        int[] unsorted = { 45, 38, 24, 17, 11, 3 };
        Check(MatchCount.CountSorted(unsorted, draw) < 3); // der Fallstrick
        Array.Sort(unsorted);                               // sortiert an Ort und Stelle
        Check(MatchCount.CountSorted(unsorted, draw) == 3);
        Console.WriteLine("ok");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

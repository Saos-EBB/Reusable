/*
 * Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde
 *
 * Wozu:      Das einfachste Sortierverfahren, zum Verstehen und für sehr kleine oder fast sortierte
 *            Listen. In echten Programmen nimmt man die Sortierfunktion der Sprache; Bubblesort
 *            braucht im schlechtesten Fall n²/2 Vergleiche.
 * Ablauf:    1. Von vorn nach hinten je zwei Nachbarn vergleichen; stehen sie falsch herum, tauschen.
 *            2. Nach jedem Durchlauf steht das größte übrige Element am Ende; der nächste Durchlauf
 *               kann eine Stelle früher aufhören.
 *            3. Kam in einem Durchlauf kein Tausch vor, ist alles sortiert: sofort aufhören.
 * Herkunft:  java-learning: first-steps-in-java/src/ListeSortieren.java, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp bubble-sort-fruehabbruch.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

public static class Sorting
{
    /// <summary>
    /// Sortiert die Liste an Ort und Stelle und liefert die Zahl der Durchläufe.
    /// Der Typparameter T mit "where T : IComparable&lt;T&gt;" lässt dieselbe Methode Zahlen, Strings
    /// und eigene Typen sortieren; ohne Generics (ArrayList) wäre jeder Zugriff ein Cast.
    /// Im Alltag: list.Sort() oder OrderBy.
    /// </summary>
    public static int BubbleSort<T>(IList<T> items) where T : IComparable<T>
    {
        int passes = 0;
        // Das Flag heißt so, wie es gemeint ist: true = in diesem Durchlauf wurde getauscht.
        // (Im Original hieß es "swapped", bedeutete aber "nichts getauscht".)
        bool swapped = true;
        for (int end = items.Count - 1; end > 0 && swapped; end--)
        {
            swapped = false;
            passes++;
            // Nur bis "end": dahinter stehen die schon fertigen größten Elemente. Wer immer bis
            // zum Listenende läuft, sortiert auch richtig, vergleicht aber doppelt so oft.
            for (int j = 0; j < end; j++)
            {
                // Nur bei echtem "größer" tauschen. Mit ">= 0" würden gleiche Elemente die Plätze
                // wechseln (nicht mehr stabil) und der Frühabbruch griffe nie, sobald Doppelte vorkommen.
                if (items[j].CompareTo(items[j + 1]) > 0)
                {
                    (items[j], items[j + 1]) = (items[j + 1], items[j]); // Tausch über ein Tupel
                    swapped = true;
                }
            }
        }
        return passes;
    }
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        var random = new Random(42); // fester Startwert: die Demo läuft jedes Mal gleich
        List<int> numbers = Enumerable.Range(0, 100).Select(_ => random.Next(1000)).ToList();
        List<int> expected = numbers.Order().ToList();

        Sorting.BubbleSort(numbers);
        Check(numbers.SequenceEqual(expected), "gleich wie die Bibliothekssortierung");

        // Frühabbruch: eine sortierte Liste braucht genau einen Durchlauf, keine 99.
        Check(Sorting.BubbleSort(numbers) == 1, "sortierte Liste: ein Durchlauf");
        // Schlechtester Fall: absteigend sortiert, jeder Durchlauf tauscht.
        var descending = new List<int> { 5, 4, 3, 2, 1 };
        Check(Sorting.BubbleSort(descending) == 4 && descending.SequenceEqual(new[] { 1, 2, 3, 4, 5 }), "absteigend");

        // string.CompareTo vergleicht nach der Systemsprache; für feste Reihenfolge string.CompareOrdinal nehmen.
        var words = new List<string> { "Birne", "Apfel", "Zitrone", "Apfel" };
        Sorting.BubbleSort(words);
        Check(words.SequenceEqual(new[] { "Apfel", "Apfel", "Birne", "Zitrone" }), "auch Strings, auch Doppelte");

        Check(Sorting.BubbleSort(new List<int>()) == 0 && Sorting.BubbleSort(new List<int> { 7 }) == 0, "leer und einelementig");
        Console.WriteLine("ok");
    }
}

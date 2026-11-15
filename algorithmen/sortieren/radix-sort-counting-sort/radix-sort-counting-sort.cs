/*
 * Radixsort über Countingsort je Dezimalstelle
 *
 * Wozu:      Ganze Zahlen ohne einen einzigen Vergleich sortieren. Der Aufwand wächst mit
 *            Anzahl × Stellenzahl statt mit n·log n; das lohnt sich bei vielen Zahlen mit wenigen
 *            Stellen (Postleitzahlen, IDs, Zeitstempel).
 * Ablauf:    1. Größten Wert suchen: er bestimmt, wie viele Stellen es gibt.
 *            2. Für jede Stelle von rechts nach links (Einer, Zehner, Hunderter ...):
 *               a. zählen, wie oft jede Ziffer 0-9 an dieser Stelle vorkommt,
 *               b. die Zähler aufsummieren: Fach d enthält danach die Endposition der Ziffer d,
 *               c. die Zahlen von HINTEN nach vorn in ein Ausgabefeld an ihre Position schreiben.
 *            3. Nach der höchsten Stelle ist das Feld sortiert.
 * Herkunft:  java-learning: first-steps-in-java/src/SortRadix.java (Lehrbuchfassung), dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp radix-sort-counting-sort.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Linq;

public static class Sorting
{
    /// <summary>Sortiert nicht-negative Zahlen an Ort und Stelle.</summary>
    public static void RadixSort(int[] array)
    {
        if (array.Length <= 1) return; // auch: Max() eines leeren Felds wirft eine Ausnahme
        // Die Zifferformel (x / exp) % 10 liefert für negative Zahlen negative Ziffern und damit
        // einen Index außerhalb der zehn Fächer. Wer negative Zahlen braucht: vorher den
        // kleinsten Wert abziehen und nachher wieder addieren.
        if (array.Min() < 0) throw new ArgumentException("nur nicht-negative Zahlen", nameof(array));
        int max = array.Max();
        // exp als long: als int würde "exp *= 10" bei Werten nahe int.MaxValue überlaufen. C#
        // meldet das ohne "checked" nicht, die Schleife liefe mit unsinnigen Ziffern weiter.
        for (long exp = 1; max / exp > 0; exp *= 10)
        {
            CountingSortByDigit(array, exp);
        }
    }

    /// <summary>exp = 1: Einer, 10: Zehner, 100: Hunderter.</summary>
    private static int Digit(int value, long exp) => (int)(value / exp % 10);

    private static void CountingSortByDigit(int[] array, long exp)
    {
        var count = new int[10]; // in C# mit 0 vorbelegt
        foreach (int value in array) count[Digit(value, exp)]++;

        // Aus Häufigkeiten werden Endpositionen: count[d] = Anzahl der Zahlen mit Ziffer <= d,
        // also der Index HINTER dem letzten Platz für Ziffer d.
        for (int d = 1; d < 10; d++) count[d] += count[d - 1];

        // Von hinten nach vorn! Die Positionen werden absteigend vergeben (--count). Läuft man
        // dabei auch rückwärts durch die Eingabe, bleiben Zahlen mit gleicher Ziffer in ihrer
        // bisherigen Reihenfolge (stabil). Vorwärts würde sie umgedreht, und die Ordnung der
        // bereits sortierten niedrigeren Stellen wäre zerstört: das ganze Verfahren ginge kaputt.
        var output = new int[array.Length];
        for (int i = array.Length - 1; i >= 0; i--)
        {
            output[--count[Digit(array[i], exp)]] = array[i];
        }
        output.CopyTo(array, 0);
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
        int[] data = { 170, 45, 75, 90, 802, 24, 2, 66 };
        Sorting.RadixSort(data);
        Check(data.SequenceEqual(new[] { 2, 24, 45, 66, 75, 90, 170, 802 }), "kleines Beispiel");

        var random = new Random(42);
        int[] numbers = Enumerable.Range(0, 1000).Select(_ => random.Next(100_000)).ToArray();
        int[] expected = numbers.Order().ToArray();
        Sorting.RadixSort(numbers);
        Check(numbers.SequenceEqual(expected), "gleich wie die Bibliothekssortierung");

        int[] large = { int.MaxValue, 0, 1_999_999_999, 7 };
        Sorting.RadixSort(large);
        Check(large.SequenceEqual(new[] { 0, 7, 1_999_999_999, int.MaxValue }), "größte int-Werte ohne Überlauf");

        Sorting.RadixSort(Array.Empty<int>());
        bool rejected = false;
        try
        {
            Sorting.RadixSort(new[] { 3, -1 });
        }
        catch (ArgumentException)
        {
            rejected = true;
        }
        Check(rejected, "negative Zahlen werden abgelehnt");
        Console.WriteLine("ok");
    }
}

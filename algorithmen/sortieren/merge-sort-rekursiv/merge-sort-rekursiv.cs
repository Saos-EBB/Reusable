/*
 * Mergesort (rekursiv, Teile-und-herrsche)
 *
 * Wozu:      Sortieren mit garantiert n·log n Vergleichen, auch im schlechtesten Fall, und stabil:
 *            Elemente mit gleichem Schlüssel behalten ihre Reihenfolge. Das braucht man, wenn
 *            nacheinander nach mehreren Spalten sortiert wird. Zugleich das Standardbeispiel für
 *            Rekursion nach dem Muster "teilen, Teile lösen, zusammenführen".
 * Ablauf:    1. Abbruch: ein Bereich mit höchstens einem Element ist sortiert.
 *            2. Bereich in der Mitte teilen, beide Hälften rekursiv sortieren.
 *            3. Zusammenführen: beide Hälften kopieren; zwei Lesezeiger wandern durch die Kopien, das
 *               jeweils kleinere Element wird zurückgeschrieben. Bei Gleichstand zuerst das linke.
 *            4. Den Rest der Hälfte anhängen, die noch nicht leer ist.
 * Herkunft:  java-learning: first-steps-in-java/src/SortMerge.java, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp merge-sort-rekursiv.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

public static class Sorting
{
    /// <summary>
    /// Öffentliche Hülle: fängt die Sonderfälle ab und versteckt die Indizes der Rekursion.
    /// Im Alltag: OrderBy (stabil). Achtung: Array.Sort und List.Sort sind NICHT stabil.
    /// </summary>
    public static void MergeSort<T>(T[]? array, Comparison<T> compare)
    {
        if (array is null || array.Length <= 1) return;
        MergeSort(array, 0, array.Length - 1, compare);
    }

    /// <summary>Sortiert array[left..right], beide Grenzen eingeschlossen.</summary>
    private static void MergeSort<T>(T[] array, int left, int right, Comparison<T> compare)
    {
        if (left >= right) return; // Abbruchbedingung: ohne sie endet die Rekursion nie (StackOverflowException)
        // Nicht (left + right) / 2: bei sehr großen Arrays läuft die Summe über den int-Bereich.
        int mid = left + (right - left) / 2;
        MergeSort(array, left, mid, compare);
        MergeSort(array, mid + 1, right, compare);
        Merge(array, left, mid, right, compare);
    }

    private static void Merge<T>(T[] array, int left, int mid, int right, Comparison<T> compare)
    {
        // Bereiche mit ".." nehmen die Obergrenze AUSSCHLIESSEND, die Indizes hier sind
        // einschließend: daher mid + 1 und right + 1. Ein Fehler um eins verliert still ein Element.
        T[] leftPart = array[left..(mid + 1)];
        T[] rightPart = array[(mid + 1)..(right + 1)];

        int i = 0, j = 0, k = left;
        while (i < leftPart.Length && j < rightPart.Length)
        {
            // "<= 0", nicht "< 0": bei Gleichstand gewinnt das linke Element. Nur so bleiben
            // gleiche Elemente in ihrer ursprünglichen Reihenfolge (stabile Sortierung).
            if (compare(leftPart[i], rightPart[j]) <= 0) array[k++] = leftPart[i++];
            else array[k++] = rightPart[j++];
        }
        // Eine der Hälften ist leer, die andere hat noch (bereits sortierte) Elemente übrig.
        while (i < leftPart.Length) array[k++] = leftPart[i++];
        while (j < rightPart.Length) array[k++] = rightPart[j++];
    }
}

public sealed record Person(string Name, int Age);

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        int[] data = { 38, 27, 43, 10, 3, 9, 82, 10 };
        Sorting.MergeSort(data, (a, b) => a.CompareTo(b));
        Check(data.SequenceEqual(new[] { 3, 9, 10, 10, 27, 38, 43, 82 }), "kleines Beispiel");

        var random = new Random(42);
        int[] numbers = Enumerable.Range(0, 1000).Select(_ => random.Next(500)).ToArray();
        int[] expected = numbers.Order().ToArray();
        // a.CompareTo(b) statt a - b: die Differenz kann bei großen Werten überlaufen.
        Sorting.MergeSort(numbers, (a, b) => a.CompareTo(b));
        Check(numbers.SequenceEqual(expected), "gleich wie die Bibliothekssortierung");

        // Stabilität: nach Alter sortiert bleiben Gleichaltrige in der Eingabereihenfolge.
        Person[] people = { new("Dora", 30), new("Anton", 25), new("Cäsar", 30), new("Berta", 25) };
        Sorting.MergeSort(people, (a, b) => a.Age.CompareTo(b.Age));
        Check(people.Select(p => p.Name).SequenceEqual(new[] { "Anton", "Berta", "Dora", "Cäsar" }), "stabil");

        Sorting.MergeSort<int>(null, (a, b) => a.CompareTo(b));
        Sorting.MergeSort(Array.Empty<int>(), (a, b) => a.CompareTo(b));
        int[] single = { 7 };
        Sorting.MergeSort(single, (a, b) => a.CompareTo(b));
        Check(single[0] == 7, "Sonderfälle");
        Console.WriteLine("ok");
    }
}

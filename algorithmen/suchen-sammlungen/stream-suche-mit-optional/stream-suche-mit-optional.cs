/*
 * Suche per Stream: filter, findFirst, orElseThrow (C#-Fassung mit LINQ)
 *
 * Wozu:      Ein Element in einer Liste nach einem Textfeld suchen und sauber scheitern, wenn es
 *            keins gibt: der Aufrufer bekommt das Objekt oder eine sprechende Ausnahme, nie null.
 * Ablauf:    1. Suchbegriff prüfen (null abweisen) und einmal normalisieren (Trim).
 *            2. FirstOrDefault(Prädikat): hört beim ersten Treffer auf (wie filter + findFirst).
 *            3. null ("nichts gefunden") mit ?? throw in eine Ausnahme übersetzen (wie orElseThrow).
 *            4. Gegenstück zum Löschen: List.RemoveAll liefert die Anzahl der entfernten Elemente.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Management/PM.java (Java-Original)
 * Braucht:   .NET 6 oder neuer (record, Nullable-Kontext).
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;

public record Person(string FirstName, string LastName, int Age);

public class ItemNotFoundException : Exception
{
    public ItemNotFoundException(string message) : base(message) { }
}

public static class PersonSearch
{
    public static Person FindByLastName(IEnumerable<Person> persons, string lastName)
    {
        // Vor der Abfrage prüfen, sonst scheitert erst der Lambda-Ausdruck mitten in der Auswertung.
        ArgumentNullException.ThrowIfNull(lastName);
        var wanted = lastName.Trim();

        // First(...) würde bei "nichts gefunden" eine InvalidOperationException ohne Aussage werfen.
        // FirstOrDefault + ?? throw gibt die eigene, sprechende Ausnahme. Der throw-Ausdruck wird nur
        // ausgewertet, wenn links null steht (entspricht dem Lieferanten bei orElseThrow).
        // OrdinalIgnoreCase: Vergleich ohne Kultur-Überraschungen (türkisches i).
        return persons.FirstOrDefault(p => string.Equals(p.LastName, wanted, StringComparison.OrdinalIgnoreCase))
            ?? throw new ItemNotFoundException($"Person mit Nachnamen '{wanted}' nicht gefunden.");
    }

    public static List<string> FirstAdultLastNames(IEnumerable<Person> persons, int limit) =>
        persons.Where(p => p.Age >= 18)
               .Select(p => p.LastName)
               .OrderBy(name => name, StringComparer.Ordinal)
               .Take(limit)
               .ToList(); // erst hier läuft die Kette wirklich (LINQ ist faul wie ein Java-Stream)

    public static int RemoveByLastName(List<Person> persons, string lastName)
    {
        var wanted = lastName.Trim();
        return persons.RemoveAll(p => string.Equals(p.LastName, wanted, StringComparison.OrdinalIgnoreCase));
    }
}

public static class Program
{
    public static void Main()
    {
        var persons = new List<Person>
        {
            new("Ada", "Lovelace", 36),
            new("Alan", "Turing", 41),
            new("Tim", "Turing", 12),
            new("Grace", "Hopper", 85),
        };

        Check(PersonSearch.FindByLastName(persons, "  tURING ").FirstName == "Alan");

        var thrown = false;
        try { PersonSearch.FindByLastName(persons, "Nobody"); }
        catch (ItemNotFoundException e) { thrown = true; Console.WriteLine("erwartet: " + e.Message); }
        Check(thrown);

        Check(PersonSearch.FirstAdultLastNames(persons, 2).SequenceEqual(new[] { "Hopper", "Lovelace" }));
        Check(PersonSearch.RemoveByLastName(persons, "hopper") == 1);
        Check(PersonSearch.RemoveByLastName(persons, "hopper") == 0);
        Console.WriteLine("ok");
    }

    // Debug.Assert verschwindet im Release-Build, deshalb eine eigene Prüfung.
    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

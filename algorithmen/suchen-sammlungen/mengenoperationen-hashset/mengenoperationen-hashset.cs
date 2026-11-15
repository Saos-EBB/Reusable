/*
 * Vereinigung, Schnitt und Differenz mit HashSet
 *
 * Wozu:      Fragen wie "wer steht in beiden Listen?", "wer fehlt in der zweiten?" oder "alle aus
 *            beiden, ohne Doppelte" sind Mengenoperationen. Mit einem HashSet kostet jede davon
 *            nur einen Durchlauf statt zweier verschachtelter Schleifen.
 * Ablauf:    1. Vereinigung A ∪ B: alles aus A und alles aus B; Doppelte fallen von selbst weg.
 *            2. Schnitt A ∩ B: nur was in beiden vorkommt.
 *            3. Differenz A \ B: A ohne alles, was auch in B steht. Nicht symmetrisch: A \ B ≠ B \ A.
 *            Jede Funktion liefert eine NEUE Menge und lässt ihre Eingaben unverändert; nur so
 *            lassen sich die Aufrufe verschachteln, z. B. A ∪ (B ∪ C).
 * Herkunft:  java-learning: first-steps-in-java/src/Mengenlehre.java, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp mengenoperationen-hashset.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

public static class SetOperations
{
    // UnionWith, IntersectWith und ExceptWith VERÄNDERN das HashSet, auf dem sie aufgerufen
    // werden. Deshalb immer zuerst kopieren: new HashSet<T>(a). Ohne die Kopie wäre nach
    // Union(a, b) die Menge a des Aufrufers still um die Elemente von b gewachsen.
    //
    // Die Parameter sind IReadOnlySet: damit sagt die Signatur, dass nichts verändert wird.

    public static HashSet<T> Union<T>(IReadOnlySet<T> a, IReadOnlySet<T> b)
    {
        var result = new HashSet<T>(a);
        result.UnionWith(b); // Doppelte werden vom Set selbst verworfen
        return result;
    }

    public static HashSet<T> Intersection<T>(IReadOnlySet<T> a, IReadOnlySet<T> b)
    {
        var result = new HashSet<T>(a);
        result.IntersectWith(b); // behält nur, was auch in b ist
        return result;
    }

    public static HashSet<T> Difference<T>(IReadOnlySet<T> a, IReadOnlySet<T> b)
    {
        var result = new HashSet<T>(a);
        result.ExceptWith(b); // entfernt alles, was in b ist
        return result;
    }

    // Alternative ohne eigene Funktionen: LINQ a.Union(b), a.Intersect(b), a.Except(b). Die
    // liefern träge Folgen (IEnumerable), keine Mengen; mit .ToHashSet() wird wieder eine daraus.
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        HashSet<int> a = new() { 1, 3, 5 }, b = new() { 3, 5, 7 }, c = new() { 5, 7, 9 };

        // SetEquals vergleicht den Inhalt. "==" und Equals prüfen bei HashSet nur, ob es dasselbe Objekt ist.
        Check(SetOperations.Union(a, b).SetEquals(new[] { 1, 3, 5, 7 }), "A ∪ B");
        Check(SetOperations.Intersection(a, b).SetEquals(new[] { 3, 5 }), "A ∩ B");
        Check(SetOperations.Difference(a, b).SetEquals(new[] { 1 }), "A \\ B");
        Check(SetOperations.Difference(b, a).SetEquals(new[] { 7 }), "B \\ A ist etwas anderes als A \\ B");

        // Verschachtelt, weil jede Funktion eine neue Menge zurückgibt.
        Check(SetOperations.Union(a, SetOperations.Union(b, c)).SetEquals(new[] { 1, 3, 5, 7, 9 }), "A ∪ (B ∪ C)");
        Check(SetOperations.Intersection(a, SetOperations.Intersection(b, c)).SetEquals(new[] { 5 }), "A ∩ B ∩ C");
        // Symmetrische Differenz (in genau einer der beiden Mengen) aus den Bausteinen:
        Check(SetOperations.Difference(SetOperations.Union(a, b), SetOperations.Intersection(a, b)).SetEquals(new[] { 1, 7 }), "(A ∪ B) \\ (A ∩ B)");

        Check(SetOperations.Intersection(a, new HashSet<int>()).Count == 0, "leere Menge");
        Check(a.SetEquals(new[] { 1, 3, 5 }) && b.SetEquals(new[] { 3, 5, 7 }), "Eingaben unverändert");
        Check(a.Union(b).ToHashSet().SetEquals(new[] { 1, 3, 5, 7 }), "LINQ-Fassung");

        // Ein HashSet garantiert keine Reihenfolge. Für die Ausgabe sortieren.
        Console.WriteLine("A ∪ B ∪ C = " + string.Join(", ", SetOperations.Union(a, SetOperations.Union(b, c)).Order()));
        Console.WriteLine("ok");
    }
}

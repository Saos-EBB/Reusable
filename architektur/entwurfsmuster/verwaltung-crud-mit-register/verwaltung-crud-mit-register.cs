/*
 * Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen
 * Wozu:      Grundgerüst für "mehrere benannte Sammlungen von Dingen" (Standorte mit Personen,
 *            Projekte mit Aufgaben): oben ein Register nach Namen, darunter je eine Liste mit
 *            Anlegen, Suchen und Löschen. Die Bedienschicht (Konsole, HTTP) liegt darüber und
 *            enthält keine Regeln.
 * Ablauf:    1. Registry hält Roster-Objekte in einem Dictionary nach Name; Add() legt nur an,
 *               wenn der Name frei ist, und meldet das als bool.
 *            2. Roster hält seine Personenliste privat; Create() mit optionalem Parameter.
 *            3. Suche liefert Person? (null = nicht gefunden), Löschen liefert, ob etwas entfernt wurde.
 *            4. Nach außen geht die Liste nur als schreibgeschützte Sicht.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/PM.java, PM_Appl.java;
 *            Bedienschicht: java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp verwaltung-crud-mit-register.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

var registry = new Registry();
Check(registry.Add("Wien"), "neuer Name");
Check(!registry.Add("  wien "), "gleicher Name (andere Schreibweise) wird abgelehnt");
Check(!registry.Add("  "), "leerer Name");
Check(registry.Get("Graz") is null, "unbekannt");

var vienna = registry.Get("WIEN") ?? throw new InvalidOperationException("Wien fehlt");
vienna.Create("Ada", "Lovelace");
vienna.Create(" Alan ", "Turing", "Linz");
vienna.Create("Emil", "Lindner", city: "Wien");

Check(vienna.FindByLastName("turing")?.FirstName == "Alan", "Suche ohne Groß/Klein");
Check(vienna.FindByLastName("Hopper") is null, "nicht gefunden ist kein Fehler");
Check(vienna.Persons is not List<Person>, "die interne Liste selbst geht nicht hinaus");

Check(!vienna.Remove("Li"), "Teilwort löscht nichts");
Check(vienna.Remove("Lovelace") && !vienna.Remove("Lovelace"), "Rückgabewert sagt, ob gelöscht wurde");
Check(vienna.Persons.Count == 2, "zwei übrig");
// So sähe die Bedienschicht aus: sie übersetzt nur Rückgabewerte in Meldungen.
Console.WriteLine(vienna.Remove("Hopper") ? "Gelöscht." : "Nicht im System.");
Console.WriteLine($"{vienna.Name}: {string.Join(", ", vienna.Persons)}\nok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

// record: unveränderlich, Wertvergleich und ToString() geschenkt.
public sealed record Person(string FirstName, string LastName, string City);

/// <summary>Untere Ebene: eine benannte Sammlung.</summary>
// Heißt Roster statt Directory: mit ImplicitUsings ist System.IO.Directory überall sichtbar und sorgt für Verwechslung.
public sealed class Roster(string name)
{
    private readonly List<Person> _persons = new();

    public string Name { get; } = name;

    // Statt überladener Methoden (Java): optionaler Parameter.
    public Person Create(string firstName, string lastName, string city = "")
    {
        var person = new Person(firstName.Trim(), lastName.Trim(), city.Trim());
        _persons.Add(person);
        return person;
    }

    /// <summary>null statt Ausnahme: "nicht gefunden" ist bei einer Suche ein normales Ergebnis.</summary>
    public Person? FindByLastName(string lastName) =>
        _persons.FirstOrDefault(p => Same(p.LastName, lastName));

    /// <summary>
    /// Liefert, ob jemand entfernt wurde (RemoveAll gibt die Anzahl zurück). Die ältere Fassung im
    /// Original verglich per contains() auf dem ganzen Namen ("Li" löschte auch "Lindner") und
    /// druckte danach immer "Nicht im System".
    /// </summary>
    public bool Remove(string lastName) => _persons.RemoveAll(p => Same(p.LastName, lastName)) > 0;

    /// <summary>
    /// AsReadOnly: eine Sicht ohne Add/Remove. Nur den Rückgabetyp auf IReadOnlyList zu setzen und
    /// _persons zurückzugeben reicht nicht, der Aufrufer könnte auf List zurückcasten.
    /// Die Sicht ist keine Kopie: spätere Änderungen sind darin sichtbar.
    /// </summary>
    public IReadOnlyList<Person> Persons => _persons.AsReadOnly();

    private static bool Same(string a, string b) =>
        string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
}

/// <summary>Obere Ebene: Register nach Namen.</summary>
public sealed class Registry
{
    // Der Vergleicher im Dictionary erledigt Groß/Klein an EINER Stelle. Im Original schrieb die
    // Konsolenschicht selbst klein; ohne sie wären "Wien" und "wien" zwei Einträge gewesen.
    private readonly Dictionary<string, Roster> _directories = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>false statt Ausnahme: ein belegter Name ist eine erwartbare Antwort, kein Programmfehler.</summary>
    public bool Add(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return false;
        var key = name.Trim();
        // TryAdd prüft und legt in einem Schritt an.
        return _directories.TryAdd(key, new Roster(key));
    }

    // GetValueOrDefault: null bei unbekanntem Schlüssel; der Indexer würde KeyNotFoundException werfen.
    public Roster? Get(string name) => _directories.GetValueOrDefault(name.Trim());
}

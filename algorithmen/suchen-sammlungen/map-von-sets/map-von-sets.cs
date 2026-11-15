/*
 * Ein Schlüssel, viele Werte: Dictionary mit HashSet als Wert
 *
 * Wozu:      Ein Dictionary hält pro Schlüssel genau einen Wert. Gehören zu einem Schlüssel
 *            mehrere Werte ohne Doppelte (Autor -> seine Titel, Tag -> Artikel, Nutzer -> Rollen),
 *            nimmt man als Wert ein HashSet.
 * Ablauf:    1. Einfügen: HashSet zum Schlüssel holen oder neu anlegen, dann den Wert hineinlegen.
 *               HashSet.Add meldet selbst, ob der Wert neu war.
 *            2. Lesen: Werte zum Schlüssel liefern; für unbekannte Schlüssel eine leere Liste.
 *            3. Löschen: Wert aus dem HashSet nehmen; wird es leer, den Schlüssel mit entfernen.
 *            4. Rückwärtssuche (Wert -> Schlüssel): entweder alle Schlüssel durchgehen (langsam)
 *               oder ein zweites Dictionary in Gegenrichtung mitführen (schnell).
 * Herkunft:  java-learning: first-steps-in-java/src/BibFixed.java (Vorfassung Bibliothek.java), dort Java
 * Braucht:   nichts (.NET 8, nur Standardbibliothek)
 * Starten:   als Program.cs in ein leeres Konsolenprojekt legen (dotnet new console), dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

// --- Demo (Top-Level-Anweisungen müssen in C# vor den Typdeklarationen stehen) ---
var library = new Library();
Check(library.Add("Kafka", "Der Prozess"), "erster Titel eines neuen Autors");
Check(library.Add("kafka", "Das Schloss"), "Schreibweise des Autors egal");
Check(!library.Add("KAFKA", "Der Prozess"), "doppelter Titel wird abgelehnt");
library.Add("Orwell", "1984");
library.Add("Autorin A", "Gemeinsames Werk");
library.Add("Autor B", "Gemeinsames Werk");

Check(library.TitlesOf("Kafka").SequenceEqual(new[] { "Das Schloss", "Der Prozess" }), "zwei Titel, kein Doppelter");
Check(library.TitlesOf("Unbekannt").Count == 0, "unbekannter Autor: leere Liste");
Check(library.AuthorsOf("1984").SequenceEqual(new[] { "Orwell" }), "Rückwärtssuche über zweites Dictionary");
Check(library.AuthorsOf("Gemeinsames Werk").SequenceEqual(new[] { "Autor B", "Autorin A" }), "ein Titel, zwei Autoren");
foreach (string title in new[] { "1984", "Gemeinsames Werk", "Gibt es nicht" })
{
    Check(library.AuthorsOf(title).SequenceEqual(library.AuthorsOfByScan(title)), "beide Rückwärtssuchen gleich");
}

Check(library.Remove("ORWELL", "1984"), "löschen, Schreibweise egal");
Check(!library.Remove("Orwell", "1984"), "zweimal löschen geht nicht");
Check(!library.Authors().Contains("Orwell"), "Autor ohne Titel verschwindet");
Check(library.AuthorsOf("1984").Count == 0, "Gegenrichtung ist mit aufgeräumt");
Console.WriteLine("ok");

// Eigene Prüfung statt Debug.Assert: Debug.Assert fehlt im Release-Build.
static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + what);
}

sealed class Library
{
    // Der Vergleicher macht das Dictionary selbst unempfindlich für Groß-/Kleinschreibung des
    // Autors. Das ersetzt das toUpperCase() der Java-Vorlage und kann an keiner Stelle vergessen
    // werden. Der Schlüssel behält die Schreibweise, mit der er zuerst eingetragen wurde.
    private readonly Dictionary<string, HashSet<string>> _titlesByAuthor = new(StringComparer.OrdinalIgnoreCase);

    // Dieselbe Bauart in Gegenrichtung. Auch hier HashSets, weil ein Titel mehrere Autoren haben
    // kann. Das innere Set braucht denselben Vergleicher, sonst zählten "Kafka" und "KAFKA" dort
    // als zwei Autoren.
    private readonly Dictionary<string, HashSet<string>> _authorsByTitle = new();

    /// <summary>Liefert true, wenn der Titel für diesen Autor neu war.</summary>
    public bool Add(string author, string title)
    {
        author = author.Trim();
        // Holen oder anlegen. Der Indexer _titlesByAuthor[author] wirft bei einem fehlenden
        // Schlüssel KeyNotFoundException, deshalb TryGetValue.
        if (!_titlesByAuthor.TryGetValue(author, out HashSet<string>? titles))
        {
            titles = new HashSet<string>();
            _titlesByAuthor.Add(author, titles);
        }
        if (!_authorsByTitle.TryGetValue(title, out HashSet<string>? authors))
        {
            authors = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            _authorsByTitle.Add(title, authors);
        }
        authors.Add(author);
        // HashSet.Add sagt selbst, ob der Wert neu war; ein Contains() davor ist überflüssig.
        return titles.Add(title);
    }

    /// <summary>
    /// Für unbekannte Autoren eine leere Liste statt null. Zurück geht eine sortierte KOPIE: Mit
    /// dem inneren HashSet könnte der Aufrufer die Struktur an dieser Klasse vorbei verändern,
    /// und ein HashSet hat keine verlässliche Reihenfolge.
    /// </summary>
    public IReadOnlyList<string> TitlesOf(string author) => SortedValues(_titlesByAuthor, author.Trim());

    /// <summary>Rückwärtssuche über das zweite Dictionary: ein Zugriff, egal wie viele Autoren es gibt.</summary>
    public IReadOnlyList<string> AuthorsOf(string title) => SortedValues(_authorsByTitle, title);

    /// <summary>
    /// Rückwärtssuche ohne zweites Dictionary, wie im Original: jeden Autor fragen. Ein Schritt
    /// pro Autor. Für seltene Abfragen und kleine Datenmengen reicht das.
    /// </summary>
    public IReadOnlyList<string> AuthorsOfByScan(string title) =>
        _titlesByAuthor.Where(entry => entry.Value.Contains(title))
                       .Select(entry => entry.Key)
                       .OrderBy(author => author, StringComparer.Ordinal)
                       .ToList();

    public bool Remove(string author, string title)
    {
        author = author.Trim();
        if (!RemoveValue(_titlesByAuthor, author, title)) return false;
        RemoveValue(_authorsByTitle, title, author);
        return true;
    }

    public IReadOnlyList<string> Authors() => _titlesByAuthor.Keys.OrderBy(author => author, StringComparer.Ordinal).ToList();

    // StringComparer.Ordinal beim Sortieren: Ohne Angabe sortiert OrderBy nach der Systemsprache,
    // und die Reihenfolge wäre je nach Rechner eine andere.
    private static IReadOnlyList<string> SortedValues(Dictionary<string, HashSet<string>> index, string key) =>
        index.TryGetValue(key, out HashSet<string>? values)
            ? values.OrderBy(value => value, StringComparer.Ordinal).ToList()
            : Array.Empty<string>();

    private static bool RemoveValue(Dictionary<string, HashSet<string>> index, string key, string value)
    {
        if (!index.TryGetValue(key, out HashSet<string>? values) || !values.Remove(value)) return false;
        // Leere HashSets mit entfernen. Sonst bleibt der Schlüssel stehen und taucht in Authors()
        // weiter auf, obwohl nichts mehr dazugehört.
        if (values.Count == 0) index.Remove(key);
        return true;
    }
}

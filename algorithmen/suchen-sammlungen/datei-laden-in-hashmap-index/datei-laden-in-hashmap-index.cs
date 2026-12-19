/*
 * Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen
 *
 * Wozu:      Stammdaten (Artikel, Figuren, Länder ...) liegen als Textdatei vor und werden im
 *            Programm ständig nachgeschlagen, mal über die Nummer, mal über den Namen. Einmal
 *            beim Start laden und in zwei Dictionaries ablegen macht jeden Zugriff zu O(1),
 *            statt bei jeder Frage die Liste zu durchsuchen.
 * Ablauf:    1. Datei zeilenweise lesen, Leer- und Kommentarzeilen überspringen.
 *            2. Jede Zeile über eine Fabrikmethode (Item.Parse) in ein Objekt verwandeln.
 *            3. DASSELBE Objekt in zwei Dictionaries eintragen: nach Nummer und nach Name.
 *            4. Nachschlagen über den passenden Schlüssel; "nicht gefunden" ist null.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/PokemonData.java (Namenssuche: src/UI/Menu.java, pokeChoice), dort Java
 * Braucht:   nichts (.NET 8, nur Standardbibliothek)
 * Starten:   als Program.cs in ein leeres Konsolenprojekt legen (dotnet new console), dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;

// --- Demo (Top-Level-Anweisungen müssen in C# vor den Typdeklarationen stehen) ---
string path = Path.GetTempFileName();
try
{
    File.WriteAllText(path, "# id;name;stock\r\n1;Hammer;12\r\n2;Wasserwaage;3\n\n3;Zange;7\n");
    Catalog catalog = Catalog.Load(path);

    Check(catalog.Count == 3, "drei Datensätze");
    Check(catalog.Find(2)?.Name == "Wasserwaage", "Suche nach Nummer");
    Check(catalog.Find("  ZANGE ")?.Id == 3, "Suche nach Name, Schreibweise egal");
    Check(catalog.Find(99) is null && catalog.Find("Säge") is null, "unbekannt ist null");

    // Beide Dictionaries zeigen auf dasselbe Objekt, nicht auf zwei Kopien.
    Item viaId = catalog.Find(1)!;
    Item viaName = catalog.Find("hammer")!;
    Check(ReferenceEquals(viaId, viaName), "dasselbe Objekt");
    viaId.Stock -= 2;
    Check(viaName.Stock == 10, "Änderung über beide Wege sichtbar");

    File.WriteAllText(path, "1;Hammer;12\n2;Zange\n");
    Check(FailureOf(path).Contains("Zeile 2"), "Fehlermeldung nennt die Zeile");
    File.WriteAllText(path, "1;Hammer;12\n2;hammer;5\n");
    Check(FailureOf(path).Contains("Name doppelt"), "doppelter Name gemeldet");
    Console.WriteLine("ok");
}
finally
{
    File.Delete(path);
}

static string FailureOf(string path)
{
    try { Catalog.Load(path); return ""; }
    catch (FormatException error) { return error.Message; }
}

// Eigene Prüfung statt Debug.Assert: Debug.Assert fehlt im Release-Build.
static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + what);
}

/// <summary>Ein Datensatz. Zeilenformat der Datei: id;name;stock</summary>
// Klasse, nicht struct und nicht record struct: Ein struct wird beim Eintragen in ein Dictionary
// KOPIERT. Dann lägen in den beiden Dictionaries zwei unabhängige Kopien, und eine Änderung
// wäre nur über einen der beiden Wege sichtbar.
sealed class Item
{
    public int Id { get; }
    public string Name { get; }
    public int Stock { get; set; }

    public Item(int id, string name, int stock) => (Id, Name, Stock) = (id, name, stock);

    /// <summary>Fabrikmethode: Nur hier steht, wie eine Zeile aufgebaut ist.</summary>
    public static Item Parse(string line)
    {
        string[] parts = line.Split(';', StringSplitOptions.TrimEntries);
        if (parts.Length != 3) throw new FormatException($"erwartet 3 Felder, gefunden {parts.Length}");
        // InvariantCulture: Ohne Angabe hängt das Zahlenformat von der Systemsprache ab.
        // TryParse statt Parse, um eine eigene, verständliche Meldung zu liefern.
        if (!int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out int id) ||
            !int.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out int stock))
        {
            throw new FormatException("id und stock müssen ganze Zahlen sein");
        }
        return new Item(id, parts[1], stock);
    }
}

sealed class Catalog
{
    private readonly Dictionary<int, Item> _byId = new();

    // Der Vergleicher macht das Dictionary selbst unempfindlich für Groß-/Kleinschreibung. Das ist
    // sicherer als überall ToLower() aufzurufen: Man kann es an keiner Stelle vergessen. Im Original
    // stand der Name wie in der Datei in der Map, das Menü suchte aber kleingeschrieben.
    // OrdinalIgnoreCase statt einer kulturabhängigen Variante: gleiches Ergebnis auf jedem Rechner.
    private readonly Dictionary<string, Item> _byName = new(StringComparer.OrdinalIgnoreCase);

    public int Count => _byId.Count;

    /// <summary>
    /// Lädt in einen NEUEN Katalog und gibt ihn erst zurück, wenn alles gelesen ist. So sieht
    /// niemand einen halb gefüllten Katalog, wenn Zeile 500 kaputt ist.
    /// Wirft IOException bei Dateiproblemen, FormatException (mit Zeilennummer) bei Inhaltsfehlern.
    /// </summary>
    public static Catalog Load(string path)
    {
        var catalog = new Catalog();
        int lineNumber = 0;
        // File.ReadLines liest Zeile für Zeile und schließt die Datei am Ende der foreach-Schleife,
        // auch bei einer Ausnahme. File.ReadAllLines holt dagegen alles auf einmal in den Speicher.
        foreach (string rawLine in File.ReadLines(path))
        {
            lineNumber++;
            string line = rawLine.Trim();
            if (line.Length == 0 || line.StartsWith('#')) continue;
            try
            {
                catalog.Add(Item.Parse(line));
            }
            catch (Exception error) when (error is FormatException or ArgumentException)
            {
                throw new FormatException($"{Path.GetFileName(path)} Zeile {lineNumber}: {error.Message}", error);
            }
        }
        return catalog;
    }

    /// <summary>Erst beide Schlüssel prüfen, dann in beide Dictionaries schreiben.</summary>
    public void Add(Item item)
    {
        string key = item.Name.Trim();
        // Der Indexer (_byId[id] = item) würde still überschreiben und den alten Datensatz über
        // den anderen Schlüssel erreichbar lassen. Dictionary.Add wirft zwar bei Doppelten, aber
        // erst NACH dem ersten erfolgreichen Add; deshalb beide vorab prüfen.
        if (_byId.ContainsKey(item.Id)) throw new ArgumentException($"Nummer doppelt: {item.Id}");
        if (_byName.ContainsKey(key)) throw new ArgumentException($"Name doppelt: {item.Name}");
        _byId.Add(item.Id, item);
        _byName.Add(key, item);
    }

    // TryGetValue statt Indexer: _byId[id] wirft KeyNotFoundException bei unbekanntem Schlüssel.
    public Item? Find(int id) => _byId.TryGetValue(id, out Item? item) ? item : null;

    public Item? Find(string name) => _byName.TryGetValue(name.Trim(), out Item? item) ? item : null;
}

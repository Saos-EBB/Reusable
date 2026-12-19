/*
 * CSV-Import: eigener RFC-4180-Parser, Zeilenfehler, Probelauf, sicheres Geld-Parsing
 * Wozu:      Jemand pflegt Artikel in Excel und lädt die Datei hoch. Der Import muss mit dem zurechtkommen,
 *            was Excel wirklich schreibt (Semikolon, BOM, Anführungszeichen, Zeilenumbruch in der Zelle,
 *            "1.234,50 €"), muss Fehler mit der Zeilennummer aus Excel melden und darf bei einem einzigen
 *            Fehler nichts schreiben.
 * Ablauf:    1. ParseCsv: Zustandsautomat über die Zeichen; Trenner aus der Kopfzeile erkannt.
 *            2. Kopfzeile prüfen: Pflichtspalten da, keine unbekannten Spalten.
 *            3. Jede Zeile in einen Artikel wandeln und mit denselben Regeln prüfen wie das Formular.
 *               Fehler sammeln, nicht beim ersten abbrechen.
 *            4. Doppelte Schlüssel innerhalb der Datei melden.
 *            5. ImportProducts: zählen, was neu und was geändert würde. Bei Fehlern oder Probelauf hier enden.
 *            6. Sonst alles schreiben; vorhandene Artikel bekommen nur die Spalten, die in der Datei standen.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-csv.ts, shop-admin.service.ts (dort TypeScript);
 *            YourBrand: backend/src/modules/core/shop/shop-csv.ts
 * Braucht:   .NET 8 oder neuer, sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

// ---- Demo ----
var parsed = Csv.Parse("﻿a;b\r\n\"x;1\";\"sagt \"\"hi\"\"\"\r\n;;\r\n\"zwei\nZeilen\";3,5\" Diskette");
Check(parsed.Select(r => r.Line).SequenceEqual(new[] { 1, 2, 4 })); // Zeile 3 (";;") fehlt, die Nummern bleiben
Check(parsed[1].Cells.SequenceEqual(new[] { "x;1", "sagt \"hi\"" }));
Check(parsed[2].Cells.SequenceEqual(new[] { "zwei\nZeilen", "3,5\" Diskette" }));
Check(Csv.Parse("a,b\n1,2\n")[1].Cells.SequenceEqual(new[] { "1", "2" }));
Check(Importer.CsvToProducts("a;b\n\"offen;1\n2;3").Errors[0].Message.Contains("Zeile 2 nicht geschlossen"));

foreach (var (raw, cents) in new (string, long)[] { ("39,90", 3990), ("39.90", 3990), ("1.234,50 €", 123450),
             ("1,234.50", 123450), ("4,35", 435), ("12", 1200), ("7,5", 750) })
    Check(Money.ParsePriceCents(raw) == cents);
foreach (var raw in new[] { "12,345", "1.234", "abc", "", "-5" }) Check(Money.ParsePriceCents(raw) is null);

var store = new Dictionary<string, Product> { ["A-1"] = new("A-1", "Alt", 1000, 7, false) };

// Datei mit Fehlern: alle Fehler auf einmal, mit Excel-Zeilennummern, und nichts wird geschrieben.
var broken = string.Join("\r\n", "sku;title;price", "A-1;Mütze;12,50", ";;", "B-2;Schal;12,345", "A-1;Mütze doppelt;9", "C-3;a;b;1;2");
var failed = Importer.ImportProducts(store, broken, dryRun: false);
Check(!failed.Written);
Check(failed.Errors.Select(e => e.Line).SequenceEqual(new[] { 4, 5, 6 }));
Check(failed.Errors[1].Message.Contains("schon in Zeile 2"));
Check(store["A-1"].Title == "Alt");

var good = "sku;title;price\r\nA-1;\"Mütze; rot\";12,50\r\nB-2;Schal;1.234,50 €\r\n";
var trial = Importer.ImportProducts(store, good, dryRun: true);
Check(trial is { Created: 1, Updated: 1, Written: false } && trial.Errors.Count == 0 && store.Count == 1);

Check(Importer.ImportProducts(store, good, dryRun: false).Written);
// Vorhandener Artikel: Titel und Preis aus der Datei, Bestand und Active unangetastet.
Check(store["A-1"] == new Product("A-1", "Mütze; rot", 1250, 7, false));
Check(store["B-2"] == new Product("B-2", "Schal", 123450, null, true));

Check(Importer.CsvToProducts("sku;titel;price\nA;b;1").Errors[0].Message.Contains("Spalten fehlen: title"));
Check(Importer.CsvToProducts("sku;title;price;farbe\nA;b;1;rot").Errors[0].Message.Contains("Unbekannte Spalten: farbe"));
Console.WriteLine("ok");

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

// ---- 1. Parser ----
/// <summary>Line: Nummer wie in Excel. Kopfzeile = 1, eine Zelle mit Zeilenumbruch zählt als EINE Zeile.</summary>
public sealed record CsvRecord(int Line, IReadOnlyList<string> Cells);

public static class Csv
{
    public static List<CsvRecord> Parse(string text)
    {
        var src = text.TrimStart('﻿'); // BOM von Excels "CSV UTF-8"
        // Deutsches Excel schreibt ";", weil das Komma dort Dezimaltrenner ist. Die Kopfzeile verrät es.
        var firstLine = src.Split('\n', 2)[0];
        var delimiter = firstLine.Count(c => c == ';') > firstLine.Count(c => c == ',') ? ';' : ',';

        var records = new List<CsvRecord>();
        var cells = new List<string>();
        var field = new StringBuilder();
        var quoted = false;
        var line = 1;

        void EndRecord()
        {
            cells.Add(field.ToString());
            field.Clear();
            records.Add(new CsvRecord(line++, cells));
            cells = new List<string>();
        }

        for (var i = 0; i < src.Length; i++)
        {
            var c = src[i];
            var next = i + 1 < src.Length ? src[i + 1] : '\0';
            if (quoted)
            {
                // Innerhalb von Anführungszeichen ist alles Text, auch Trenner und Zeilenumbruch. Einzige
                // Ausnahme: "" steht für ein einzelnes Anführungszeichen.
                if (c == '"' && next == '"')
                {
                    field.Append('"');
                    i++;
                }
                else if (c == '"') quoted = false;
                else field.Append(c);
            }
            else if (c == '"' && field.Length == 0) quoted = true; // nur am Feldanfang; in 3,5" Diskette bleibt es Text
            else if (c == delimiter)
            {
                cells.Add(field.ToString());
                field.Clear();
            }
            else if (c is '\n' or '\r')
            {
                if (c == '\r' && next == '\n') i++; // CRLF ist EIN Zeilenende
                EndRecord();
            }
            else field.Append(c);
        }
        if (quoted) throw new FormatException($"Anführungszeichen in Zeile {line} nicht geschlossen");
        if (field.Length > 0 || cells.Count > 0) EndRecord(); // letzte Zeile ohne Zeilenende am Dateischluss

        // Excel hängt gern Zeilen aus lauter Trennern an (";;;"). Erst jetzt filtern, damit die Nummern stimmen.
        records.RemoveAll(r => r.Cells.All(string.IsNullOrWhiteSpace));
        return records;
    }
}

// ---- Geldbetrag ----
public static class Money
{
    /// <summary>"39,90", "39.90", "1.234,50 €", "1,234.50" -> Cent. null, wenn keine oder keine eindeutige Zahl.</summary>
    public static long? ParsePriceCents(string raw)
    {
        // Bewusst NICHT decimal.Parse mit einer Kultur: de-DE liest "12.345" als 12345, en-US liest "12,345"
        // als 12345. Beide raten, wo hier abgelehnt werden soll.
        var s = Regex.Replace(raw, @"[\s€]", ""); // \s trifft auch das geschützte Leerzeichen, das Excel vor "€" setzt
        if (Regex.IsMatch(s, @",[0-9]{1,2}$"))
        {
            s = s.Replace(".", ""); // deutsch: Punkt = Tausender ...
            var comma = s.IndexOf(',');
            s = s[..comma] + "." + s[(comma + 1)..]; // ... Komma = Dezimal (nur das erste ersetzen)
        }
        else if (s.Contains(',') && !s.Contains('.')) return null; // "12,345": 12,35 € oder 12.345 €? Nicht raten.
        else s = s.Replace(",", ""); // englisch: Komma = Tausender

        // [0-9] statt \d: \d trifft in .NET auch Ziffern anderer Schriften.
        var match = Regex.Match(s, @"^([0-9]{1,15})(?:\.([0-9]{1,2}))?$");
        if (!match.Success) return null;
        // Aus Ziffern rechnen, nicht (long)(double.Parse(s) * 100): 4.35 * 100 ist 434.99999999999994.
        var decimals = match.Groups[2].Value.PadRight(2, '0');
        return long.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture) * 100 + long.Parse(decimals, CultureInfo.InvariantCulture);
    }

    public static bool? ParseBool(string raw) => raw.Trim().ToLowerInvariant() switch
    {
        "1" or "true" or "ja" or "yes" or "x" => true,
        "0" or "false" or "nein" or "no" => false,
        _ => null,
    };
}

// ---- 2.-4. Zeilen zu geprüften Artikeln ----
/// <summary>Stock == null heißt unbegrenzt.</summary>
public sealed record Product(string Sku, string Title, long PriceCents, int? Stock, bool Active);

public sealed record RowError(int Line, string Message);

/// <summary>Columns: Spalten der Kopfzeile. Beim Aktualisieren werden nur diese überschrieben.</summary>
public sealed record Parsed(IReadOnlyList<Product> Products, IReadOnlyList<RowError> Errors, IReadOnlyList<string> Columns);

public sealed record ImportResult(int Created, int Updated, IReadOnlyList<RowError> Errors, bool Written);

public static class Importer
{
    private static readonly string[] Required = { "sku", "title", "price" };
    private static readonly HashSet<string> Known = new() { "sku", "title", "price", "stock", "active" };
    private const int MaxRows = 2000;

    /// <summary>Die Regeln für EINEN Artikel. Formular und Import rufen dieselbe Methode.</summary>
    public static List<string> Validate(Product p)
    {
        var problems = new List<string>();
        if (!Regex.IsMatch(p.Sku, "^[A-Za-z0-9_-]{1,40}$")) problems.Add("sku: 1-40 Zeichen aus A-Z, 0-9, - und _");
        if (p.Title.Length is 0 or > 200) problems.Add("title: 1-200 Zeichen");
        if (p.PriceCents <= 0) problems.Add("price: muss größer als 0 sein");
        if (p.Stock is < 0) problems.Add("stock: ganze Zahl ab 0 oder leer");
        return problems;
    }

    public static Parsed CsvToProducts(string text)
    {
        static Parsed Failed(string message, IReadOnlyList<string>? columns = null) =>
            new(Array.Empty<Product>(), new[] { new RowError(1, message) }, columns ?? Array.Empty<string>());

        List<CsvRecord> records;
        try
        {
            records = Csv.Parse(text);
        }
        catch (FormatException e)
        {
            return Failed(e.Message);
        }
        if (records.Count == 0) return Failed("Datei ist leer");

        var header = records[0].Cells.Select(h => h.Trim().ToLowerInvariant()).ToList();
        var missing = Required.Where(c => !header.Contains(c)).ToList();
        if (missing.Count > 0) return Failed($"Spalten fehlen: {string.Join(", ", missing)}", header);
        // Unbekannte Spalten ablehnen statt ignorieren: "preis" statt "price" fiele sonst erst spät auf.
        var unknown = header.Where(h => h != "" && !Known.Contains(h)).ToList();
        if (unknown.Count > 0) return Failed($"Unbekannte Spalten: {string.Join(", ", unknown)}", header);
        if (records.Count - 1 > MaxRows) return Failed($"Höchstens {MaxRows} Zeilen pro Import", header);

        var products = new List<Product>();
        var errors = new List<RowError>();
        var firstSeen = new Dictionary<string, int>();
        foreach (var (line, cells) in records.Skip(1))
        {
            string Get(string column)
            {
                var index = header.IndexOf(column);
                return index >= 0 && index < cells.Count ? cells[index].Trim() : "";
            }

            // Mehr Felder als Spalten heißt fast immer: Trenner im Text ohne Anführungszeichen. Dann ist alles
            // dahinter verrutscht.
            if (cells.Skip(header.Count).Any(c => !string.IsNullOrWhiteSpace(c)))
            {
                errors.Add(new RowError(line, "Mehr Felder als Spalten: Trennzeichen im Text in Anführungszeichen setzen"));
                continue;
            }
            var price = Money.ParsePriceCents(Get("price"));
            if (price is null)
            {
                errors.Add(new RowError(line, $"Preis „{Get("price")}“ ist keine eindeutige Zahl"));
                continue;
            }
            var active = Get("active") == "" ? true : Money.ParseBool(Get("active"));
            if (active is null)
            {
                errors.Add(new RowError(line, $"active „{Get("active")}“: ja/nein erwartet"));
                continue;
            }
            int? stock = null;
            if (Get("stock") != "")
            {
                // NumberStyles.None: nur Ziffern, kein Vorzeichen, keine Leerzeichen, keine Tausendertrenner.
                if (!int.TryParse(Get("stock"), NumberStyles.None, CultureInfo.InvariantCulture, out var value))
                {
                    errors.Add(new RowError(line, "stock: ganze Zahl ab 0 oder leer"));
                    continue;
                }
                stock = value;
            }
            var product = new Product(Get("sku"), Get("title"), price.Value, stock, active.Value);
            var problems = Validate(product);
            if (problems.Count > 0)
            {
                errors.Add(new RowError(line, string.Join("; ", problems)));
                continue;
            }
            if (!firstSeen.TryAdd(product.Sku, line))
            {
                errors.Add(new RowError(line, $"SKU {product.Sku} steht schon in Zeile {firstSeen[product.Sku]}"));
                continue;
            }
            products.Add(product);
        }
        return new Parsed(products, errors, header);
    }

    // ---- 5.-6. Import: alles oder nichts, optional nur als Probelauf ----
    /// <summary>store steht für die Datenbanktabelle (Schlüssel: Sku).</summary>
    public static ImportResult ImportProducts(Dictionary<string, Product> store, string csv, bool dryRun)
    {
        var (products, errors, columns) = CsvToProducts(csv);
        var updated = products.Count(p => store.ContainsKey(p.Sku));
        var created = products.Count - updated;
        // Der Probelauf läuft durch denselben Code wie der echte Import und biegt erst hier ab.
        if (errors.Count > 0 || dryRun || products.Count == 0) return new ImportResult(created, updated, errors, false);

        foreach (var p in products)
        {
            // Nur Spalten überschreiben, die in der Datei standen. Eine Preisliste "sku;title;price" darf den
            // Lagerbestand nicht zurücksetzen.
            store[p.Sku] = store.TryGetValue(p.Sku, out var old)
                ? old with
                {
                    Title = columns.Contains("title") ? p.Title : old.Title,
                    PriceCents = columns.Contains("price") ? p.PriceCents : old.PriceCents,
                    Stock = columns.Contains("stock") ? p.Stock : old.Stock,
                    Active = columns.Contains("active") ? p.Active : old.Active,
                }
                : p;
        }
        return new ImportResult(created, updated, errors, true);
    }
}

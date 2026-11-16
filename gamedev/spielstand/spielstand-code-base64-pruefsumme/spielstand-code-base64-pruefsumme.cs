/*
 * Spielstand als kopierbarer Code: kompaktes JSON, Base64, Prüfsumme, Versionsfeld
 *
 * Wozu:      Ein Spiel ohne Server soll den Stand als Text mitgeben können (kopieren, verschicken, abtippen).
 *            Die Prüfsumme fängt Tippfehler und abgeschnittene Codes ab, das Versionsfeld Codes aus einem anderen Format.
 *            Ausdrücklich KEIN Schutz gegen Schummeln: jeder kann den Code dekodieren.
 * Ablauf:    Export: 1. Stand mit kurzen Feldnamen als JSON schreiben (Version als Feld "v").
 *                    2. JSON -> UTF-8-Bytes -> Base64.
 *                    3. Prüfsumme über den Base64-Text als 4 Hex-Zeichen anhängen.
 *            Import: 1. Leerraum entfernen. 2. Prüfsumme abtrennen und vergleichen. 3. Base64 -> JSON, Version prüfen.
 *                    4. Erst prüfen (TryCheck), dann Rückfrage, dann ersetzen. 5. Jedes Feld säubern.
 * Herkunft:  AoeGrinder: src/ui/saveCode.ts, src/ui/confirm.ts (TypeScript; hier nach C# übertragen)
 * Braucht:   .NET 8 (System.Text.Json ist enthalten), C# 12.
 * Starten:   dotnet new console -o savecode && diese Datei als Program.cs hineinkopieren && dotnet run --project savecode
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

// ---------------------------------------------------------------- Demo (Top-Level-Anweisungen müssen vor den Typen stehen)
var save = new Save { Dust = 1234, Unlocked = ["frost", "fire"], Items = [new Item("staff", 3)], Name = "Jörg ❄ €" };
string code = SaveCode.Export(save);

Require(SaveCode.TryCheck(code, out var back, out _) && SameSave(back, save), "Hin und zurück ergibt denselben Stand");
Require(SaveCode.Checksum("SGVsbG8=") == "ac4f", "Prüfsumme wie in den anderen Sprachfassungen");

// Leerraum und Großschreibung der Prüfsumme stören nicht.
string wrapped = code[..20] + "\n  " + code[20..^4] + " " + code[^4..].ToUpperInvariant();
Require(SaveCode.TryCheck(wrapped, out _, out _), "Leerraum wird entfernt");

string typo = code[..5] + (code[5] == 'A' ? 'B' : 'A') + code[6..];
Require(!SaveCode.TryCheck(typo, out _, out var typoError) && typoError.StartsWith("Prüfsumme"), "Tippfehler fällt auf");
Require(!SaveCode.TryCheck("ab", out _, out var shortError) && shortError == "Code zu kurz", "zu kurz");

Require(!SaveCode.TryCheck(WithCheck("{\"v\":2}"), out _, out var versionError) && versionError.Contains("Version 2"), "fremde Version");

// Altes Format: Items als Objekte, Feld u fehlt.
Require(SaveCode.TryCheck(WithCheck("{\"v\":1,\"d\":5,\"i\":[{\"k\":\"wand\",\"r\":2}]}"), out var old, out _)
        && SameSave(old, new Save { Dust = 5, Items = [new Item("wand", 2)] }), "altes Format wird gelesen");
// Unsinnige Werte fallen auf Standard.
Require(SaveCode.TryCheck(WithCheck("{\"v\":1,\"d\":-3,\"u\":\"x\",\"i\":[[1,2],[\"ok\",true]]}"), out var odd, out _)
        && SameSave(odd, new Save { Items = [new Item("ok", 0)] }), "Standardwerte");

var current = new Save { Dust = 1, Name = "alt" };
Require(SaveCode.Import(code, current, () => false, out _) == false && current.Name == "alt", "ohne Zustimmung bleibt der alte Stand");
Require(SaveCode.Import(code, current, () => true, out _) && SameSave(current, save), "mit Zustimmung wird ersetzt");

Console.WriteLine($"demo ok: Code mit {code.Length} Zeichen, Prüfsumme {code[^4..]}");

static void Require(bool ok, string what) { if (!ok) throw new Exception("fehlgeschlagen: " + what); }
static string WithCheck(string json) { string b64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(json)); return b64 + SaveCode.Checksum(b64); }
// Listen vergleichen in C# nach Verweis, nicht nach Inhalt; deshalb ein eigener Vergleich für die Demo.
static bool SameSave(Save a, Save b) =>
    a.Dust == b.Dust && a.Name == b.Name && a.Unlocked.SequenceEqual(b.Unlocked) && a.Items.SequenceEqual(b.Items);

// ---------------------------------------------------------------- Muster
public record Item(string Kind, int Rarity);

public class Save
{
    public int Dust { get; set; }
    public List<string> Unlocked { get; set; } = [];
    public List<Item> Items { get; set; } = [];
    public string Name { get; set; } = "";
}

public static class SaveCode
{
    private const int Version = 1;
    private const int CheckLen = 4;

    // Kurze Feldnamen im Code, sprechende im Programm: die Zuordnung steht nur hier.
    private sealed record Wire(
        [property: JsonPropertyName("v")] int V,
        [property: JsonPropertyName("d")] int D,
        [property: JsonPropertyName("u")] List<string> U,
        [property: JsonPropertyName("i")] List<object[]> I,
        [property: JsonPropertyName("n")] string N);

    // Polynom-Hash modulo 65521 (größte Primzahl unter 2^16) = genau 4 Hex-Zeichen.
    // Über den Base64-Text gerechnet, damit man prüfen kann, bevor dekodiert wird.
    public static string Checksum(string text)
    {
        int h = 7;
        foreach (char c in text) h = (h * 31 + c) % 65521;
        return h.ToString("x4");
    }

    public static string Export(Save save)
    {
        var wire = new Wire(Version, save.Dust, save.Unlocked, save.Items.Select(it => new object[] { it.Kind, it.Rarity }).ToList(), save.Name);
        // SerializeToUtf8Bytes schreibt kompakt (ohne Leerzeichen) und direkt als UTF-8.
        // UnsafeRelaxedJsonEscaping: sonst wird jedes Nicht-ASCII-Zeichen zu \uXXXX und der Code länger.
        // "Unsafe" bezieht sich auf das Einbetten in HTML; hier landet der Text in Base64.
        var options = new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        string b64 = Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(wire, options));
        return b64 + Checksum(b64);
    }

    /// <summary>Prüft und liest den Code, verändert nichts. Bei false steht in <paramref name="error"/> die Meldung für den Spieler.</summary>
    public static bool TryCheck(string code, out Save save, out string error)
    {
        save = new Save();
        error = "";
        string s = string.Concat(code.Where(c => !char.IsWhiteSpace(c)));   // Zeilenumbrüche vom Kopieren
        if (s.Length <= CheckLen) { error = "Code zu kurz"; return false; }
        string b64 = s[..^CheckLen];
        if (Checksum(b64) != s[^CheckLen..].ToLowerInvariant()) { error = "Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)"; return false; }

        JsonElement root;
        try
        {
            // JsonDocument statt Deserialize<Wire>: die Daten kommen von außen, ein falscher Typ in EINEM Feld
            // soll nur dieses Feld auf Standard setzen und nicht den ganzen Code ablehnen.
            using var doc = JsonDocument.Parse(Convert.FromBase64String(b64));
            root = doc.RootElement.Clone();   // Clone: das Element überlebt sonst das Dispose des Dokuments nicht
        }
        catch (Exception e) when (e is FormatException or JsonException) { error = "Code ist beschädigt"; return false; }

        // Version NACH der Prüfsumme: so heißt "falsche Version" wirklich "anderes Format" und nicht "vertippt".
        int? version = root.ValueKind == JsonValueKind.Object && root.TryGetProperty("v", out var v) && v.TryGetInt32(out int n) ? n : null;
        if (version != Version) { error = $"Code hat Version {version?.ToString() ?? "?"}, erwartet {Version}"; return false; }

        save = Sanitize(root);
        return true;
    }

    private static int Count(JsonElement e) =>
        e.ValueKind == JsonValueKind.Number && e.TryGetDouble(out double d) && double.IsFinite(d) && d > 0 ? (int)Math.Min(d, int.MaxValue) : 0;

    private static Save Sanitize(JsonElement root)
    {
        var save = new Save();
        if (root.TryGetProperty("d", out var dust)) save.Dust = Count(dust);
        if (root.TryGetProperty("n", out var name) && name.ValueKind == JsonValueKind.String) save.Name = name.GetString()!;
        if (root.TryGetProperty("u", out var unlocked) && unlocked.ValueKind == JsonValueKind.Array)
            save.Unlocked = unlocked.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToList();
        if (root.TryGetProperty("i", out var items) && items.ValueKind == JsonValueKind.Array)
        {
            foreach (var raw in items.EnumerateArray())
            {
                // Zwei Formate: neu als Array [kind, rarity], älter als Objekt {"k", "r"}. Alte Codes bleiben so gültig.
                JsonElement kind = default, rarity = default;
                if (raw.ValueKind == JsonValueKind.Array && raw.GetArrayLength() >= 2) { kind = raw[0]; rarity = raw[1]; }
                else if (raw.ValueKind == JsonValueKind.Object) { raw.TryGetProperty("k", out kind); raw.TryGetProperty("r", out rarity); }
                if (kind.ValueKind == JsonValueKind.String) save.Items.Add(new Item(kind.GetString()!, Count(rarity)));
            }
        }
        return save;
    }

    /// <summary>Ersetzt <paramref name="current"/> nur nach Rückfrage. Ein ungültiger Code wird abgelehnt, bevor gefragt wird.</summary>
    public static bool Import(string code, Save current, Func<bool> confirm, out string error)
    {
        if (!TryCheck(code, out var loaded, out error)) return false;
        if (!confirm()) return false;
        // Dasselbe Objekt füllen statt austauschen: andere Stellen halten Verweise darauf.
        current.Dust = loaded.Dust;
        current.Unlocked = loaded.Unlocked;
        current.Items = loaded.Items;
        current.Name = loaded.Name;
        return true;
    }
}

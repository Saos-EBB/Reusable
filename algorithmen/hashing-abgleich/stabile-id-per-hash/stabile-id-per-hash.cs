/*
 * Stabile ID aus normalisierten Feldern per SHA-256
 * Wozu:      Derselbe Datensatz kommt aus mehreren Quellen in leicht anderer Schreibweise (hier: dieselbe Stelle
 *            auf zwei Jobportalen). Die ID wird nicht vergeben, sondern aus dem Inhalt berechnet: gleiche Stelle
 *            = gleiche ID, egal woher. Speichern unter dieser ID entfernt Dubletten von selbst.
 * Ablauf:    1. Die Felder wählen, die den Datensatz fachlich ausmachen (hier Titel + Firma, NICHT die URL).
 *            2. Jedes Feld normalisieren: Unwichtiges entfernen (Gender-Marker, Rechtsform, Diakritika),
 *               Kleinschreibung, Interpunktion und Leerraum zu EINEM Leerzeichen.
 *            3. Die Felder mit eindeutigen Feldgrenzen serialisieren (JSON-Array) und mit SHA-256 hashen.
 *            4. Den Hex-Wert auf 16 Zeichen (64 Bit) kürzen.
 * Herkunft:  eigenes Projekt (privat): lib/hash.ts, test/hash.test.ts (TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 8 (SHA256.HashData, Convert.ToHexString)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung. Die beiden festgeschriebenen IDs am Ende der Demo stammen
 *            aus der TypeScript-Fassung; weichen sie ab, verhält sich ein Regex oder ToLowerInvariant anders.
 *
 * Fallstrick: Wer die Normalisierung später ändert, ändert die IDs. Schon gespeicherte Datensätze tragen dann
 * die alte ID. Nicht string.GetHashCode() nehmen: der Wert ist pro Prozess zufällig gesalzen.
 */
using System;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

string baseId = StableId.Of("Junior Dev", "ACME");
Check(Regex.IsMatch(baseId, "^[0-9a-f]{16}$"), "Format");
Check(StableId.Of(" junior   dev ", "acme") == baseId, "Leerraum, Groß/Klein");
Check(StableId.Of("a|b", "c") != StableId.Of("a", "b|c"), "Trennzeichen im Inhalt kollidiert nicht");

Check(StableId.Of("Dev", "RÜBIG GmbH & Co KG") == StableId.Of("Dev", "Rubig"), "Rechtsform + Diakritika");
Check(StableId.Of("Dev", "Straßenbau Huber AG") == StableId.Of("Dev", "Strassenbau Huber"), "ß");

string plain = StableId.Of("Junior-Projektleiter Elektrotechnik", "ACME");
Check(StableId.Of("Junior-Projektleiter Elektrotechnik (m/w/d)", "ACME") == plain, "(m/w/d)");
Check(StableId.Of("Junior-Projektleiter Elektrotechnik w-m-d", "ACME") == plain, "w-m-d");
Check(StableId.Of("Technical Support Engineer (m/w/d) – 1st Level", "ACME")
      == StableId.Of("Technical Support Engineer 1st Level", "ACME"), "Gedankenstrich");
Check(StableId.Of("Entwickler:in Backend", "ACME") == StableId.Of("Entwickler Backend", "ACME"), ":in");
Check(StableId.Of("Marketing in Berlin", "ACME") != StableId.Of("Marketg Berl", "ACME"), "'in' bleibt");
Check(StableId.Of("Dev", "") != StableId.Of("Dev", "ACME"), "leere Firma ist ein eigener Schlüssel");

// Festgeschriebene IDs: schlägt das fehl, wurde die Normalisierung geändert.
string second = StableId.Of("Softwareentwickler:in (m/w/d) – Köln", "Müller & Söhne GmbH");
Check(baseId == "dc6e706d7b4355ff", baseId);
Check(second == "9e935a4f38dcafcb", second);
Console.WriteLine($"ok {baseId} {second}");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

public static class StableId
{
    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

    // Rechtsformen am Ende des Firmennamens. Die LÄNGSTE zuerst: sonst passt "kg" auf "GmbH & Co KG" und
    // "GmbH & Co" bleibt stehen.
    private static readonly Regex LegalForm = new(
        @"\s*[,.]?\s*\b(gmbh\s*(?:&|und)\s*co\s*kg|gesmbh|gmbh|mbh|co\s*kg|ohg|ag|kg|og|e\.?u\.?)\b\.?\s*$", Options);

    // Gender-Marker im Stellentitel: "(m/w/d)", "w-m-d", "m/f/x" in jeder Reihenfolge.
    private static readonly Regex GenderMarker = new(@"\(?\b[mwfdx](?:[/-][mwfdx]){1,3}\b\)?", Options);

    // Angehängte Gender-Endungen: "Entwickler:in", "Expert*in", "Kolleg_innen". Der Anker ist das Satzzeichen;
    // ein Wort, das nur auf "in" endet (Berlin, Marketing), bleibt unberührt.
    private static readonly Regex GenderSuffix = new(@"(\p{L})[:*_/]in(?:nen)?\b", Options);

    private static readonly Regex NotLetterOrDigit = new(@"[^\p{L}\p{N}]+");

    /// "RÜBIG" -> "RUBIG": FormD zerlegt Ü in U + Trema-Zeichen, die fliegen dann raus. ß hat keine Zerlegung.
    private static string StripDiacritics(string s) =>
        new string(s.Replace("ß", "ss").Normalize(NormalizationForm.FormD)
            .Where(ch => ch < '̀' || ch > 'ͯ').ToArray());

    /// Alles, was kein Buchstabe und keine Ziffer ist, wird zu EINEM Leerzeichen.
    /// ToLowerInvariant ist Pflicht: ToLower() hängt von der eingestellten Kultur ab (türkisches I), und dieselbe
    /// Eingabe bekäme auf einem anderen Rechner eine andere ID.
    private static string Collapse(string s) => NotLetterOrDigit.Replace(s.ToLowerInvariant(), " ").Trim();

    // Reihenfolge zählt: die Gender-Regeln hängen an Satzzeichen und müssen VOR Collapse() laufen.
    private static string NormalizeTitle(string s) =>
        Collapse(GenderSuffix.Replace(GenderMarker.Replace(s, " "), "$1"));

    private static string NormalizeCompany(string s) => Collapse(LegalForm.Replace(StripDiacritics(s), ""));

    public static string Of(string title, string company)
    {
        // Eindeutige Feldgrenzen statt "titel|firma": mit einem bloßen Trennzeichen ergäben ("a|b", "c") und
        // ("a", "b|c") denselben Text. Die Form ist ein JSON-Array wie im Original. Von Hand zusammensetzen ist
        // hier erlaubt, weil die normalisierten Felder nur Buchstaben, Ziffern und Leerzeichen enthalten.
        // (JsonSerializer würde Umlaute als \uXXXX schreiben und damit andere IDs liefern als die anderen Fassungen.)
        string canonical = $"[\"{NormalizeTitle(title)}\",\"{NormalizeCompany(company)}\"]";
        byte[] digest = SHA256.HashData(Encoding.UTF8.GetBytes(canonical));
        // 16 Hex-Zeichen = 64 Bit: für Millionen Datensätze kollisionsfrei genug, aber kein Sicherheitsmerkmal.
        return Convert.ToHexString(digest, 0, 8).ToLowerInvariant();
    }
}

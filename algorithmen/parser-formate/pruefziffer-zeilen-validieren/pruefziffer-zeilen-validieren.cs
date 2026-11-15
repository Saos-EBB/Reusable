/*
 * Datensätze aus Textdatei lesen und per Prüfziffer aussortieren
 *
 * Wozu:      Eine Datei enthält pro Zeile einen Datensatz, dessen letzte Stelle eine Prüfziffer
 *            ist. Beschädigte oder vertippte Zeilen sollen erkannt und getrennt gesammelt werden,
 *            bevor mit den gültigen gerechnet wird.
 *            Format hier: Seriennummer;z1;z2;z3;z4;z5;z6;Prüfziffer   (Lottoschein mit 6 Zahlen)
 * Ablauf:    1. Datei zeilenweise lesen (File.ReadLines öffnet und schließt selbst).
 *            2. Je Zeile die Prüfsumme über alles vor der letzten Stelle bilden und vergleichen.
 *            3. Gültige Zeilen in Objekte umwandeln, ungültige mit Seriennummer merken.
 *            4. Gültige auswerten (hier: Anzahl Scheine mit 3, 4, 5, 6 Richtigen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (transferTxtToArray, validate, getTip), dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp pruefziffer-zeilen-validieren.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

public sealed record Ticket(string Serial, int[] Numbers);

public static class ChecksumLineValidator
{
    /// <summary>
    /// Summe der ZEICHENCODES modulo 10, nicht der Ziffernwerte. Die Trennzeichen ';' (Code 59)
    /// zählen mit. Wer hier "c - '0'" rechnet, bekommt andere Ergebnisse als das Programm, das die
    /// Datei erzeugt hat. Beide Seiten müssen dieselbe Regel verwenden.
    /// </summary>
    public static int CheckDigit(ReadOnlySpan<char> payload)
    {
        int sum = 0;
        foreach (char c in payload) sum += c;
        return sum % 10;
    }

    public static bool IsValid(string line)
    {
        if (line.Length < 2) return false;
        char last = line[^1];
        // char.IsAsciiDigit statt char.IsDigit: IsDigit nimmt auch Ziffern anderer Schriften an.
        // Nur bei der Prüfziffer selbst wird das Zeichen in seinen Ziffernwert umgerechnet.
        return char.IsAsciiDigit(last) && CheckDigit(line.AsSpan(0, line.Length - 1)) == last - '0';
    }

    /// <summary>Eine Zeile kann eine passende Prüfziffer haben und trotzdem unbrauchbar sein.</summary>
    private static Ticket? ToTicket(string[] fields)
    {
        if (fields.Length != 8) return null;
        var numbers = new int[6];
        for (int i = 0; i < 6; i++)
        {
            // TryParse statt Parse: kein try/catch nötig. NumberStyles.None lässt nur Ziffern zu.
            if (!int.TryParse(fields[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out numbers[i]))
                return null;
        }
        return new Ticket(fields[0], numbers);
    }

    public static (List<Ticket> Valid, List<string> InvalidSerials) Read(string path)
    {
        var valid = new List<Ticket>();
        var invalidSerials = new List<string>();
        // File.ReadLines liest träge Zeile für Zeile und schließt die Datei am Ende der Schleife,
        // auch bei einer Ausnahme. File.ReadAllLines würde alles auf einmal in den Speicher laden.
        foreach (string raw in File.ReadLines(path))
        {
            string line = raw.Trim();
            if (line.Length == 0) continue;
            // Split statt fester Positionen (Substring(0, 5)): die Seriennummer darf beliebig lang sein.
            string[] fields = line.Split(';');
            Ticket? ticket = IsValid(line) ? ToTicket(fields) : null;
            // Zwei Listen füllen statt aus einer Liste zu löschen: RemoveAt(i) in einer Zählschleife
            // braucht ein i--, und in foreach wirft es eine InvalidOperationException.
            if (ticket is not null) valid.Add(ticket);
            else invalidSerials.Add(fields[0]);
        }
        return (valid, invalidSerials);
    }

    /// <summary>hits[n] = Anzahl Scheine mit genau n Richtigen.</summary>
    public static int[] CountHits(IEnumerable<Ticket> tickets, IReadOnlySet<int> draw)
    {
        var hits = new int[7];
        foreach (Ticket ticket in tickets) hits[ticket.Numbers.Count(draw.Contains)]++;
        return hits;
    }
}

public static class Program
{
    private static string WithCheckDigit(string payload) => payload + ChecksumLineValidator.CheckDigit(payload);

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        int wrong = (ChecksumLineValidator.CheckDigit("100003;6;7;11;27;37;41;") + 1) % 10;
        string[] lines =
        {
            WithCheckDigit("100001;1;3;13;14;18;44;"),  // 6 Richtige
            WithCheckDigit("100002;1;3;13;20;30;40;"),  // 3 Richtige
            $"100003;6;7;11;27;37;41;{wrong}",          // falsche Prüfziffer
            WithCheckDigit("100004;2;4;6;8;10;12;"),    // 0 Richtige
            "",
            WithCheckDigit("100005;1;3;13;14;"),        // Prüfziffer stimmt, aber Zahlen fehlen
            WithCheckDigit("100006;1;3;13;14;18;45;"),  // 5 Richtige
        };
        // Vorgerechnet: Summe der Zeichencodes von "1;" ist 49 + 59 = 108, also Prüfziffer 8.
        Check(ChecksumLineValidator.CheckDigit("1;") == 8, "Zeichencodes samt Trennzeichen");

        string path = Path.GetTempFileName();
        try
        {
            File.WriteAllLines(path, lines);
            var (valid, invalidSerials) = ChecksumLineValidator.Read(path);
            Check(valid.Count == 4, "vier gültige Scheine");
            Check(invalidSerials.SequenceEqual(new[] { "100003", "100005" }), "zwei aussortiert");

            int[] hits = ChecksumLineValidator.CountHits(valid, new HashSet<int> { 1, 3, 13, 14, 18, 44 });
            Check(hits[0] == 1 && hits[3] == 1 && hits[5] == 1 && hits[6] == 1, "Trefferverteilung");

            Console.WriteLine($"gültig: {valid.Count}, ungültig: {string.Join(", ", invalidSerials)}");
            Console.WriteLine($"3er: {hits[3]}, 4er: {hits[4]}, 5er: {hits[5]}, 6er: {hits[6]}");
            Console.WriteLine("ok");
        }
        finally
        {
            File.Delete(path);
        }
    }
}

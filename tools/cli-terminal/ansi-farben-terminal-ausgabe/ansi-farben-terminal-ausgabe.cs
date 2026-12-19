/*
Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen

Wozu:      Konsolenprogramme (Spielbrett, Statuskasten, Fehlermeldung) lesbarer machen, ohne Bibliothek:
           Farben sind nur besondere Zeichenfolgen im Text, Rahmen sind Unicode-Linienzeichen.
Ablauf:    1. Farbcodes als Konstanten; `Paint(text, farbe)` hängt IMMER ein RESET an.
           2. Zuordnung Zahl -> Farbe per switch-Ausdruck (z. B. Spielsteine 1-6).
           3. Sichtbare Länge = Text ohne ANSI-Codes. Damit auffüllen (`PadRight`), nicht mit {text,-10}.
           4. Rahmen: Breite aus der längsten sichtbaren Zeile berechnen.
           5. Tabelle/Spielbrett: jede Zelle einfärben und auf feste sichtbare Breite bringen.
           6. Farben abschalten, wenn die Ausgabe umgeleitet ist oder NO_COLOR gesetzt ist.
Herkunft:  eigenes Projekt (privat): src/UI/Art.java; eigenes Projekt (privat): MasterMind/MasterMind.java (print, color);
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (printResult) – aus Java übertragen
Braucht:   .NET 8 (C# 12: Raw-String-Literale ab C# 11, Top-Level-Statements ab C# 9)
Starten:   dotnet new console -o ansi && cp ansi-farben-terminal-ausgabe.cs ansi/Program.cs && dotnet run --project ansi
Geprüft:   nein, kein dotnet in der Prüfumgebung (Übertragung der geprüften Java-/TypeScript-Fassung)

Fallstricke:
- Nach jeder Farbe RESET, sonst bleibt alles Folgende gefärbt, auch der Shell-Prompt danach.
- $"{text,-6}" und String.PadRight zählen die Farbcodes mit: ein gefärbtes "ab" hat Length 11 und wird nicht aufgefüllt.
- C# hat mit Console.ForegroundColor einen eigenen Weg (16 Farben, zustandsbehaftet, Console.ResetColor() nötig).
  ANSI-Codes lassen sich dagegen in Strings zusammenbauen, messen und testen und können 24-Bit-Farben.
- "\x1b" ist in C# tückisch: \x nimmt bis zu vier Hex-Ziffern, "\x1bcafe" wäre ein anderes Zeichen.
  Darum "\u001b" (immer genau vier Ziffern); ab C# 13 gibt es "\e".
- Console.OutputEncoding auf UTF-8 setzen, sonst werden die Rahmenzeichen unter Windows zu "?".
- Bildschirm löschen: Console.Clear() oder ESC[2J + ESC[H.
*/
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using static Ansi;

Console.OutputEncoding = Encoding.UTF8;
Console.Write(Paint(Banner, Rgb(205, 87, 255)));

const string separator = "+---+---+---+---+-------+";
Console.WriteLine(separator);
Console.WriteLine(BoardRow(new[] { 1, 2, 3, 4 }, Paint("WON!", Green)));
Console.WriteLine(separator);
Console.WriteLine(BoardRow(new[] { 6, 5, 0, 0 }, "##+"));
Console.WriteLine(separator);
foreach (var line in Box(new[] { "Ergebnis: " + Paint("42.00", Bold + Green), Paint("Fehler: keine", Red) }))
    Console.WriteLine(line);

// ---- Prüfungen ---- (Debug.Assert wirkt nur im Debug-Build, deshalb eine eigene kleine Funktion)
static void Check(bool ok, string what) { if (!ok) throw new Exception("Prüfung fehlgeschlagen: " + what); }

bool saved = ColorEnabled;
ColorEnabled = true;
string red = Paint("ab", Red);
Check(red == "\u001b[31mab\u001b[0m", "Paint hängt RESET an");
Check(red.Length == 11 && VisibleLength(red) == 2, "Codes zählen in Length, nicht in VisibleLength");
Check($"{red,-6}".Length == 11, "Format-Breite füllt gefärbten Text nicht auf");
Check(VisibleLength(PadRight(red, 6)) == 6, "PadRight füllt auf sichtbare Breite");
Check(VisibleLength(BoardRow(new[] { 1, 2, 3, 4 }, Paint("WON!", Green))) == separator.Length, "Brettzeile passt zur Trennlinie");
Check(Box(new[] { Paint("kurz", Red), "eine längere Zeile" }).Select(VisibleLength).Distinct().Count() == 1, "Rahmenzeilen gleich breit");
Check(Rgb(1, 2, 3) == "\u001b[38;2;1;2;3m", "24-Bit-Code");
ColorEnabled = false;
Check(Paint("ab", Red) == "ab", "ohne Terminal keine Codes");
ColorEnabled = saved;
Console.WriteLine("Demo ok");

// Typen müssen in einer Datei mit Top-Level-Statements NACH den Anweisungen stehen.
static class Ansi
{
    public const string Reset = "\u001b[0m";
    public const string Bold = "\u001b[1m";
    public const string Red = "\u001b[31m", Green = "\u001b[32m", Yellow = "\u001b[33m";
    public const string Blue = "\u001b[34m", Purple = "\u001b[35m", Cyan = "\u001b[36m";
    public const string ClearScreen = "\u001b[2J\u001b[H";

    // Raw-String-Literal: mehrzeilig, die Einrückung des schließenden """ wird abgezogen.
    public const string Banner = """
        ╔═╗╔═╗╔╦╗╔═╗
        ║ ╦╠═╣║║║║╣
        ╚═╝╩ ╩╩ ╩╚═╝

        """;

    static readonly Regex AnsiCodes = new(@"\u001b\[[0-9;]*m", RegexOptions.Compiled);

    // Farben nur, wenn ein Mensch am Terminal sitzt. NO_COLOR: Konvention von no-color.org.
    public static bool ColorEnabled =
        Environment.GetEnvironmentVariable("FORCE_COLOR") != null
        || (!Console.IsOutputRedirected && Environment.GetEnvironmentVariable("NO_COLOR") == null);

    /// <summary>24-Bit-Schriftfarbe: ESC[38;2;R;G;Bm (48 statt 38 = Hintergrund).</summary>
    public static string Rgb(int r, int g, int b) => $"\u001b[38;2;{r};{g};{b}m";

    /// <summary>Einzige Stelle, die Farbe anhängt, und damit die einzige, die RESET vergessen könnte.</summary>
    public static string Paint(string text, string color) => ColorEnabled ? color + text + Reset : text;

    public static string ColorOf(int n) => n switch
    {
        1 => Red,
        2 => Yellow,
        3 => Green,
        4 => Blue,
        5 => Purple,
        6 => Cyan,
        _ => Reset,
    };

    // EnumerateRunes zählt Codepoints; Length zählt UTF-16-Einheiten (Emoji = 2).
    public static int VisibleLength(string text) => AnsiCodes.Replace(text, "").EnumerateRunes().Count();

    public static string PadRight(string text, int width) =>
        text + new string(' ', Math.Max(0, width - VisibleLength(text)));

    /// <summary>Rahmen um beliebig viele (auch gefärbte) Zeilen. Liefert Zeilen statt zu drucken: testbar.</summary>
    public static List<string> Box(IReadOnlyList<string> lines)
    {
        int inner = lines.Select(VisibleLength).DefaultIfEmpty(0).Max() + 2;
        var result = new List<string> { "┌" + new string('─', inner) + "┐" };
        result.AddRange(lines.Select(line => "│ " + PadRight(line, inner - 2) + " │"));
        result.Add("└" + new string('─', inner) + "┘");
        return result;
    }

    /// <summary>Eine Brettzeile: jede Zelle 3 breit, Stein in seiner Farbe, 0 = leer.</summary>
    public static string BoardRow(IEnumerable<int> cells, string note)
    {
        var sb = new StringBuilder("|");
        foreach (int c in cells)
            sb.Append(' ').Append(c == 0 ? " " : Paint(c.ToString(), ColorOf(c))).Append(" |");
        return sb.Append(' ').Append(PadRight(note, 6)).Append('|').ToString();
    }
}

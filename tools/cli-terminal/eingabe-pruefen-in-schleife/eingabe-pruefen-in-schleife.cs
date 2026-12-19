/*
Konsoleneingabe so lange wiederholen, bis sie gültig ist

Wozu:      Ein Konsolenprogramm soll bei Tippfehlern nicht abstürzen und nicht mit halb gültigen Werten
           weiterarbeiten. Kleine Lesemethoden je Eingabeart fragen so lange nach, bis der Wert passt;
           der restliche Code bekommt nur fertige Werte (int, DateOnly, bool).
Ablauf:    1. Eine allgemeine Schleife `Ask(frage, pruefer)`: Zeile lesen, trimmen, Prüfer aufrufen.
           2. Der Prüfer folgt dem TryParse-Muster von .NET: gibt bool zurück, liefert den Wert über
              `out value` und den Hinweistext über `out error`.
           3. false -> Hinweis ausgeben, erneut fragen. true -> Wert zurückgeben.
           4. Je Eingabeart eine kurze Methode, die nur ihren Prüfer übergibt.
           5. Eingabeende (ReadLine liefert null) -> Ausnahme statt Endlosschleife.
Herkunft:  eigenes Projekt (privat): src/UI/Menu.java; java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
           (aus Java übertragen)
Braucht:   .NET 8 (DateOnly ab .NET 6)
Starten:   dotnet new console -o eingabe && cp eingabe-pruefen-in-schleife.cs eingabe/Program.cs && dotnet run --project eingabe
           (mit Argument `--interaktiv` selbst tippen)
Geprüft:   nein, kein dotnet in der Prüfumgebung (Übertragung der geprüften Java-/TypeScript-Fassung)

Fallstricke:
- `Regex.IsMatch` sucht irgendwo im Text. Für "ganzer Text" `^…\z` schreiben. `$` passt in .NET auch VOR
  einem abschließenden Zeilenende, `\z` nur am echten Ende.
- `\d` passt in .NET auf alle Unicode-Ziffern (auch arabisch-indische). Für Menüziffern `[0-9]`.
- `int.Parse` wirft bei "abc". `int.TryParse` ist der vorgesehene Weg ohne Ausnahme.
- `Console.ReadLine()` gibt bei Eingabeende null zurück. Ohne Abfrage: NullReferenceException oder
  Endlosschleife.
- `DateOnly.TryParseExact` mit festem Format und InvariantCulture prüft Form UND Gültigkeit (30. Februar
  scheitert). Ohne Culture-Angabe hängt das Ergebnis von der Sprache des Rechners ab.
- Erst trimmen, dann prüfen; sonst gilt "   " als Name.
*/
using System;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;

/// <summary>Prüfer im TryParse-Stil.</summary>
delegate bool TryParser<T>(string text, out T value, out string error);

class ConsoleInput
{
    private readonly TextReader _in;
    private readonly TextWriter _out;

    // Reader/Writer hereingereicht: Console.In im Programm, StringReader im Test.
    public ConsoleInput(TextReader input, TextWriter output) { _in = input; _out = output; }

    /// <summary>Die eine Schleife.</summary>
    public T Ask<T>(string prompt, TryParser<T> parse)
    {
        while (true)
        {
            _out.Write($"{prompt}: ");
            string? line = _in.ReadLine();
            if (line is null)
                throw new EndOfStreamException($"Eingabe beendet, bevor '{prompt}' beantwortet war");
            if (parse(line.Trim(), out T value, out string error)) return value;
            _out.WriteLine($"  Fehler: {error}");
        }
    }

    // Grenzen als Parameter statt einer kopierten Methode pro Bereich.
    public int ReadChoice(string prompt, int min, int max) =>
        Ask(prompt, (string text, out int value, out string error) =>
        {
            error = "";
            // NumberStyles.None: keine Vorzeichen, keine Leerzeichen, nur Ziffern.
            if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value))
            {
                error = "bitte eine Zahl eingeben";
                return false;
            }
            if (value < min || value > max)
            {
                error = $"nur {min} bis {max}";
                return false;
            }
            return true;
        });

    public string ReadName(string prompt) =>
        Ask(prompt, (string text, out string value, out string error) =>
        {
            value = text;
            error = "2-30 Zeichen, nur Buchstaben, Leerzeichen, - und '";
            return Regex.IsMatch(text, @"^\p{L}[\p{L} '\-]{1,29}\z");
        });

    // Bleibt Text: eine PLZ "01234" darf ihre führende Null nicht verlieren.
    public string ReadDigits(string prompt, int minLength, int maxLength) =>
        Ask(prompt, (string text, out string value, out string error) =>
        {
            value = text;
            error = $"nur Ziffern, {minLength} bis {maxLength} Stellen";
            return Regex.IsMatch(text, $@"^[0-9]{{{minLength},{maxLength}}}\z");
        });

    public DateOnly ReadDate(string prompt) =>
        Ask(prompt, (string text, out DateOnly value, out string error) =>
        {
            error = "Form JJJJ-MM-TT und ein Datum, das es gibt";
            return DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                DateTimeStyles.None, out value);
        });

    public bool ReadYesNo(string prompt) =>
        Ask(prompt, (string text, out bool value, out string error) =>
        {
            error = "nur j oder n";
            switch (text.ToLowerInvariant())
            {
                case "j": case "ja": case "y": case "true": value = true; return true;
                case "n": case "nein": case "no": case "false": value = false; return true;
                default: value = false; return false;
            }
        });
}

static class Program
{
    static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--interaktiv")
        {
            var keyboard = new ConsoleInput(Console.In, Console.Out);
            int choice = keyboard.ReadChoice("Wahl (1-3)", 1, 3);
            string name = keyboard.ReadName("Name");
            Console.WriteLine($"{choice} / {name}");
            return;
        }

        // Selbsttest: jede Frage bekommt erst falsche, dann eine richtige Antwort.
        string script = string.Join('\n', "abc", "7", "2", "R2D2", "  Zoë Müller-Lüdenscheidt  ", "12a", "01234",
            "2024-2-3", "2024-02-30", "2024-02-29", "vielleicht", "J") + "\n";
        var console = new ConsoleInput(new StringReader(script), Console.Out);
        Check(console.ReadChoice("Wahl (1-3)", 1, 3) == 2, "Menüziffer");
        Check(console.ReadName("Name") == "Zoë Müller-Lüdenscheidt", "Name");
        Check(console.ReadDigits("PLZ", 4, 5) == "01234", "führende Null bleibt");
        Check(console.ReadDate("Geburtstag (JJJJ-MM-TT)") == new DateOnly(2024, 2, 29), "Datum");
        Check(console.ReadYesNo("Regeln bekannt (j/n)"), "ja/nein");
        try
        {
            console.ReadChoice("Wahl (1-3)", 1, 3);
            Check(false, "Eingabeende muss eine Ausnahme geben");
        }
        catch (EndOfStreamException) { /* erwartet */ }
        Console.WriteLine("\nDemo ok");
    }

    static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException(what);
    }
}

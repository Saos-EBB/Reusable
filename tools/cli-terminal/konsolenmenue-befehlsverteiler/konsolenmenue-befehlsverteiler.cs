/*
Textmenü mit Schleife und switch als Verteiler

Wozu:      Das Grundgerüst jedes Konsolenprogramms mit mehreren Funktionen: Menü zeigen, Wahl lesen,
           passende Methode aufrufen, wiederholen, bis "Beenden" gewählt wird.
Ablauf:    1. Schleife: Menü ausgeben, eine Zeile lesen.
           2. `switch`-Ausdruck über die Wahl: je Menüpunkt genau ein Methodenaufruf, der einen Text liefert.
           3. Der Rückgabetext wird an einer Stelle ausgegeben.
           4. Eine Wahl beendet die Schleife; unbekannte Wahl -> Hinweis und weiter.
           5. try/catch um den ganzen Befehl: ein Fehler in einem Menüpunkt beendet nicht das Programm.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Main.java, first-steps-in-java/src/BibFixed.java;
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (aus Java übertragen)
Braucht:   .NET 8 (switch-Ausdrücke ab C# 8)
Starten:   dotnet new console -o menue && cp konsolenmenue-befehlsverteiler.cs menue/Program.cs && dotnet run --project menue
           (mit Argument `--interaktiv` selbst tippen)
Geprüft:   nein, kein dotnet in der Prüfumgebung (Übertragung der geprüften Java-/TypeScript-Fassung)

Fallstricke:
- Die switch-ANWEISUNG (`case "1": …; break;`) erlaubt in C# kein stilles Durchfallen: ein Zweig mit
  Code ohne break/return ist ein Compilerfehler. Nur leere, gestapelte cases sind erlaubt.
- Der switch-AUSDRUCK (`wert switch { "1" => …, _ => … }`) hat kein break, der Auffangzweig heißt `_`.
  Fehlt er und kein Zweig passt, gibt es zur Laufzeit eine SwitchExpressionException (und beim
  Übersetzen nur eine Warnung).
- Mehrere Werte pro Zweig im Ausdruck mit `or`: `"H" or "HOCH" => …`.
- `Console.ReadLine()` gibt bei Eingabeende null zurück: wie "Beenden" behandeln.
- `int.Parse("abc")` wirft FormatException; hier fängt das Netz um den Befehl sie ab. Für erwartbare
  Tippfehler ist `int.TryParse` der bessere Weg (siehe Eintrag eingabe-pruefen-in-schleife).
- Methoden, die Text zurückgeben statt zu drucken, prüft man mit einem einfachen Vergleich.
*/
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

enum Priority { High, Normal, Low }

record TaskItem(string Title, Priority Priority);

class TaskMenu
{
    private const string Menu = "\n--- MENÜ ---\n[1] Aufgaben anzeigen\n[2] Aufgabe hinzufügen\n" +
                                "[3] Aufgabe erledigen\n[0] Beenden\nWahl: ";

    private readonly List<TaskItem> _tasks = new();
    private readonly TextReader _in;
    private readonly TextWriter _out;

    // Reader/Writer hereingereicht: Console im Programm, StringReader/StringWriter im Test.
    public TaskMenu(TextReader input, TextWriter output) { _in = input; _out = output; }

    public void Run()
    {
        while (true)
        {
            _out.Write(Menu);
            string? choice = _in.ReadLine()?.Trim();
            if (choice is null or "0")
            {
                _out.WriteLine("Tschüss.");
                return;
            }
            string result;
            try
            {
                result = Dispatch(choice);
            }
            catch (Exception e)
            {
                result = $"Fehler: {e.Message}";   // Netz um den ganzen Befehl; das Menü kommt wieder
            }
            _out.WriteLine(result);                 // die eine Ausgabestelle
        }
    }

    /// <summary>Der Verteiler als switch-Ausdruck.</summary>
    public string Dispatch(string choice) => choice switch
    {
        "1" => ListTasks(),
        "2" => AddTask(),
        "3" => CompleteTask(),
        _ => $"Ungültige Wahl: {choice}",
    };

    // ── Je Menüpunkt eine Methode, Rückgabe = Text ───────────────────────────────────────────────
    public string ListTasks() => _tasks.Count == 0
        ? "Keine Aufgaben."
        : string.Join("\n", _tasks.Select((t, i) => $"{i + 1}. {t.Title} ({Label(t.Priority)})"));

    public string AddTask()
    {
        string title = Prompt("Titel: ");
        if (title.Length == 0) return "Abgebrochen: Titel fehlt.";
        _tasks.Add(new TaskItem(title, ParsePriority(Prompt("Priorität (H/N/T): "))));
        return $"Hinzugefügt: {title}";
    }

    public string CompleteTask()
    {
        int number = int.Parse(Prompt("Nummer: "));
        if (number < 1 || number > _tasks.Count)
            throw new ArgumentOutOfRangeException(nameof(number), $"Nummer {number} gibt es nicht");
        TaskItem done = _tasks[number - 1];
        _tasks.RemoveAt(number - 1);
        return $"Erledigt: {done.Title}";
    }

    /// <summary>switch-Ausdruck für die Zuordnung Eingabe -> Enum.</summary>
    public static Priority ParsePriority(string input) => input.Trim().ToUpperInvariant() switch
    {
        "H" or "HOCH" => Priority.High,
        "T" or "TIEF" => Priority.Low,
        _ => Priority.Normal,
    };

    /// <summary>Zum Vergleich die switch-ANWEISUNG mit break.</summary>
    public static string Label(Priority priority)
    {
        string text;
        switch (priority)
        {
            case Priority.High:
                text = "hoch";
                break;                      // Pflicht: ohne break übersetzt das nicht
            case Priority.Low:
                text = "tief";
                break;
            default:
                text = "normal";
                break;
        }
        return text;
    }

    private string Prompt(string text)
    {
        _out.Write(text);
        return _in.ReadLine()?.Trim() ?? "";
    }
}

static class Program
{
    static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--interaktiv")
        {
            new TaskMenu(Console.In, Console.Out).Run();
            return;
        }
        Check(TaskMenu.ParsePriority(" h ") == Priority.High, "ParsePriority");
        Check(TaskMenu.Label(Priority.Low) == "tief", "Label");

        // Danach Eingabeende statt "0".
        string script = string.Join('\n', "1", "2", "Bericht schreiben", "h", "2", "Blumen gießen", "",
            "9", "3", "abc", "3", "7", "3", "1", "1") + "\n";
        var output = new StringWriter();
        new TaskMenu(new StringReader(script), output).Run();
        string log = output.ToString();
        Console.Write(log);
        Check(log.Contains("Keine Aufgaben."), "leere Liste");
        Check(log.Contains("Ungültige Wahl: 9"), "Auffangzweig");
        Check(log.Contains("Fehler: "), "Fehler beendet das Programm nicht");
        Check(log.Contains("Erledigt: Bericht schreiben"), "erledigen");
        Check(log.Contains("1. Blumen gießen (normal)"), "Liste danach");
        Check(log.TrimEnd().EndsWith("Tschüss."), "Beenden");
        Console.WriteLine("\nDemo ok");
    }

    static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException(what);
    }
}

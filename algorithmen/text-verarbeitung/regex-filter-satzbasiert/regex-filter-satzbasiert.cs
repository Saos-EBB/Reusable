/*
 * Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern (C#-Fassung)
 *
 * Wozu:      Einen Text ohne LLM danach bewerten, ob er eine harte Anforderung enthält (Beispiel:
 *            "mindestens 3 Jahre Berufserfahrung"). Eine Zahl allein sagt nichts ("seit 20 Jahren am
 *            Markt"); erst der Satz drumherum entscheidet. Die Wortlisten kommen aus JSON.
 * Ablauf:    1. Text klein schreiben und in Sätze zerlegen (Satzzeichen, Zeilenumbruch, Aufzählungszeichen).
 *            2. Satz mit Entschärfer ("idealerweise", "keine", ...) überspringen.
 *            3. Enthält der Satz eine harte Phrase ("mehrjährige"), ist das ein Treffer.
 *            4. Sonst: nur wenn ein Kontextwort im Satz steht, die Jahreszahl herausziehen
 *               (Bereich "3-5" zuerst, untere Zahl zählt) und mit der Schwelle vergleichen.
 *            5. Kein Satz hat getroffen -> null (im Zweifel durchlassen).
 * Herkunft:  eigenes Projekt (privat): lib/experience-regex.ts, config/experience-rules.json (TypeScript-Original)
 * Braucht:   .NET 7 oder neuer (Raw-String-Literal """ ab C# 11; System.Text.Json ist dabei).
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

// ContextWords: die Zahl zählt nur, wenn eines davon im selben Satz steht.
// HardPhrases: genügen sich selbst. Softeners: entschärfen den ganzen Satz.
public record FilterRules(int MinYears, string[] ContextWords, string[] HardPhrases, string[] Softeners);

public static class SentenceFilter
{
    // Reihenfolge ist entscheidend: der Bereich "3-5 Jahre" MUSS vor der einfachen Regel stehen, die
    // in "3-5 Jahre" sonst "5 Jahre" findet (obere statt untere Grenze).
    // [0-9] statt \d: in .NET trifft \d auch Ziffern anderer Schriften, die int.Parse dann nicht mag.
    private static readonly Regex[] YearPatterns =
    {
        new(@"([0-9]{1,2})\s*[-–]\s*[0-9]{1,2}\s*\+?\s*(?:jahr\w*|years?)"), // Gruppe 1 = untere Zahl
        new(@"([0-9]{1,2})\s*\+\s*(?:jahr\w*|years?)"),
        new(@"\b([0-9]{1,2})\s*(?:jahr\w*|years?)"),
        new(@"\b(?:mind\.?|mindestens|ab)\s*([0-9]{1,2})\b"),
    };

    // Aufzählungszeichen (" - ", " • ") trennen wie Satzenden: aus einer <li>-Liste wird beim
    // HTML-Entfernen oft EINE Zeile, und ein "idealerweise" im letzten Punkt würde sonst alles davor
    // entschärfen. Bindestrich nur MIT Leerzeichen drumherum, sonst würde "3-5 Jahre" zerrissen.
    // Wichtig bei Regex.Split: keine fangenden Gruppen im Muster, die landen sonst im Ergebnis.
    private static readonly Regex SentenceSplit = new(@"[.!?;\n]+|\s[-–•·]\s");

    public static (int Years, string Text)? ExtractYears(string sentence)
    {
        foreach (var pattern in YearPatterns)
        {
            var m = pattern.Match(sentence);
            if (m.Success) return (int.Parse(m.Groups[1].Value), m.Value);
        }
        return null;
    }

    /// <summary>Liefert die Fundstelle (zum Nachvollziehen) oder null.</summary>
    public static string? CheckRequirement(string text, FilterRules rules)
    {
        // ToLowerInvariant: unabhängig von der Systemsprache (türkisches I).
        foreach (var raw in SentenceSplit.Split(text.ToLowerInvariant()))
        {
            var sentence = raw.Trim();
            if (sentence.Length == 0) continue;
            // Entschärfer gilt für den ganzen Satz und kommt zuerst: lieber einen Treffer verpassen
            // als fälschlich aussortieren. Ordinal: Contains ohne Angabe vergleicht kulturabhängig.
            if (rules.Softeners.Any(s => sentence.Contains(s, StringComparison.Ordinal))) continue;

            var phrase = rules.HardPhrases.FirstOrDefault(p => sentence.Contains(p, StringComparison.Ordinal));
            if (phrase is not null) return phrase;

            if (rules.ContextWords.Any(w => sentence.Contains(w, StringComparison.Ordinal)))
            {
                var found = ExtractYears(sentence);
                if (found is { } f && f.Years >= rules.MinYears) return f.Text;
            }
        }
        return null;
    }
}

public static class Program
{
    // Im Projekt eine eigene JSON-Datei. Alles klein geschrieben, weil gegen klein geschriebenen Text verglichen wird.
    private const string RulesJson = """
        {
          "minYears": 3,
          "contextWords": ["erfahrung", "experience"],
          "hardPhrases": ["mehrjährige", "langjährige", "proven experience"],
          "softeners": ["von vorteil", "wünschenswert", "idealerweise", "nice to have",
                        "keine", "ohne", "nicht erforderlich", "erste erfahrung"]
        }
        """;

    public static void Main()
    {
        // PropertyNameCaseInsensitive: JSON schreibt "minYears", der record heißt MinYears.
        var rules = JsonSerializer.Deserialize<FilterRules>(RulesJson,
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new Exception("Regeln sind leer");

        Expect(rules, "Du bringst mindestens 3 Jahre Berufserfahrung mit.", "3 jahre");
        Expect(rules, "Wir sind seit 20 Jahren am Markt. Erfahrung mit Java hilft.", null);
        Expect(rules, "Idealerweise 5 Jahre Erfahrung.", null);
        Expect(rules, "Keine Berufserfahrung nötig, 3 Jahre Erfahrung sind kein Muss.", null);
        Expect(rules, "2-4 Jahre Erfahrung", null); // die untere Zahl (2) zählt, nicht die 4
        Expect(rules, "3-5 Jahre Erfahrung", "3-5 jahre");
        Expect(rules, "Erfahrung: 5+ years", "5+ years");
        Expect(rules, "Mehrjährige Praxis im Vertrieb", "mehrjährige");
        Expect(rules, "Erfahrung im Team ab 2020 aufgebaut", null); // Jahreszahl ist keine Dauer
        Expect(rules, "Langjährige Erfahrung in Java - idealerweise Kenntnisse in Kotlin", "langjährige");
        Console.WriteLine("ok");
    }

    private static void Expect(FilterRules rules, string text, string? expected)
    {
        var actual = SentenceFilter.CheckRequirement(text, rules);
        if (actual != expected) throw new Exception($"{text}: erwartet {expected ?? "null"}, bekommen {actual ?? "null"}");
    }
}

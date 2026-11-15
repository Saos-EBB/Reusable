/*
 * Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung (C#-Fassung)
 *
 * Wozu:      Eine Wortliste (unerwünschte Wörter in Chat, Profiltext, Nickname) lässt sich mit "m1st",
 *            "m!st" oder "m i s t" trivial umgehen. Vor dem Abgleich wird der Text deshalb normalisiert.
 *            Gedacht zum MARKIEREN für die Moderation, nicht zum harten Blockieren (Fehlalarme möglich).
 * Ablauf:    1. Wortliste beim Start aufbauen: feste Liste plus eigene Wörter aus der Datenbank
 *               (Ladefehler abfangen, der Dienst startet trotzdem).
 *            2. Leetspeak zurückübersetzen: 0->o, 1->i, 3->e, 4->a, 5->s, @->a, $->s ...
 *            3. Sperrschrift zusammenziehen: ab drei Einzelzeichen, getrennt durch Leerzeichen/Punkt/Strich.
 *            4. Text in Wörter zerlegen und GANZE Wörter gegen die Liste prüfen.
 *            5. Original UND Normalform prüfen; das erste gefundene Wort zurückgeben.
 * Herkunft:  XXX: src/modules/core/moderation/profanity.service.ts (TypeScript-Original, mit leo-profanity)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

public class WordFilter
{
    private static readonly Dictionary<string, string> Leet = new()
    {
        ["0"] = "o", ["1"] = "i", ["3"] = "e", ["4"] = "a", ["5"] = "s", ["6"] = "b", ["7"] = "t",
        ["8"] = "b", ["9"] = "g", ["@"] = "a", ["$"] = "s", ["!"] = "i",
    };
    // Das "!" nur übersetzen, wenn direkt danach ein Buchstabe/eine Ziffer kommt ("m!st"). Sonst würde
    // aus "m1st!" am Satzende "misti" und rutschte durch.
    private static readonly Regex LeetRe = new(@"[013456789@$]|!(?=[\p{L}\p{N}])", RegexOptions.Compiled);
    // Sperrschrift: ein Einzelzeichen, dann mindestens ZWEI weitere mit Trennern dazwischen.
    // (?<!\S)/(?!\S): davor und danach Leerraum oder Textrand, sonst würde mitten in Wörtern angesetzt.
    // {2,}: erst ab drei Zeichen, sonst verkleben zwei normale Einbuchstaben-Wörter.
    private static readonly Regex SpacedRe = new(@"(?<!\S)\S(?:[.\-_* ]+\S){2,}(?!\S)", RegexOptions.Compiled);
    private static readonly Regex SeparatorsRe = new(@"[.\-_* ]+", RegexOptions.Compiled);
    private static readonly Regex NonWordRe = new(@"[^\p{L}\p{N}]+", RegexOptions.Compiled);

    // OrdinalIgnoreCase im Set spart das Kleinschreiben bei jedem Vergleich.
    private readonly HashSet<string> _words = new(StringComparer.OrdinalIgnoreCase);

    public WordFilter(IEnumerable<string> staticWords) => Add(staticWords);

    public void Add(IEnumerable<string> words)
    {
        foreach (var w in words) _words.Add(w.Trim());
    }

    // Eigene Wörter (z. B. aus der Datenbank) nachladen. Fehlt die Tabelle noch, startet der Dienst
    // mit der festen Liste statt gar nicht; der Fehler wird gemeldet, nicht verschluckt.
    public bool LoadCustomWords(Func<IEnumerable<string>> loader)
    {
        try
        {
            Add(loader());
            return true;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"Eigene Wörter nicht geladen, weiter mit fester Liste: {e.Message}");
            return false;
        }
    }

    public static string Normalize(string text)
    {
        var unleeted = LeetRe.Replace(text, m => Leet[m.Value]);
        return SpacedRe.Replace(unleeted, m => SeparatorsRe.Replace(m.Value, ""));
    }

    // Ganze Wörter vergleichen, keine Teilstrings: sonst schlägt "mist" in "Optimist" an.
    private string? FindInWords(string text)
    {
        foreach (var token in NonWordRe.Split(text))
        {
            // TryGetValue liefert den Eintrag so, wie er in der Liste steht (klein geschrieben).
            if (_words.TryGetValue(token, out var listed)) return listed;
        }
        return null;
    }

    // BEIDE Fassungen prüfen: die Normalform fängt Verschleierung, das Original fängt Listeneinträge
    // mit Ziffern ("bl0ed") und alles, was die Normalisierung kaputt machen würde.
    public string? Find(string text) => FindInWords(text) ?? FindInWords(Normalize(text));
}

public static class Program
{
    public static void Main()
    {
        var filter = new WordFilter(new[] { "mist", "doof", "bl0ed" }); // harmlose Platzhalter

        Expect(WordFilter.Normalize("ich b i n da"), "ich bin da");
        Expect(WordFilter.Normalize("a b"), "a b");
        Expect(WordFilter.Normalize("m.1.s-t"), "mist");

        Expect(filter.Find("So ein Mist"), "mist");
        Expect(filter.Find("so ein m1st"), "mist");
        Expect(filter.Find("so ein m!st"), "mist");
        Expect(filter.Find("M1st!"), "mist");
        Expect(filter.Find("du bist d 0 0 f"), "doof");
        Expect(filter.Find("total bl0ed"), "bl0ed");
        Expect(filter.Find("Ich bin Optimist"), null);
        Expect(filter.Find("Treffen um 15 Uhr!"), null);

        var loaded = filter.LoadCustomWords(() => throw new InvalidOperationException("relation \"custom_words\" does not exist"));
        if (loaded) throw new Exception("Ladefehler hätte false liefern müssen");
        Expect(filter.Find("mist"), "mist"); // läuft weiter
        filter.LoadCustomWords(() => new[] { "quatsch " });
        Expect(filter.Find("so ein qu4t5ch"), "quatsch");
        Console.WriteLine("ok");
    }

    private static void Expect(string? actual, string? expected)
    {
        if (actual != expected) throw new Exception($"erwartet {expected ?? "null"}, bekommen {actual ?? "null"}");
    }
}

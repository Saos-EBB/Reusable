/*
 * Nachschlagen in beide Richtungen mit zwei HashMaps
 *
 * Wozu:      Eine Map findet nur vom Schlüssel zum Wert schnell. Soll auch die Gegenrichtung in
 *            O(1) gehen (Wörterbuch Deutsch <-> Englisch, ID <-> Name, Kürzel <-> Langform), führt
 *            man eine zweite Map mit vertauschten Rollen.
 * Ablauf:    1. Einfügen: Paar in beide Maps eintragen ("über Kreuz"). Vorher alte Paare entfernen,
 *               an denen eines der beiden Wörter schon beteiligt ist.
 *            2. Suchen: erst in der einen, dann in der anderen Map nachsehen.
 *            3. Löschen: erst den Gegenwert holen, dann beide Einträge entfernen.
 *            Regel: Jede Schreiboperation fasst immer BEIDE Maps an, sonst laufen sie auseinander.
 * Herkunft:  java-learning: first-steps-in-java/src/Wörterbuch.java, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp bidirektionale-map.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

public sealed class BidirectionalDictionary
{
    // StringComparer.OrdinalIgnoreCase macht das Dictionary selbst unempfindlich für Groß- und
    // Kleinschreibung: kein eigenes ToUpper() vor jedem Zugriff nötig, das man einmal vergisst.
    // Privat: nur die Methoden dieser Klasse schreiben. Sonst könnte jemand nur eines ändern.
    private readonly Dictionary<string, string> _germanToEnglish = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, string> _englishToGerman = new(StringComparer.OrdinalIgnoreCase);

    public int Count => _germanToEnglish.Count;

    public void Add(string german, string english)
    {
        german = german.Trim();
        english = english.Trim();
        // Erst aufräumen: Hat eines der Wörter schon einen Partner, muss dessen Gegeneintrag weg.
        // Sonst bliebe nach Add("Haus","house") und Add("Haus","home") in der Rückrichtung
        // "house" -> "Haus" stehen, obwohl "Haus" jetzt "home" heißt.
        // Richtungsgenau aufräumen: nur das Paar mit diesem DEUTSCHEN und das mit diesem
        // ENGLISCHEN Wort. Remove(english) wäre falsch: es würde auch ein deutsches Wort
        // gleicher Schreibweise löschen ("Gift" beim Eintragen von "Geschenk" -> "gift").
        RemovePair(_germanToEnglish, _englishToGerman, german);
        RemovePair(_englishToGerman, _germanToEnglish, english);
        // Indexer statt Add(): Add wirft bei vorhandenem Schlüssel, der Indexer überschreibt.
        _germanToEnglish[german] = english;
        _englishToGerman[english] = german;
    }

    /// <summary>
    /// Sucht in beiden Richtungen. Das Try-Muster (bool + out) statt eines Platzhalter-Strings
    /// wie "Nope": ein Platzhalter ist von einer echten Übersetzung nicht zu unterscheiden.
    /// Steht ein Wort in beiden Sprachen (deutsch "Gift" und englisch "gift"), gewinnt die
    /// Richtung Deutsch -> Englisch.
    /// </summary>
    public bool TryTranslate(string word, out string translation)
    {
        word = word.Trim();
        // TryGetValue: ein Zugriff statt ContainsKey + Indexer (zwei Zugriffe).
        return _germanToEnglish.TryGetValue(word, out translation!)
            || _englishToGerman.TryGetValue(word, out translation!);
    }

    /// <summary>Entfernt das Wort samt Partner aus beiden Dictionaries. Liefert, ob es etwas zu entfernen gab.</summary>
    public bool Remove(string word)
    {
        word = word.Trim();
        // "|" statt "||": beide Seiten sollen immer ausgeführt werden, "||" würde nach dem
        // ersten Treffer aufhören.
        return RemovePair(_germanToEnglish, _englishToGerman, word)
             | RemovePair(_englishToGerman, _germanToEnglish, word);
    }

    /// <summary>Entfernt den Eintrag aus "forward" und seinen Gegeneintrag aus "backward".</summary>
    private static bool RemovePair(Dictionary<string, string> forward, Dictionary<string, string> backward, string word)
    {
        // Remove mit out-Parameter entfernt und liefert den Wert: genau der Schlüssel für das
        // andere Dictionary. So kann die Reihenfolge "erst holen, dann löschen" nicht schiefgehen.
        if (!forward.Remove(word, out string? partner)) return false;
        backward.Remove(partner);
        return true;
    }

    /// <summary>Die Zusicherung der Klasse: beide Dictionaries beschreiben dieselben Paare.</summary>
    public bool IsConsistent() =>
        _germanToEnglish.Count == _englishToGerman.Count
        && _germanToEnglish.All(pair =>
            _englishToGerman.TryGetValue(pair.Value, out string? german)
            && string.Equals(german, pair.Key, StringComparison.OrdinalIgnoreCase));
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        var dictionary = new BidirectionalDictionary();
        dictionary.Add("Haus", "house");
        dictionary.Add("Baum", "tree");

        Check(dictionary.TryTranslate("haus", out string english) && english == "house", "Deutsch -> Englisch");
        Check(dictionary.TryTranslate("TREE", out string german) && german == "Baum", "Englisch -> Deutsch");
        Check(!dictionary.TryTranslate("Katze", out _), "unbekannt");

        // Zweite Übersetzung für dasselbe Wort ersetzt die erste, in BEIDEN Richtungen.
        dictionary.Add("Haus", "home");
        Check(dictionary.TryTranslate("Haus", out english) && english == "home", "neue Übersetzung");
        Check(!dictionary.TryTranslate("house", out _), "kein verwaister Rückeintrag");
        Check(dictionary.Count == 2 && dictionary.IsConsistent(), "Dictionaries stimmen überein");

        // Löschen über die englische Seite entfernt auch die deutsche.
        Check(dictionary.Remove("tree"), "gelöscht");
        Check(!dictionary.TryTranslate("Baum", out _) && !dictionary.Remove("tree"), "beide Richtungen weg");

        // Gleiches Wort in beiden Sprachen: Deutsch -> Englisch hat Vorrang.
        dictionary.Add("Gift", "poison");
        dictionary.Add("Geschenk", "gift");
        Check(dictionary.TryTranslate("gift", out english) && english == "poison", "Vorrang der deutschen Seite");
        Check(dictionary.IsConsistent(), "weiterhin konsistent");
        Console.WriteLine("ok");
    }
}

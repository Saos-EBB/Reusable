/*
 * Zufallszahlen ohne Wiederholung ziehen
 *
 * Wozu:      Lottozahlen, Bingo-Karten, "zwei verschiedene Angriffe": Zufallswerte aus einem Bereich,
 *            von denen keiner doppelt vorkommen darf.
 * Ablauf:    Variante A, neu ziehen bis es passt (DrawUnique):
 *            1. Zahl im Bereich würfeln.
 *            2. Steht sie schon in der Merkliste (HashSet), verwerfen und noch einmal würfeln.
 *            3. Sonst übernehmen und merken, bis genug Zahlen beisammen sind.
 *            Variante B, mischen (DrawByShuffle): den Bereich teilweise mischen (Fisher-Yates), die
 *            ersten n nehmen.
 *            Darauf aufgebaut: Bingo-Karte (je Spalte ein eigener Zahlenbereich, Mitte frei) und
 *            "irgendein Index außer diesem" (IndexExcept, ganz ohne Wiederholen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (createNumbers),
 *            first-steps-in-java/src/Bingo.java (createCard, verifyCard); eigenes Projekt (privat): src/Logik/GameEngine.java
 *            (rollIdxExcept); dort Java
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 *
 * Fallstricke:
 * - new Random(0) ist ein fester Startwert: jede Ziehung ist gleich. Gut für Tests, falsch im Betrieb.
 *   Deshalb kommt der Generator als Parameter herein: der Test gibt einen mit Seed, der Betrieb
 *   Random.Shared (oder RandomNumberGenerator.GetInt32, wenn es um Geld geht).
 * - Random.Next(a, b) schließt b AUS. Für 1 … 45 also Next(1, 46).
 * - Mehr Zahlen verlangen als der Bereich hergibt, endet in einer Endlosschleife. Vorher prüfen.
 * - Die Merkliste als List macht jede Prüfung O(n) (Contains läuft die Liste ab). HashSet ist O(1),
 *   und Add() sagt gleich, ob die Zahl neu war.
 * - Variante A wird langsam, wenn fast der ganze Bereich gezogen wird. Dann Variante B nehmen.
 * - OrderBy(_ => rng.Next()) als Mischen ist verbreitet, sortiert aber unnötig (O(n log n)). Ab .NET 8
 *   gibt es Random.Shuffle; davor Fisher-Yates wie unten.
 */

using System;
using System.Collections.Generic;
using System.Linq;

public static class UniqueRandomDraw
{
    private static void RequirePossible(int count, int span)
    {
        if (count < 0 || count > span)
            throw new ArgumentOutOfRangeException(nameof(count), $"{count} verschiedene Zahlen aus {span} gibt es nicht");
    }

    /// <summary>Variante A: count verschiedene Zahlen aus min … max (beide inklusive), in der Reihenfolge der Ziehung.</summary>
    public static List<int> DrawUnique(int count, int min, int max, Random rng)
    {
        RequirePossible(count, max - min + 1);
        var seen = new HashSet<int>();
        var numbers = new List<int>(count);
        while (numbers.Count < count)
        {
            int candidate = rng.Next(min, max + 1);
            if (seen.Add(candidate)) numbers.Add(candidate); // Add gibt false zurück, wenn schon vorhanden
        }
        return numbers;
    }

    /// <summary>Variante B: nur die ersten count Plätze fertig mischen. Kein Wiederholen, dafür Speicher für den ganzen Bereich.</summary>
    public static List<int> DrawByShuffle(int count, int min, int max, Random rng)
    {
        int span = max - min + 1;
        RequirePossible(count, span);
        int[] all = Enumerable.Range(min, span).ToArray();
        for (int i = 0; i < count; i++)
        {
            // Platz i tauscht mit einem zufälligen Platz von i bis zum Ende (i selbst eingeschlossen, sonst unfair).
            int j = rng.Next(i, span);
            (all[i], all[j]) = (all[j], all[i]);
        }
        return all.Take(count).ToList();
    }

    /// <summary>
    /// Bingo-Karte 5 x 5, card[spalte][zeile]. Spalte B hat 1-15, I 16-30, N 31-45, G 46-60, O 61-75, die
    /// Mitte ist das Freifeld 0. Weil sich die Bereiche der Spalten nicht überschneiden, genügt es, je
    /// Spalte ohne Wiederholung zu ziehen.
    /// </summary>
    public static List<List<int>> BingoCard(Random rng)
    {
        var card = Enumerable.Range(0, 5).Select(col => DrawUnique(5, col * 15 + 1, col * 15 + 15, rng)).ToList();
        card[2][2] = 0;
        return card;
    }

    /// <summary>
    /// Irgendein Index aus 0 … size-1 außer forbidden. Naheliegend wäre "würfeln, bis etwas anderes kommt";
    /// das hängt aber für immer, wenn es nur einen Index gibt. Ohne Schleife: aus size-1 Möglichkeiten
    /// ziehen und alles ab der verbotenen Stelle um eins nach oben schieben.
    /// </summary>
    public static int IndexExcept(int forbidden, int size, Random rng)
    {
        if (size < 2) throw new ArgumentOutOfRangeException(nameof(size), "neben dem verbotenen Index gibt es keinen anderen");
        int index = rng.Next(size - 1);
        return index >= forbidden ? index + 1 : index;
    }

    // --- Demo ---
    public static void Main()
    {
        // 6 aus 45. Sortiert wird erst hier: das ist Sache der Anzeige, nicht der Ziehung.
        List<int> lotto = DrawUnique(6, 1, 45, new Random(0)).OrderBy(n => n).ToList();
        Console.WriteLine("6 aus 45 (Seed 0): " + string.Join(" ", lotto));
        Check(lotto.Count == 6 && lotto.Distinct().Count() == 6, "sechs verschiedene Zahlen");
        Check(lotto.All(n => n >= 1 && n <= 45), "alle im Bereich 1-45");
        Check(DrawUnique(6, 1, 45, new Random(0)).OrderBy(n => n).SequenceEqual(lotto), "gleicher Seed, gleiche Ziehung");

        // Ganzer Bereich: beide Varianten liefern jede Zahl genau einmal.
        Check(DrawUnique(45, 1, 45, new Random(1)).Distinct().Count() == 45, "Variante A schafft den ganzen Bereich");
        List<int> shuffled = DrawByShuffle(6, 1, 45, new Random(2));
        Check(shuffled.Count == 6 && shuffled.Distinct().Count() == 6 && shuffled.All(n => n >= 1 && n <= 45), "Variante B zieht ohne Wiederholung");
        Check(DrawByShuffle(45, 1, 45, new Random(2)).Distinct().Count() == 45, "Variante B schafft den ganzen Bereich");

        bool threw = false;
        try { DrawUnique(46, 1, 45, Random.Shared); } catch (ArgumentOutOfRangeException) { threw = true; }
        Check(threw, "zu viele Zahlen verlangt: Fehler statt Endlosschleife");

        List<List<int>> card = BingoCard(new Random(3));
        Console.WriteLine($"Bingo-Spalte B: {string.Join(" ", card[0])}, Spalte N: {string.Join(" ", card[2])}");
        var onCard = new HashSet<int>();
        for (int col = 0; col < 5; col++)
        for (int row = 0; row < 5; row++)
        {
            int n = card[col][row];
            if (col == 2 && row == 2) { Check(n == 0, "Mitte ist das Freifeld"); continue; }
            Check(n >= col * 15 + 1 && n <= col * 15 + 15, "Zahl liegt im Bereich ihrer Spalte");
            Check(onCard.Add(n), "keine Zahl doppelt auf der Karte");
        }
        Check(onCard.Count == 24, "24 Zahlen und ein Freifeld");

        var rng = new Random(4);
        var hit = new HashSet<int>();
        for (int i = 0; i < 1000; i++) hit.Add(IndexExcept(2, 5, rng));
        Check(hit.SetEquals(new[] { 0, 1, 3, 4 }), "jeder Index außer dem verbotenen kommt vor");
        Check(IndexExcept(0, 2, rng) == 1 && IndexExcept(1, 2, rng) == 0, "bei zwei Möglichkeiten bleibt genau eine");
        Console.WriteLine("ok");
    }

    // Debug.Assert verschwindet im Release-Build, deshalb eine eigene Prüfung.
    private static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException($"Prüfung fehlgeschlagen: {what}");
    }
}

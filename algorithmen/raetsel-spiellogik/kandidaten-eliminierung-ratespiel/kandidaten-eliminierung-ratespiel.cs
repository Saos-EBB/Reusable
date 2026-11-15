/*
 * Suchraum einschränken über Abstands-Rückmeldung (Zahlenraten)
 *
 * Wozu:      Gesucht ist eine geheime Zahl von 0 bis 100. Auf einen Tipp gibt es nur die Auskunft,
 *            wie weit er daneben liegt (1-3, 4-10, 11-20 oder mehr als 20), nicht in welche
 *            Richtung. Trotzdem lässt sich daraus ableiten, welche Zahlen noch möglich sind.
 *            Dasselbe Prinzip steckt in jedem Löser, der mit unscharfen Hinweisen arbeitet:
 *            Kandidatenliste führen und nach jedem Hinweis alles streichen, was nicht dazu passt.
 * Ablauf:    1. Alle Zahlen sind Kandidaten.
 *            2. Tipp wählen: der erste Kandidat ab der Mitte zwischen kleinstem und größtem.
 *            3. Rückmeldung in einen Abstandsbereich [min, max] übersetzen.
 *            4. Streichen: was näher als min am Tipp liegt (innerer Ring) und was weiter als max
 *               entfernt ist (alles außerhalb des äußeren Rings).
 *            5. Wiederholen, bis der Abstand 0 ist.
 * Herkunft:  java-learning: first-steps-in-java/src/ZahlenRatenV2.java, dort Java
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp kandidaten-eliminierung-ratespiel.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>Abstandsbereich, den eine Rückmeldung zulässt.</summary>
public readonly record struct Band(int Min, int Max)
{
    public bool IsHit => Max == 0;
}

public static class CandidateElimination
{
    public const int MaxNumber = 100;

    /// <summary>Die Auskunft des Spielleiters: nur die Abstandsklasse, keine Richtung.</summary>
    public static Band Feedback(int guess, int secret) => Math.Abs(guess - secret) switch
    {
        0 => new Band(0, 0),
        <= 3 => new Band(1, 3),
        <= 10 => new Band(4, 10),
        <= 20 => new Band(11, 20),
        _ => new Band(21, MaxNumber),
    };

    public static List<int> AllCandidates() => Enumerable.Range(0, MaxNumber + 1).ToList();

    /// <summary>
    /// Streicht in einem Durchgang beide Bereiche: zu nah am Tipp und zu weit weg. Übrig bleiben
    /// zwei Streifen links und rechts vom Tipp. Der Tipp selbst fällt immer heraus (Abstand 0 &lt; Min).
    /// RemoveAll mit Bedingung statt Schleifen über Zahlenbereiche: kein Begrenzen auf 0..100 nötig,
    /// und die Verwechslung Remove(wert) / RemoveAt(index) kann nicht passieren.
    /// </summary>
    public static void Eliminate(List<int> candidates, int guess, Band band) =>
        candidates.RemoveAll(c =>
        {
            int gap = Math.Abs(c - guess);
            return gap < band.Min || gap > band.Max;
        });

    /// <summary>
    /// Die Mitte zwischen kleinstem und größtem Kandidaten halbiert den Suchraum am ehesten. Die
    /// Liste hat aber Lücken, die rechnerische Mitte ist oft gar kein Kandidat mehr. Deshalb den
    /// ersten Kandidaten ab der Mitte nehmen (Liste ist aufsteigend sortiert).
    /// </summary>
    public static int NextGuess(List<int> candidates)
    {
        // Kann bei ehrlichen Rückmeldungen nicht passieren, bei widersprüchlichen schon.
        if (candidates.Count == 0)
            throw new InvalidOperationException("keine Kandidaten mehr: Rückmeldungen widersprechen sich");
        int middle = (candidates[0] + candidates[^1]) / 2;
        // First ohne OrDefault: middle <= größter Kandidat, es gibt also immer einen Treffer.
        // FirstOrDefault würde bei int sonst still 0 liefern.
        return candidates.First(c => c >= middle);
    }

    /// <summary>Lässt den Computer allein raten und liefert die Zahl der Versuche.</summary>
    public static int Solve(int secret)
    {
        List<int> candidates = AllCandidates();
        for (int round = 1; ; round++)
        {
            int guess = NextGuess(candidates);
            Band band = Feedback(guess, secret);
            if (band.IsHit) return round;
            Eliminate(candidates, guess, band);
        }
    }
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        // Tipp 50, Auskunft "4 bis 10 entfernt": es bleiben 40..46 und 54..60.
        List<int> candidates = CandidateElimination.AllCandidates();
        CandidateElimination.Eliminate(candidates, 50, new Band(4, 10));
        Check(candidates.SequenceEqual(Enumerable.Range(40, 7).Concat(Enumerable.Range(54, 7))), "zwei Streifen");
        // Die rechnerische Mitte (40 + 60) / 2 = 50 ist gestrichen; nächster Kandidat darüber ist 54.
        Check(CandidateElimination.NextGuess(candidates) == 54, "Mitte in der Lücke");

        // Am Rand gibt es nur einen Streifen: Tipp 2, "11 bis 20 entfernt" -> 13..22.
        candidates = CandidateElimination.AllCandidates();
        CandidateElimination.Eliminate(candidates, 2, new Band(11, 20));
        Check(candidates.SequenceEqual(Enumerable.Range(13, 10)), "Rand");

        int worst = Enumerable.Range(0, CandidateElimination.MaxNumber + 1).Max(CandidateElimination.Solve);
        Console.WriteLine($"jede Zahl gefunden, höchstens {worst} Versuche");
        Check(worst <= 9, "Suchraum schrumpft schnell"); // statt bis zu 101 Versuchen beim Durchzählen
        Console.WriteLine("ok");
    }
}

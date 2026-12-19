/*
 * Gewichteter Ablaufplan: Smooth Weighted Round-Robin (C#-Fassung)
 *
 * Wozu:      Mehrere Ziele (Endpunkte im Lasttest, Server, Job-Arten) sollen in festen Anteilen
 *            drankommen, z. B. 70/20/10, aber gleichmäßig verstreut statt in Blöcken und ohne Zufall.
 * Ablauf:    1. Gewichte je Ziel bestimmen (je Key oder je Gruppe, Gruppenanteil gleich aufgeteilt).
 *            2. Ziele mit Gewicht 0 entfernen. Sind alle Gewichte gleich: einfaches Reihum, fertig.
 *            3. Sonst pro Slot: zu JEDEM Zähler sein Gewicht addieren, das Ziel mit dem größten Zähler
 *               gewinnt den Slot, sein Zähler wird um die GewichtsSUMME verringert.
 *            4. Den Plan (Feld von Indizes) zyklisch abarbeiten.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/endpoints.cpp (apply_weights, build_schedule; C++-Original)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

// Sendable = false z. B. wenn ein Platzhalter im Pfad nicht gefüllt werden kann.
public record Endpoint(string Key, string Group, bool Sendable = true);

// ByKey gilt genau für diesen Endpunkt, ByGroup wird auf die Endpunkte der Gruppe aufgeteilt,
// Rest gilt für Gruppen ohne eigene Zeile (0 = fällt weg).
public record WeightRules(Dictionary<string, long> ByKey, Dictionary<string, long> ByGroup, long Rest = 0);

public static class Scheduler
{
    // Die Summe aller Zähler ist nach jedem Slot wieder 0. Wer gerade dran war, fällt weit zurück; ein
    // schweres Ziel holt schneller wieder auf. Ganze Zahlen als Gewichte: mit double sammeln sich über
    // tausende Slots Rundungsreste.
    public static int[] BuildSchedule(IReadOnlyList<long> weights, int length)
    {
        if (weights.Count == 0) return Array.Empty<int>();
        // Abkürzung: Alle gleich schwer heißt schlichtes Reihum, ein Durchgang genügt als Plan.
        if (weights.All(w => w == weights[0])) return Enumerable.Range(0, weights.Count).ToArray();

        var total = weights.Sum();
        var current = new long[weights.Count];
        var schedule = new int[length];
        for (var slot = 0; slot < length; slot++)
        {
            var best = 0;
            for (var i = 0; i < weights.Count; i++)
            {
                current[i] += weights[i];
                // Striktes ">": bei Gleichstand gewinnt der kleinere Index, der Plan ist damit eindeutig.
                if (current[i] > current[best]) best = i;
            }
            current[best] -= total;
            schedule[slot] = best;
        }
        return schedule;
    }

    // Liste von Paaren statt Dictionary: die Reihenfolge der Endpunkte muss erhalten bleiben,
    // und Dictionary garantiert keine.
    public static List<(string Key, long Weight)> ResolveWeights(IEnumerable<Endpoint> endpoints, WeightRules rules)
    {
        // Nicht sendbare ZUERST entfernen: nur so geht ihr Gruppenanteil an die übrigen der Gruppe.
        var usable = endpoints.Where(ep => ep.Sendable).ToList();

        // Nur Mitglieder OHNE eigenen Key-Anteil teilen sich den Gruppenanteil.
        var groupSize = usable.Where(ep => !rules.ByKey.ContainsKey(ep.Key))
            .GroupBy(ep => ep.Group)
            .ToDictionary(g => g.Key, g => g.Count());

        return usable
            .Select(ep => (ep.Key, Weight: rules.ByKey.TryGetValue(ep.Key, out var own)
                ? own
                // Ganzzahlige Division; Gewichte fein genug wählen (z. B. Promille).
                : rules.ByGroup.GetValueOrDefault(ep.Group, rules.Rest) / groupSize[ep.Group]))
            .Where(ep => ep.Weight > 0)
            .ToList();
    }
}

public static class Program
{
    public static void Main()
    {
        // Das klassische Beispiel 5:1:1. Geblockt wäre es "aaaaabc".
        var pattern = string.Concat(Scheduler.BuildSchedule(new long[] { 5, 1, 1 }, 7).Select(i => "abc"[i]));
        Console.WriteLine(pattern);
        Check(pattern == "aabacaa");
        Check(Scheduler.BuildSchedule(new long[] { 3, 3, 3 }, 10_000).SequenceEqual(new[] { 0, 1, 2 }));
        Check(Scheduler.BuildSchedule(Array.Empty<long>(), 10).Length == 0);

        // Anteile stimmen exakt, wenn die Planlänge ein Vielfaches der Gewichtssumme ist.
        var schedule = Scheduler.BuildSchedule(new long[] { 70, 20, 10 }, 10_000);
        Check(schedule.Count(i => i == 0) == 7000 && schedule.Count(i => i == 1) == 2000 && schedule.Count(i => i == 2) == 1000);
        for (var s = 1; s < schedule.Length; s++) Check(!(schedule[s] == 2 && schedule[s - 1] == 2)); // kein Block

        var weights = Scheduler.ResolveWeights(
            new[]
            {
                new Endpoint("chat_list", "chat"), new Endpoint("chat_read", "chat"), new Endpoint("chat_send", "chat"),
                new Endpoint("chat_export", "chat", Sendable: false), new Endpoint("profile_view", "profile"),
                new Endpoint("admin_stats", "admin"),
            },
            new WeightRules(
                new Dictionary<string, long> { ["chat_send"] = 200 },
                new Dictionary<string, long> { ["chat"] = 300, ["profile"] = 500 })); // Promille
        var summary = string.Join(" ", weights.Select(w => $"{w.Key}={w.Weight}"));
        Console.WriteLine(summary);
        Check(summary == "chat_list=150 chat_read=150 chat_send=200 profile_view=500");

        // Benutzung: Plan einmal bauen, dann zyklisch lesen. Für mehrere Threads den Zähler mit
        // Interlocked.Increment hochzählen.
        var plan = Scheduler.BuildSchedule(weights.Select(w => w.Weight).ToList(), 1000);
        var firstTen = Enumerable.Range(0, 10).Select(n => weights[plan[n % plan.Length]].Key).ToList();
        Check(firstTen.Count(k => k == "profile_view") == 5);
        Console.WriteLine("ok");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

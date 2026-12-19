/*
 * Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (C#-Fassung)
 *
 * Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht, Abschlussbericht,
 *            Nachauswertung). Damit alle dieselben Zahlen zeigen, gibt es EINE festgelegte Rechenregel,
 *            die in jeder Sprache genau so umgesetzt wird.
 * Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
 *               (5xx und 0 = keine Verbindung/Timeout).
 *            2. Dauern aufsteigend sortieren.
 *            3. Perzentil p: Element bei Index n * p / 100 (ganzzahlig), geklemmt auf n - 1. Leere Liste -> 0.
 *            4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
 *            5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/aggregator.js, engine/cpp/src/summary.cpp, engine/login-capacity.sh
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

// Ein gemessener Request. Status 0 = keine Antwort (curl schreibt dafür "000").
public record Sample(int Status, long DurationMs);

public enum StatusClass { Success, Rejected, Error }

public record Summary(int N, int Ok, int Rejected, int Errors, double ErrorRate, long Avg, long P50, long P95, long Max);

public static class LoadTestStats
{
    // 4xx ist bei einem Lasttest eine richtige Antwort eines gesunden Servers und kein Fehler.
    public static StatusClass ClassifyStatus(int status) => status switch
    {
        >= 200 and < 300 => StatusClass.Success,
        >= 400 and < 500 => StatusClass.Rejected,
        _ => StatusClass.Error,
    };

    // Ganzzahlig rechnen (n * 95 / 100), nicht (int)(n * 0.95): Gleitkomma liegt bei manchen
    // Prozentwerten knapp daneben (100 * 0.57 = 56.99999999999999).
    public static long Percentile(IReadOnlyList<long> sorted, int percent) =>
        sorted.Count == 0 ? 0 : sorted[Math.Min(sorted.Count - 1, sorted.Count * percent / 100)];

    public static Summary Summarize(IReadOnlyCollection<Sample> samples)
    {
        var n = samples.Count;
        if (n == 0) return new Summary(0, 0, 0, 0, 0, 0, 0, 0, 0); // keine Division durch 0

        var counts = samples.GroupBy(s => ClassifyStatus(s.Status)).ToDictionary(g => g.Key, g => g.Count());
        var durations = samples.Select(s => s.DurationMs).OrderBy(d => d).ToList();
        var sum = durations.Sum();
        var errors = counts.GetValueOrDefault(StatusClass.Error);
        // Ganzzahlig "halb aufrunden". Math.Round(10.5) ergibt in .NET 10 (zur geraden Zahl),
        // JavaScript rundet auf 11; die Ganzzahl-Formel ist in jeder Sprache gleich.
        var avg = (2 * sum + n) / (2L * n);
        return new Summary(n, counts.GetValueOrDefault(StatusClass.Success), counts.GetValueOrDefault(StatusClass.Rejected),
            errors, (double)errors / n, avg, Percentile(durations, 50), Percentile(durations, 95), durations[^1]);
    }

    // Eine Zeile in festem Format: die Ausgaben aller Sprachfassungen lassen sich per diff vergleichen.
    // InvariantCulture: sonst schreibt .NET auf einem deutschen System "15,0" statt "15.0".
    public static string FormatSummary(Summary s) => string.Format(CultureInfo.InvariantCulture,
        "n={0} ok={1} rejected={2} errors={3} error_rate={4} avg={5} p50={6} p95={7} max={8}",
        s.N, s.Ok, s.Rejected, s.Errors, PercentText(s.Errors, s.N), s.Avg, s.P50, s.P95, s.Max);

    // Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle:
    // F1, %.1f und toFixed runden je Sprache verschieden (6.25 -> 6.3 oder 6.2), das macht die Zeilen unvergleichbar.
    public static string PercentText(long errors, long n)
    {
        long tenths = n == 0 ? 0 : (2 * errors * 1000 + n) / (2 * n);
        return $"{tenths / 10}.{tenths % 10}";
    }
}

public static class Program
{
    // Dieselben 20 Messwerte wie in allen anderen Sprachfassungen.
    private static List<Sample> SampleRows()
    {
        var rows = new List<Sample>();
        for (var i = 1; i <= 20; i++)
        {
            var status = 200;
            if (i % 10 == 0) status = 500;
            else if (i == 7) status = 0;
            else if (i % 4 == 1) status = 404;
            rows.Add(new Sample(status, i * 7 % 20 + 1)); // 1..20 in gemischter Reihenfolge
        }
        return rows;
    }

    public static void Main()
    {
        var line = LoadTestStats.FormatSummary(LoadTestStats.Summarize(SampleRows()));
        Console.WriteLine(line);
        Check(line == "n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20");
        Check(LoadTestStats.FormatSummary(LoadTestStats.Summarize(new List<Sample>()))
              == "n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0");
        Check(LoadTestStats.ClassifyStatus(302) == StatusClass.Error);
        Check(LoadTestStats.PercentText(1, 16) == "6.3" && LoadTestStats.PercentText(2, 3) == "66.7"); // 6,25 % wie in allen Fassungen
        Check(LoadTestStats.Percentile(new long[] { 42 }, 95) == 42);
        Console.WriteLine("ok");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

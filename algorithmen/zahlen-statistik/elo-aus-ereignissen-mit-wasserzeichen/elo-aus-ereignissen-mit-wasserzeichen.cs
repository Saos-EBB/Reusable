/*
 * Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (C#-Fassung, ohne Datenbank)
 *
 * Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick ändern, sondern alle paar Minuten in einem Lauf aus
 *            den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt sich, bis wohin
 *            schon gezählt wurde: nichts doppelt, nichts vergessen.
 * Ablauf:    1. Fenster (letzter Lauf, jetzt] bestimmen.
 *            2. Ereignisse im Fenster holen.
 *            3. Änderung je Spieler nach der Elo-Formel summieren, mit den Wertungen zu Beginn des Laufs.
 *            4. Gerundete Änderungen auf einmal anwenden (nie unter 0).
 *            5. Wasserzeichen auf "jetzt" setzen.
 * Herkunft:  eigenes Projekt (privat): backend/league/services.py (Python/Django-Original)
 * Braucht:   .NET 6 oder neuer. Rechenkern und Fensterlogik im Speicher; mit einer Datenbank gehören
 *            Schritt 1 bis 5 in EINE Transaktion mit gesperrter Wasserzeichen-Zeile (SELECT ... FOR UPDATE),
 *            siehe die .sql-Datei daneben.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;

public enum Kind { Like, Superlike, Skip, Win }

// Bei Win ist Giver der Verlierer und Receiver der Gewinner; so passen alle Arten in eine Form.
public record RatingEvent(DateTimeOffset At, long Giver, long Receiver, Kind Kind);

public record Config(double K, double KWin, TimeSpan FirstWindow);

public static class Elo
{
    // Erwartungswert des Empfängers gegen den Geber (0..1); gleiche Wertung -> 0.5.
    public static double Expected(double giver, double receiver) =>
        1 / (1 + Math.Pow(10, (giver - receiver) / 400));

    // Reine Funktion ohne Zustand. Gerechnet wird mit den Wertungen zu BEGINN des Laufs, deshalb ist die
    // Reihenfolge der Ereignisse egal (anders als beim klassischen Elo Spiel für Spiel).
    public static Dictionary<long, double> ComputeDeltas(
        IEnumerable<RatingEvent> events, IReadOnlyDictionary<long, int> rating, Config cfg)
    {
        var delta = new Dictionary<long, double>();
        void Add(long id, double value) => delta[id] = delta.GetValueOrDefault(id) + value;

        foreach (var ev in events)
        {
            // gelöschte Konten überspringen statt den ganzen Lauf abzubrechen
            if (!rating.TryGetValue(ev.Giver, out var giver) || !rating.TryGetValue(ev.Receiver, out var receiver))
                continue;
            var e = Expected(giver, receiver);
            switch (ev.Kind)
            {
                case Kind.Skip:
                    Add(ev.Receiver, -cfg.K * e); // ein erwarteter Korb kostet wenig
                    break;
                case Kind.Win: // Nullsummenspiel: der Verlierer zahlt den Gewinn
                    var gain = cfg.KWin * (1 - e);
                    Add(ev.Receiver, gain);
                    Add(ev.Giver, -gain);
                    break;
                case Kind.Like:
                    Add(ev.Receiver, cfg.K * (1 - e));
                    break;
                case Kind.Superlike:
                    Add(ev.Receiver, cfg.K * (1 - e) * 2);
                    break;
            }
        }
        return delta;
    }
}

public class RatingJob
{
    public Dictionary<long, int> Ratings { get; } = new();
    public List<RatingEvent> Events { get; } = new();

    private readonly Config _cfg;
    private readonly object _gate = new();
    private DateTimeOffset? _watermark; // "Ereignisse bis hierher sind gezählt"

    public RatingJob(Config cfg) => _cfg = cfg;

    // Ein Lauf; gibt zurück, wie viele Wertungen sich geändert haben.
    public int Run(DateTimeOffset now)
    {
        // lock ersetzt hier die Zeilensperre der Datenbank: zwei Läufe dürfen nie dasselbe Fenster
        // rechnen. Über mehrere Prozesse hinweg hilft nur die Sperre in der Datenbank.
        lock (_gate)
        {
            var since = _watermark ?? now - _cfg.FirstWindow;
            // Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
            if (now <= since) return 0;
            // Links offen (>), rechts geschlossen (<=): ein Ereignis genau auf der Grenze gehört zu
            // genau einem Lauf. ToList(): das Fenster jetzt auswerten, nicht erst beim Durchlaufen.
            var window = Events.Where(ev => ev.At > since && ev.At <= now).ToList();

            var changed = 0;
            // ComputeDeltas ist fertig, bevor die erste Wertung geändert wird.
            foreach (var (id, raw) in Elo.ComputeDeltas(window, Ratings, _cfg))
            {
                // AwayFromZero: Math.Round rundet sonst .5 zur geraden Zahl.
                var delta = (int)Math.Round(raw, MidpointRounding.AwayFromZero);
                if (delta == 0) continue;
                Ratings[id] = Math.Max(0, Ratings[id] + delta);
                changed++;
            }
            // Erst nach dem erfolgreichen Anwenden weiterschieben (in der Datenbank: dieselbe Transaktion).
            _watermark = now;
            return changed;
        }
    }
}

public static class Program
{
    public static void Main()
    {
        var t0 = new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero); // feste Zeiten
        var job = new RatingJob(new Config(16, 24, TimeSpan.FromMinutes(15)));
        for (long id = 1; id <= 6; id++) job.Ratings[id] = 1000;
        job.Events.AddRange(new[]
        {
            new RatingEvent(t0.AddMinutes(-5), 2, 1, Kind.Like),
            new RatingEvent(t0.AddMinutes(-4), 3, 4, Kind.Skip),
            new RatingEvent(t0.AddMinutes(-3), 4, 2, Kind.Superlike),
            new RatingEvent(t0.AddMinutes(-2), 6, 5, Kind.Win),   // 5 schlägt 6
            new RatingEvent(t0, 2, 3, Kind.Like),                 // genau auf der Grenze des ersten Laufs
            new RatingEvent(t0.AddMinutes(5), 1, 3, Kind.Like),   // gehört erst zum nächsten Lauf
            new RatingEvent(t0.AddMinutes(-60), 1, 6, Kind.Like), // vor dem ersten Fenster: zählt nie
        });

        Check(Elo.Expected(1000, 1000) == 0.5);
        Check(job.Run(t0) == 6);
        Check(new long[] { 1, 2, 3, 4, 5, 6 }.Select(id => job.Ratings[id])
            .SequenceEqual(new[] { 1008, 1016, 1008, 992, 1012, 988 }));
        Check(job.Run(t0) == 0);                // leeres Fenster: nichts doppelt
        Check(job.Run(t0.AddMinutes(15)) == 1); // nur das neue Ereignis
        Check(job.Run(t0.AddMinutes(5)) == 0);  // älterer Zeitpunkt: Wasserzeichen wandert nicht zurück
        Check(job.Ratings[3] == 1016);

        // Zehn Körbe gegen eine Wertung von 3: rechnerisch -80, die Wertung bleibt bei 0 stehen.
        job.Ratings[4] = 3;
        job.Ratings[7] = 0;
        for (var i = 0; i < 10; i++) job.Events.Add(new RatingEvent(t0.AddMinutes(20), 7, 4, Kind.Skip));
        job.Run(t0.AddMinutes(30));
        Check(job.Ratings[4] == 0);
        Console.WriteLine("ok");
    }

    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Prüfung fehlgeschlagen");
    }
}

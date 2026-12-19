/*
 * Threads ohne Locks: eigener Kontext pro Thread, zwei atomare Werte, Auswertung nach Join
 * Wozu:      Mehrere Threads erledigen dieselbe Art Arbeit und sollen sich nicht ausbremsen. Statt gemeinsame
 *            Daten mit lock zu schützen, bekommt jeder Thread alles, was er anfasst, für sich allein.
 *            Geteilt wird nur, was sich mit einer einzelnen atomaren Operation ändern lässt.
 * Ablauf:    1. Main legt pro Thread einen WorkerContext an: Nummer, eigene Liste für Messwerte.
 *            2. Geteilt sind genau zwei Werte: Stopp-Flag und Zähler fertiger Aufträge.
 *            3. Jeder Thread arbeitet nur auf seinem Kontext.
 *            4. Main zeigt währenddessen den Fortschritt (liest nur die beiden Werte).
 *            5. Erst nach Join() liest Main die Messwerte aller Kontexte und wertet aus.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/main.cpp, engine/cpp/src/worker.hpp (dort C++ mit std::thread)
 * Braucht:   .NET 8 oder neuer, sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;

var config = new Config(Threads: 4, JobsPerThread: 50);

// Strg+C: nur das Flag setzen. e.Cancel = true verhindert, dass der Prozess sofort endet; die Threads
// hören von selbst auf, und die Auswertung läuft noch.
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    Shared.Stop = true;
};

var workers = Enumerable.Range(0, config.Threads).Select(i => new WorkerContext(i, config)).ToList();
var threads = workers.Select(ctx => new Thread(() => Worker.Loop(ctx)) { Name = $"worker-{ctx.Index}" }).ToList();
threads.ForEach(t => t.Start());

// Fortschritt: Main liest nur die geteilten Werte, nie die Samples.
while (threads.Any(t => t.IsAlive))
{
    Thread.Sleep(5);
    Console.WriteLine($"{Interlocked.Read(ref Shared.TotalDone)} fertig");
}
threads.ForEach(t => t.Join());

// Ab hier läuft nur noch Main. Erst jetzt dürfen die Listen der Threads gelesen werden.
var all = workers.SelectMany(w => w.Samples).ToList();

long expected = (long)config.Threads * config.JobsPerThread;
Check(all.Count == expected);
Check(Interlocked.Read(ref Shared.TotalDone) == expected); // kein Zählschritt ging verloren
Check(workers.All(w => w.Samples.Count == config.JobsPerThread));
Console.WriteLine("ok");

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

public sealed record Config(int Threads, int JobsPerThread); // unveränderlich, darf von allen gelesen werden

public readonly record struct Sample(int Status, long DurationTicks);

/// <summary>Alles, was nur einem Thread gehört. Main liest Samples erst nach Join().</summary>
public sealed class WorkerContext(int index, Config config)
{
    public int Index { get; } = index;
    public Config Config { get; } = config;
    // Bewusst List<T> und keine ConcurrentBag: nur ein Thread schreibt.
    public List<Sample> Samples { get; } = new();
}

/// <summary>Der gesamte geteilte Zustand. Sobald zwei Werte ZUSAMMEN stimmen müssen, reicht das nicht mehr:
/// dann pro Thread sammeln und nach Join zusammenzählen.</summary>
public static class Shared
{
    // volatile: ohne das darf der JIT das Lesen aus der Schleife herausziehen, und der Thread sähe das
    // Setzen nie. (Für kooperatives Abbrechen mit async-Code ist CancellationToken das Übliche.)
    public static volatile bool Stop;
    // Öffentliches Feld statt Property, weil Interlocked ein `ref` braucht.
    public static long TotalDone;
}

public static class Worker
{
    public static void Loop(WorkerContext ctx)
    {
        for (var i = 0; i < ctx.Config.JobsPerThread && !Shared.Stop; i++)
        {
            var begin = Stopwatch.GetTimestamp();
            Thread.SpinWait(1000); // steht für die eigentliche Arbeit
            ctx.Samples.Add(new Sample(200, Stopwatch.GetTimestamp() - begin));
            // TotalDone++ wäre lesen, erhöhen, schreiben: zwei Threads dazwischen verlieren einen Zählschritt.
            Interlocked.Increment(ref Shared.TotalDone);
        }
    }
}

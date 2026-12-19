/*
 * Ein Scheduler für zwei gekoppelte Limits ohne Verhungern
 * Wozu:      Aufgaben laufen parallel, aber höchstens N insgesamt UND höchstens M von einer teuren Sorte
 *            (hier: "browser"). Zwei getrennte SemaphoreSlim hintereinander lösen das nicht: eine Aufgabe hält
 *            dann den knappen Browser-Platz, während sie auf einen Gesamt-Platz wartet, und sperrt damit
 *            andere aus, die sofort laufen könnten.
 * Ablauf:    1. Alle Aufgaben starten sofort, jede ruft zuerst AcquireAsync(isBrowser).
 *            2. TryAcquire prüft unter einem lock BEIDE Limits und belegt nur, wenn beide frei sind.
 *            3. Geht es nicht, wartet die Aufgabe auf ein TaskCompletionSource in der Warteliste.
 *            4. Release (immer im finally) gibt frei und weckt ALLE Wartenden; jede prüft erneut.
 *            5. Jede Aufgabe fängt ihren Fehler selbst und liefert ein Outcome; ein Fehler stoppt die anderen nicht.
 *            6. Erst danach wird der Reihe nach dedupliziert.
 * Herkunft:  eigenes Projekt (privat): lib/scrape-runner.ts; eigenes Projekt (privat)/tools/scrape-to-mail: lib/scrape-runner.ts
 *            (dort TypeScript mit Promises)
 * Braucht:   .NET 8 oder neuer, sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

// ---- Demo ----
int running = 0, runningBrowsers = 0, peak = 0, peakBrowsers = 0;
var gate = new object(); // die Demo-Zähler werden von mehreren Threads geändert

Func<Task<string[]>> Source(string name, bool isBrowser, string[] ids, bool fail = false) => async () =>
{
    lock (gate)
    {
        peak = Math.Max(peak, ++running);
        if (isBrowser) peakBrowsers = Math.Max(peakBrowsers, ++runningBrowsers);
    }
    await Task.Delay(5); // steht für die eigentliche Arbeit
    lock (gate)
    {
        running--;
        if (isBrowser) runningBrowsers--;
    }
    if (fail) throw new InvalidOperationException($"{name} nicht erreichbar");
    return ids;
};

var tasks = new List<WorkItem<string[]>>
{
    new("browser-a", true, Source("browser-a", true, new[] { "1", "2" })),
    new("browser-b", true, Source("browser-b", true, new[] { "2", "3" })),
    new("http-a", false, Source("http-a", false, new[] { "3", "4" })),
    new("http-b", false, Source("http-b", false, Array.Empty<string>(), fail: true)),
    new("browser-c", true, Source("browser-c", true, new[] { "5" })),
    new("http-c", false, Source("http-c", false, new[] { "1" })),
};

var outcomes = await Runner.RunAllAsync(tasks, maxConcurrent: 2, maxBrowsers: 1);

Check(peak == 2);         // Gesamtlimit ausgenutzt, nie überschritten
Check(peakBrowsers == 1); // nie zwei Browser gleichzeitig
Check(outcomes[3].Error is InvalidOperationException);
Check(outcomes.Count(o => o.Error is null) == 5);

// Zusammenführen erst NACH allen Ergebnissen und der Reihe nach: so gibt es kein Rennen zweier Quellen um
// dieselbe ID, und das Dictionary braucht keinen Schutz.
var store = new Dictionary<string, string>(); // id -> Quelle
foreach (var outcome in outcomes)
{
    if (outcome.Error is not null) continue; // im echten Code: Fehler mit Quellennamen melden
    foreach (var id in outcome.Value!) store.TryAdd(id, outcome.Name); // TryAdd überschreibt nicht
}
Check(store.Keys.OrderBy(k => k).SequenceEqual(new[] { "1", "2", "3", "4", "5" }));
Check(store["1"] == "browser-a"); // die erste Quelle in der Aufgabenliste gewinnt
Console.WriteLine("ok");

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

public sealed class TwoLimitScheduler(int maxConcurrent, int maxBrowsers)
{
    private readonly object _lock = new();
    private int _active;
    private int _activeBrowsers;
    private List<TaskCompletionSource> _queue = new();

    public async Task AcquireAsync(bool isBrowser)
    {
        while (true)
        {
            TaskCompletionSource waiter;
            lock (_lock)
            {
                // Prüfen und Belegen im selben lock: async-Code läuft in .NET auf mehreren Threads, anders
                // als in JavaScript kann hier wirklich etwas dazwischenkommen.
                if (_active < maxConcurrent && !(isBrowser && _activeBrowsers >= maxBrowsers))
                {
                    _active++;
                    if (isBrowser) _activeBrowsers++;
                    return;
                }
                // Das Einreihen muss im selben lock passieren wie die Prüfung. Sonst könnte ein Release
                // genau dazwischen laufen, und diese Aufgabe würde nie geweckt.
                // RunContinuationsAsynchronously: sonst liefe der Geweckte direkt im Thread des Weckers
                // weiter, mitten in dessen Release.
                waiter = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                _queue.Add(waiter);
            }
            // Schleife statt einmal warten: Release weckt alle, ein anderer kann schneller sein.
            await waiter.Task; // await steht außerhalb des lock, im lock ist es gar nicht erlaubt
        }
    }

    public void Release(bool isBrowser)
    {
        List<TaskCompletionSource> waiting;
        lock (_lock)
        {
            _active--;
            if (isBrowser) _activeBrowsers--;
            // Alle wecken statt nur den Ersten: der könnte ein Browser-Auftrag sein, der wegen des
            // Browser-Limits nicht darf. Dann bliebe der freie Platz ungenutzt.
            waiting = _queue;
            _queue = new List<TaskCompletionSource>();
        }
        foreach (var waiter in waiting) waiter.SetResult();
    }
}

public sealed record WorkItem<T>(string Name, bool IsBrowser, Func<Task<T>> Run);

/// <summary>Ergebnis je Aufgabe: Wert oder Fehler. Entspricht Promise.allSettled.</summary>
public sealed record Outcome<T>(string Name, T? Value, Exception? Error);

public static class Runner
{
    public static async Task<List<Outcome<T>>> RunAllAsync<T>(IReadOnlyList<WorkItem<T>> items, int maxConcurrent, int maxBrowsers)
    {
        var scheduler = new TwoLimitScheduler(maxConcurrent, maxBrowsers);

        async Task<Outcome<T>> Guarded(WorkItem<T> item)
        {
            await scheduler.AcquireAsync(item.IsBrowser);
            try
            {
                return new Outcome<T>(item.Name, await item.Run(), null);
            }
            catch (Exception error)
            {
                // Hier fangen statt bei WhenAll: await Task.WhenAll wirft nur den ERSTEN Fehler, und die
                // Werte der erfolgreichen Aufgaben muss man sich danach mühsam zusammensuchen.
                return new Outcome<T>(item.Name, default, error);
            }
            finally
            {
                scheduler.Release(item.IsBrowser); // ohne finally bleibt der Platz nach einem Fehler belegt
            }
        }

        return (await Task.WhenAll(items.Select(Guarded))).ToList();
    }
}

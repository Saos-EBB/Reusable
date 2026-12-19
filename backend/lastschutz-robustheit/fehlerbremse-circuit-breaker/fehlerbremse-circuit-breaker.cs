/*
 * Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern
 *
 * Wozu:      Ein Lauf ruft für hunderte Einträge denselben fremden Dienst auf. Sperrt der Dienst oder ist er
 *            weg, säße jeder weitere Aufruf seinen Timeout ab (300 × 30 s). Die Bremse merkt sich Fehler in
 *            Folge und lässt ab dem Limit alle weiteren Aufrufe sofort scheitern, ohne den Dienst zu berühren.
 * Ablauf:    1. FailureBrake.Wrap(fn, max) gibt einen Func mit derselben Signatur zurück.
 *            2. Vor jedem Aufruf: Zähler >= max → sofort BrakeOpenException.
 *            3. Erfolg setzt den Zähler auf 0, ein Fehler erhöht ihn und wird unverändert weitergeworfen.
 * Grenzen:   Bewusst minimal, kein voller Circuit Breaker: kein Half-Open, kein Zurücksetzen über Zeit.
 *            Die Bremse gilt für einen Lauf; neuer Lauf = neue Instanz = zurückgesetzt.
 *            (Für mehr gibt es in .NET die Bibliothek Polly.)
 * Herkunft:  eigenes Projekt (privat): lib/find-email.ts (mitFehlerBremse); hier nach C# übertragen
 * Braucht:   .NET 8 (C# 12), keine Pakete
 * Starten:   In ein Konsolenprojekt legen (dotnet new console), als Program.cs, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

var calls = 0;
var serviceDown = false;

async Task<string?> Lookup(string company)
{
    calls++;
    await Task.Yield();
    if (serviceDown) throw new TimeoutException("Timeout");
    return company == "Unbekannt GmbH" ? null : $"kontakt@{company.ToLowerInvariant()}.example.com";
}

async Task<bool> FailsWith<TError>(Func<Task> call) where TError : Exception
{
    try { await call(); }
    catch (TError) { return true; }
    catch (Exception) { return false; }
    return false;
}

var guarded = FailureBrake.Wrap<string, string?>(Lookup, max: 3);
Check(await guarded("Acme") == "kontakt@acme.example.com");
Check(await guarded("Unbekannt GmbH") is null); // "nichts gefunden" ist kein Fehler

serviceDown = true;
Check(await FailsWith<TimeoutException>(() => guarded("A")));
Check(await FailsWith<TimeoutException>(() => guarded("B")));
serviceDown = false;
Check(await guarded("C") is not null); // Erfolg dazwischen: Zähler wieder 0
serviceDown = true;
foreach (var name in new[] { "D", "E", "F" }) Check(await FailsWith<TimeoutException>(() => guarded(name)));

var before = calls;
Check(await FailsWith<BrakeOpenException>(() => guarded("G"))); // sofort, ohne Aufruf
serviceDown = false;
Check(await FailsWith<BrakeOpenException>(() => guarded("H"))); // bleibt zu, auch wenn der Dienst wieder da wäre
Check(calls == before);

// Die Schleife im Lauf: Fehler → Eintrag bleibt offen, nicht "keine Adresse".
var results = new Dictionary<string, string?>();
var fresh = FailureBrake.Wrap<string, string?>(Lookup, max: 3); // neuer Lauf, neue Bremse
foreach (var company in new[] { "Acme", "Unbekannt GmbH" })
{
    try { results[company] = await fresh(company); }
    catch (Exception) { /* offen lassen, der nächste Lauf versucht es wieder */ }
}
Check(results.Count == 2 && results["Acme"] is not null && results["Unbekannt GmbH"] is null);

Console.WriteLine("ok: nach 3 Fehlern in Folge wird nicht mehr aufgerufen");

// Debug.Assert wird im Release-Build entfernt; die Demo soll immer prüfen.
static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Demo-Prüfung fehlgeschlagen");
}

/// <summary>Eigener Typ: Der Aufrufer kann "Bremse zu" von einem echten Fehlschlag unterscheiden.</summary>
public sealed class BrakeOpenException(int max)
    : Exception($"Aufrufe ausgesetzt nach {max} Fehlschlägen in Folge");

public static class FailureBrake
{
    public static Func<TArg, Task<TResult>> Wrap<TArg, TResult>(Func<TArg, Task<TResult>> fn, int max = 3)
    {
        var failures = 0; // vom Lambda eingefangen: ein Zähler pro umwickelter Funktion
        return async arg =>
        {
            if (Volatile.Read(ref failures) >= max) throw new BrakeOpenException(max);
            try
            {
                var result = await fn(arg);
                Volatile.Write(ref failures, 0); // "in Folge": ein Erfolg beweist, dass der Dienst lebt
                return result;
            }
            catch (OperationCanceledException)
            {
                throw; // Abbruch durch den Aufrufer ist kein Fehlschlag des Dienstes
            }
            catch
            {
                Interlocked.Increment(ref failures);
                throw;
            }
        };
    }
}

/*
 * Fallstrick beim Aufrufer: fn muss "gescheitert" (Exception) und "nichts gefunden" (null) sauber trennen.
 * Fängt fn seine Fehler selbst und gibt null zurück, zählt die Bremse nie hoch. Und speichert der Aufrufer
 * bei einer Exception "nichts gefunden", steht das dauerhaft falsch in den Daten und der Eintrag wird nie
 * wieder versucht. Bei Fehler also: Ergebnis offen lassen.
 */

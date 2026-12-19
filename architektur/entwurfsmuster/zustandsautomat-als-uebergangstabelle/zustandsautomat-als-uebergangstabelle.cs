/*
 * Zustandsautomat als Übergangstabelle (Dictionary mit Tupel-Schlüssel)
 * Wozu:      Ein Datensatz durchläuft feste Zustände (hier eine Herausforderung: beantragt, wartend,
 *            aktiv, beendet, abgelaufen). Statt if-Ketten in jedem Service stehen alle erlaubten
 *            Wechsel in EINER Tabelle; alles, was dort nicht steht, ist verboten.
 * Ablauf:    1. Tabelle (Status, Ereignis) -> Folgestatus als Dictionary mit Tupel-Schlüssel.
 *            2. Transition(status, evt) schlägt nach und wirft bei unbekannter Kombination eine eigene Ausnahme.
 *            3. Der Service schreibt den neuen Status mit einem bedingten Update
 *               (UPDATE ... SET status = neu WHERE id = ? AND status = alt): trifft es 0 Zeilen, war
 *               jemand anderes schneller.
 *            4. Ein Zeitgeber (Cron) löst zeitgesteuerte Ereignisse aus (Ablauf, Auto-Abbruch nach 24 h).
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/(intern), (intern);
 *            YourBrand: backend/src/modules/(intern)/(intern)
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp zustandsautomat-als-uebergangstabelle.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

Check(Machine.Transition(Status.Pending, Trigger.Approve) == Status.Waiting, "erlaubter Übergang");
Check(Fails<BadTransitionException>(() => Machine.Transition(Status.Pending, Trigger.Close)), "nicht in der Tabelle");
Check(Fails<BadTransitionException>(() => Machine.Transition(Status.Closed, Trigger.Approve)), "Endzustand");

const long Hour = 3600;
var store = new ChallengeStore();
var service = new ChallengeService(store);
store.Rows[1] = new Challenge(1, Status.Waiting, 0, 48 * Hour);
store.Rows[2] = new Challenge(2, Status.Active, 0, 2 * Hour);
store.Rows[3] = new Challenge(3, Status.Waiting, 20 * Hour, 99 * Hour);

// Rennen: zwei Aufrufer haben denselben Stand Waiting gelesen.
Challenge seenByUser = store.Rows[1], seenByCron = store.Rows[1];
Check(service.Apply(seenByUser, Trigger.Accept) == Status.Active, "der Erste gewinnt");
Check(Fails<ConflictException>(() => service.Apply(seenByCron, Trigger.Expire)), "der Zweite: Konflikt");
Check(store.Rows[1].Status == Status.Active, "nichts still überschrieben");

service.Tick(3 * Hour);
Check(store.Rows[2].Status == Status.Closed && store.Rows[3].Status == Status.Waiting, "nur Fälliges");
service.Tick(45 * Hour);
Check(store.Rows[3].Status == Status.Expired, "Auto-Abbruch nach 24 h");
service.Tick(45 * Hour);  // idempotent
Console.WriteLine(string.Join(" ", store.Rows.Values.Select(r => $"{r.Id}:{r.Status}")) + "\nok");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

static bool Fails<TException>(Func<object> action) where TException : Exception
{
    try { action(); return false; }
    catch (TException) { return true; }
}

public enum Status { Pending, Waiting, Active, Closed, Expired }

// Heißt Trigger, weil "event" in C# ein Schlüsselwort ist.
public enum Trigger { Approve, Accept, Expire, Close }

public sealed class BadTransitionException(Status status, Trigger trigger)
    : InvalidOperationException($"Ungültiger Übergang: {status} + {trigger}");

public sealed class ConflictException(string message) : Exception(message);

public static class Machine
{
    // Tupel als Schlüssel: Wertvergleich und Hash sind eingebaut, die Tabelle bleibt flach.
    // Endzustände (Closed, Expired) haben schlicht keinen Eintrag; anders als Record<Status, …> in
    // TypeScript erzwingt hier nichts, dass man an jeden Status denkt.
    private static readonly Dictionary<(Status From, Trigger On), Status> Transitions = new()
    {
        [(Status.Pending, Trigger.Approve)] = Status.Waiting,
        [(Status.Waiting, Trigger.Accept)] = Status.Active,
        [(Status.Waiting, Trigger.Expire)] = Status.Expired,
        [(Status.Active, Trigger.Close)] = Status.Closed,
    };

    /// <summary>Rein: liefert den Folgestatus, ändert nichts.</summary>
    public static Status Transition(Status status, Trigger trigger) =>
        Transitions.TryGetValue((status, trigger), out var next)
            ? next
            : throw new BadTransitionException(status, trigger);
}

/// <summary>Unveränderlicher Stand, wie ihn ein Aufrufer gelesen hat.</summary>
public sealed record Challenge(int Id, Status Status, long CreatedAt, long EndsAt);

/// <summary>Steht für die Datenbank.</summary>
public sealed class ChallengeStore
{
    public Dictionary<int, Challenge> Rows { get; } = new();

    /// <summary>
    /// Steht für: UPDATE challenges SET status = @next WHERE id = @id AND status = @expected
    /// (ExecuteNonQuery() == 1). Mit EF Core: ExecuteUpdate mit Where, oder ein [ConcurrencyCheck]-Feld.
    /// </summary>
    public bool UpdateStatusIf(int id, Status expected, Status next)
    {
        if (!Rows.TryGetValue(id, out var row) || row.Status != expected) return false;
        Rows[id] = row with { Status = next };
        return true;
    }
}

public sealed class ChallengeService(ChallengeStore store)
{
    /// <summary>
    /// Fallstrick: Die Tabelle prüft nur die REGEL, auf dem Stand <paramref name="seen"/>. Kommen zwei
    /// Anfragen gleichzeitig (Annehmen und Ablauf-Cron), lesen beide Waiting, beide Übergänge sind
    /// erlaubt, und der spätere Schreiber gewinnt still. Dem Original fehlte dieser Schutz. Das
    /// bedingte Update lässt nur den schreiben, der den erwarteten Status noch vorfindet.
    /// </summary>
    public Status Apply(Challenge seen, Trigger trigger)
    {
        var next = Machine.Transition(seen.Status, trigger);             // 1. Regel prüfen
        if (!store.UpdateStatusIf(seen.Id, seen.Status, next))           // 2. atomar schreiben
            throw new ConflictException($"Status von {seen.Id} hat sich inzwischen geändert");  // HTTP 409
        return next;
    }

    /// <summary>Vom Cron aufgerufen. now wird hereingereicht (im echten Code TimeProvider), damit Tests die Zeit bestimmen.</summary>
    public void Tick(long now)
    {
        const long day = 24 * 3600;
        // ToList: Kopie, weil Apply das Dictionary während der Schleife ändert.
        foreach (var row in store.Rows.Values.ToList())
        {
            Trigger? trigger = row switch
            {
                { Status: Status.Active } when row.EndsAt < now => Trigger.Close,
                { Status: Status.Waiting } when row.CreatedAt < now - day => Trigger.Expire,
                _ => null,
            };
            if (trigger is null) continue;
            try
            {
                Apply(row, trigger.Value);
            }
            catch (ConflictException)
            {
                // Jemand war schneller; der nächste Lauf sieht den neuen Stand.
            }
        }
    }
}

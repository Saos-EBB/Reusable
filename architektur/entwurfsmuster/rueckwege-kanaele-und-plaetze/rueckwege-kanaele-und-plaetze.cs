/*
 * Rückwege ohne Abhängigkeits-Kreis: Kanäle (viele Abonnenten, fester Rang) und Plätze (eine Umsetzung)
 * Wozu:      Projekte sind geschichtet (unten Logik, oben UI). Manchmal muss unten etwas oben auslösen
 *            ("Gegner tot" -> Beute, Anzeige). Ein Projektverweis von unten nach oben ist in .NET gar
 *            nicht erlaubt (Kreis). Lösung: eine Klasse ganz unten, über die alle Rückwege laufen.
 * Ablauf:    1. Hooks liegt im untersten Projekt und kennt nur eigene Typen.
 *            2. Kanal = Abonnenten mit Rang. On(fn, rank) sortiert stabil ein; Fire() ruft alle in
 *               Rang-Reihenfolge. (Ein normales C#-event ruft in Anmelde-Reihenfolge, ohne Rang.)
 *            3. Platz = genau eine Umsetzung mit Ersatzwert. Bis jemand Set() ruft, gilt der Ersatz
 *               (No-op), deshalb läuft die Logik auch ohne UI (Tests).
 *            4. Wer reagiert, meldet sich an; wer auslöst, ruft. Beide kennen nur Hooks.
 * Herkunft:  AoeGrinder: src/hooks.ts, src/feedback.ts, src/ui/connect.ts, docs/architecture.md („Rückwege (E6)“)
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp rueckwege-kanaele-und-plaetze.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

var log = new List<string>();

// stats, loot, plague melden sich an, absichtlich in "falscher" Reihenfolge.
Hooks.MobDeath.On(mob => log.Add($"stats:{mob}"), 50);
Hooks.MobDeath.On(mob => log.Add($"loot:{mob}+{Hooks.LootBonus.Fn(mob)}"), 30);
Hooks.MobDeath.On(mob => log.Add($"plague:{mob}"), 10);
Hooks.MobDeath.On(mob => log.Add($"late:{mob}"));

EndRun(3);  // ohne UI: der Ersatz greift, nichts wirft

KillMob("rat");
Check(log.SequenceEqual(new[] { "plague:rat", "loot:rat+0", "stats:rat", "late:rat" }), "Rang-Reihenfolge");

var order = new List<string>();
var channel = new Channel<string>();
channel.On(_ => order.Add("b1"), 20);
channel.On(_ => order.Add("a"), 10);
channel.On(_ => order.Add("b2"), 20);
channel.Fire("");
Check(order.SequenceEqual(new[] { "a", "b1", "b2" }), "stabil bei gleichem Rang");

// Der Einstiegspunkt setzt die echten Umsetzungen ein, als Erstes.
var shown = new List<string>();
Hooks.ShowResult.Set(shown.Add);
Hooks.LootBonus.Set(mob => mob == "boss" ? 5 : 0);
EndRun(7);
log.Clear();
KillMob("boss");
Check(shown.SequenceEqual(new[] { "7 Kills" }) && log[1] == "loot:boss+5", "Plätze gesetzt");
Console.WriteLine(string.Join(" -> ", log) + "\nok");

// mobs (unten): kennt keinen Abonnenten.
static void KillMob(string mob) => Hooks.MobDeath.Fire(mob);

// run (Logik): ruft die UI nur über den Platz.
static void EndRun(int kills) => Hooks.ShowResult.Fn($"{kills} Kills");

static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

/// <summary>Kanal: beliebig viele Abonnenten, kleiner Rang zuerst.</summary>
public sealed class Channel<T>
{
    private readonly List<(Action<T> Fn, int Rank)> _entries = new();

    /// <summary>Ohne Rang: hinten an. Zählt die Reihenfolge, immer einen Rang geben.</summary>
    public void On(Action<T> fn, int rank = int.MaxValue)
    {
        // Einfügen statt nachträglich sortieren (List.Sort ist nicht stabil!). Von hinten die erste
        // Stelle suchen, deren Rang nicht größer ist: gleicher Rang bleibt in Anmelde-Reihenfolge.
        var i = _entries.Count;
        while (i > 0 && _entries[i - 1].Rank > rank) i--;
        _entries.Insert(i, (fn, rank));
    }

    public void Fire(T value)
    {
        // ToArray: ein Abonnent darf sich während des Aufrufs anmelden ("Collection was modified").
        foreach (var (fn, _) in _entries.ToArray()) fn(value);
    }
}

/// <summary>Platz: genau eine Umsetzung; bis Set() gilt der Ersatz.</summary>
public sealed class Slot<TFn>(TFn fallback) where TFn : Delegate
{
    /// <summary>Bei jedem Aufruf neu lesen (Hooks.X.Fn(...)), nicht in einem Feld merken.</summary>
    public TFn Fn { get; private set; } = fallback;

    public void Set(TFn fn) => Fn = fn;
}

public static class Hooks
{
    // Die vergebenen Ränge stehen als Kommentar am Kanal, die einzige Stelle mit Überblick.
    // MobDeath, rank: 10 plague (braucht den Mob noch unverändert), 30 loot, 50 stats
    public static readonly Channel<string> MobDeath = new();
    public static readonly Slot<Action<string>> ShowResult = new(_ => { });  // UI setzt, Run ruft
    public static readonly Slot<Func<string, int>> LootBonus = new(_ => 0);  // Legends setzt, Loot fragt
}

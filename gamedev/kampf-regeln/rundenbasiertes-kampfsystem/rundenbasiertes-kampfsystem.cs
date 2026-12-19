/*
 * Rundenbasierter Kampf: Zugreihenfolge, Treffer, Schaden
 *
 * Wozu:      Zwei Kämpfer wählen pro Runde je eine Attacke. Die Regeln (wer zuerst, trifft es, wie viel Schaden,
 *            was passiert am Rundenende) stehen an einer Stelle und sind ohne Zufall testbar.
 * Ablauf:    1. Reihenfolge: der Schnellere zuerst, bei Gleichstand der Spieler.
 *            2. Ein Zug in festen Schritten: Status prüfen (zurückgeschreckt = aussetzen), Trefferwurf, Schaden
 *               berechnen (physisch oder speziell), Volltreffer/Mehrfachtreffer, Schaden abziehen, Status auslösen.
 *            3. Der Zweite greift nur an, wenn er noch lebt.
 *            4. Ist jemand besiegt, endet die Runde sofort.
 *            5. Sonst Rundenende: Dauerschaden (Brand), Zurückschrecken löschen.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/Persistierung/Effect.java (dort Java)
 * Braucht:   .NET 8 oder neuer (C# 12), keine Pakete.
 * Starten:   dotnet new console -o battle && cp rundenbasiertes-kampfsystem.cs battle/Program.cs && dotnet run --project battle
 * Geprüft:   nein, kein dotnet in der Prüfumgebung (Logik und Demo-Werte entsprechen den ausgeführten Fassungen in
 *            Java, TypeScript, Python und C++ im selben Ordner)
 *
 * Gegenüber dem Original bewusst anders: jeder Kämpfer trägt seinen Status selbst (kein "ist es der Spieler?"-Flag
 * mit doppelten Zweigen), besiegt heißt Hp <= 0 (das Original prüfte < 0 und übersah genau 0), der Zufall kommt
 * von außen. Der volle Satz Statuseffekte steht im Eintrag statuseffekte-im-kampf.
 */
using System;
using System.Collections.Generic;

// ---- Demo (Top-Level-Anweisungen müssen in C# vor den Typdeklarationen stehen) -----------------------------------

var quickBite = new Move("Quick Bite", 45, 95, Inflicts: Status.Flinch, InflictChance: 100);
var ember = new Move("Ember", 40, 100, Special: true, Inflicts: Status.Burn, InflictChance: 30);
var flurry = new Move("Flurry", 15, 90, Extra: Extra.MultiHit);
var slam = new Move("Slam", 80, 75, Extra: Extra.Crit);
var spark = new Fighter("Spark", 60, 60, 30, 50, 40, 90);
var boulder = new Fighter("Boulder", 80, 60, 60, 20, 30, 30);
var log = new List<string>();

// Runde 1: Spark ist schneller, trifft (10 < 95), 3 Schaden, Zurückschrecken sicher. Boulder setzt aus (kein Wurf).
var d = new Scripted(10, 0);
Check(Battle.PlayRound(spark, quickBite, boulder, slam, d.Roll, log) is null && d.Used, "Runde 1 läuft durch");
Check(boulder.Hp == 77 && spark.Hp == 60, "Runde 1: nur Spark hat getroffen");
Check(boulder.Status == Status.None && log.Contains("Boulder flinched"), "Zurückschrecken wirkt eine Runde");

// Runde 2: Ember (speziell) 40 * 50/30 / 10 = 6, Brand bei Wurf 29 < 30. Slam trifft knapp (74 < 75):
// 80 * 60/30 / 15 = 10, Volltreffer (32 < 33) verdoppelt. Rundenende: Brand 80/16 = 5.
d = new Scripted(50, 29, 74, 32);
Check(Battle.PlayRound(spark, ember, boulder, slam, d.Roll, log) is null && d.Used, "Runde 2 läuft durch");
Check(boulder.Hp == 66 && boulder.Status == Status.Burn, "Runde 2: 6 Schaden, dann 5 Brand");
Check(spark.Hp == 40, "Runde 2: Volltreffer 20");

// Runde 3: Flurry 1 Schaden mal 5 Treffer (2 + Wurf 3). Slam verfehlt bei Wurf 75 (nicht < 75).
d = new Scripted(0, 10, 3, 75);
Check(Battle.PlayRound(spark, flurry, boulder, slam, d.Roll, log) is null && d.Used, "Runde 3 läuft durch");
Check(boulder.Hp == 56 && spark.Hp == 40, "Runde 3: 5 Schaden, 5 Brand, Slam daneben");

// Genau 0 KP ist besiegt: kein Statuswurf mehr, kein Gegenangriff, kein Rundenende.
boulder.Hp = 3;
d = new Scripted(10);
Check(ReferenceEquals(Battle.PlayRound(spark, quickBite, boulder, slam, d.Roll, log), spark) && d.Used, "Sieger steht fest");
Check(boulder.Hp == 0 && boulder.Fainted, "genau 0 zählt als besiegt");

// Gleiches Tempo: der Spieler (erstes Argument) ist zuerst dran.
log.Clear();
Battle.PlayRound(new Fighter("A", 50, 50, 50, 50, 50, 40), flurry, new Fighter("B", 50, 50, 50, 50, 50, 40), flurry,
    new Scripted(0, 99, 0, 99).Roll, log);
Check(log[0].StartsWith("A uses"), "Gleichstand geht an den Spieler");

Check(Battle.Damage(new Fighter("Weak", 50, 10, 50, 10, 50, 10), slam, new Fighter("Wall", 50, 50, 200, 50, 200, 10)) == 1, "Mindestschaden 1");

// Ganzer Kampf mit echtem Zufall: endet immer, genau einer bleibt stehen.
var random = new Random();
Func<int, int> real = random.Next;                       // Next(n) liefert 0 bis n-1
var p = new Fighter("Spark", 60, 60, 30, 50, 40, 90);
var e = new Fighter("Boulder", 80, 60, 60, 20, 30, 30);
Move[] pMoves = [quickBite, ember, flurry], eMoves = [slam, flurry];
Fighter? winner = null;
var rounds = 0;
while (winner is null)
{
    rounds++;
    winner = Battle.PlayRound(p, pMoves[real(pMoves.Length)], e, eMoves[real(eMoves.Length)], real, new List<string>());
}
Check(p.Fainted != e.Fainted && !winner.Fainted, "genau einer ist besiegt");
Console.WriteLine($"OK: {winner.Name} gewinnt nach {rounds} Runden");

static void Check(bool cond, string msg)
{
    if (!cond) throw new InvalidOperationException("Assertion: " + msg);
}

// ---- Regeln --------------------------------------------------------------------------------------------------------

enum Status { None, Burn, Flinch }
enum Extra { None, Crit, MultiHit }

// record: unveränderliche Daten mit benannten, optionalen Parametern.
record Move(string Name, int Power, int Accuracy, bool Special = false, Extra Extra = Extra.None,
    Status Inflicts = Status.None, int InflictChance = 0);

class Fighter(string name, int maxHp, int atk, int def, int spAtk, int spDef, int speed)
{
    public string Name { get; } = name;
    public int MaxHp { get; } = maxHp;
    public int Atk { get; } = atk;
    public int Def { get; } = def;
    public int SpAtk { get; } = spAtk;
    public int SpDef { get; } = spDef;
    public int Speed { get; } = speed;
    public int Hp { get; set; } = maxHp;
    public Status Status { get; set; } = Status.None;
    public bool Fainted => Hp <= 0;                      // <= und nicht <: genau 0 ist auch besiegt
}

static class Battle
{
    const int CritChance = 33, MultiChance = 75;

    // Wahrscheinlichkeit immer in dieser Form: Wurf 0..99, Treffer wenn kleiner als die Prozentzahl.
    // `dice` ist die Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1.
    static bool Chance(int percent, Func<int, int> dice) => dice(100) < percent;

    // Schaden = Stärke * (Angriff / Verteidigung) / Teiler, abgerundet, mindestens 1.
    public static int Damage(Fighter att, Move move, Fighter def)
    {
        // Der Cast auf double muss VOR der Division stehen. `att.Atk / def.Def` mit zwei ints ist Ganzzahl-Division
        // und ergibt für jeden Angreifer, der schwächer ist als die Verteidigung, glatt 0.
        double ratio = move.Special ? (double)att.SpAtk / def.SpDef : (double)att.Atk / def.Def;
        double divisor = move.Special ? 10.0 : 15.0;
        return Math.Max(1, (int)(move.Power * ratio / divisor));   // mindestens 1, sonst endet ein Kampf nie
    }

    // Ein Zug. Die Reihenfolge der Schritte ist die Regel; sie zu vertauschen ändert das Spiel.
    static void TakeTurn(Fighter att, Move move, Fighter def, Func<int, int> dice, List<string> log)
    {
        // 1. Status: wer zurückgeschreckt ist, setzt aus.
        if (att.Status == Status.Flinch) { log.Add($"{att.Name} flinched"); return; }
        // 2. Trefferwurf.
        if (!Chance(move.Accuracy, dice)) { log.Add($"{att.Name} missed"); return; }
        // 3. Grundschaden.
        int dmg = Damage(att, move, def);
        // 4. Volltreffer oder Mehrfachtreffer, je nach Attacke.
        if (move.Extra == Extra.Crit && Chance(CritChance, dice)) dmg *= 2;
        if (move.Extra == Extra.MultiHit && Chance(MultiChance, dice)) dmg *= 2 + dice(4);   // 2 bis 5 Treffer
        // 5. Schaden abziehen. Bei 0 kappen, damit Anzeigen nie negative KP zeigen.
        def.Hp = Math.Max(0, def.Hp - dmg);
        log.Add($"{att.Name} uses {move.Name}: {dmg}");
        // 6. Status auslösen: nur bei einem lebenden Ziel, das noch keinen Status hat.
        if (def.Fainted || move.Inflicts == Status.None || def.Status != Status.None) return;
        if (Chance(move.InflictChance, dice)) def.Status = move.Inflicts;
    }

    // Eine Runde. Gibt den Sieger zurück oder null, wenn beide noch stehen.
    public static Fighter? PlayRound(Fighter player, Move playerMove, Fighter enemy, Move enemyMove,
        Func<int, int> dice, List<string> log)
    {
        // >= : bei gleichem Tempo ist der Spieler zuerst dran. Das ist eine Entscheidung, kein Versehen.
        var (first, firstMove, second, secondMove) = player.Speed >= enemy.Speed
            ? (player, playerMove, enemy, enemyMove)
            : (enemy, enemyMove, player, playerMove);

        TakeTurn(first, firstMove, second, dice, log);
        if (!second.Fainted) TakeTurn(second, secondMove, first, dice, log);
        if (second.Fainted) return first;
        if (first.Fainted) return second;

        // Rundenende, nur wenn beide noch stehen.
        foreach (var f in new[] { first, second })
        {
            if (f.Status == Status.Burn)
            {
                f.Hp = Math.Max(0, f.Hp - Math.Max(1, f.MaxHp / 16));
                log.Add($"{f.Name} burns");
            }
            // Zurückschrecken gilt genau eine Runde. Ohne dieses Löschen setzt der Kämpfer für immer aus.
            if (f.Status == Status.Flinch) f.Status = Status.None;
        }
        // Dauerschaden kann ebenfalls besiegen.
        if (first.Fainted) return second;
        if (second.Fainted) return first;
        return null;
    }
}

// Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet.
class Scripted(params int[] rolls)
{
    private readonly Queue<int> _rolls = new(rolls);
    public int Roll(int n) => _rolls.Count > 0 ? _rolls.Dequeue() : throw new InvalidOperationException("mehr Würfe verlangt als geplant");
    public bool Used => _rolls.Count == 0;
}

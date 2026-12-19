/*
 * Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende
 *
 * Wozu:      Brand, Gift, Schlaf, Lähmung, Verwirrung, Einfrieren und Zurückschrecken folgen alle demselben Schema.
 *            Statt eines switch mit fest verdrahteten Zahlen beschreibt eine Tabelle jeden Effekt, und drei kleine
 *            Funktionen wenden sie an.
 * Ablauf:    1. Auslösen (TryApply): nur wenn das Ziel noch keinen Status hat und der Wurf gelingt.
 *            2. Vor dem eigenen Zug (BeforeTurn): erst Chance auf Aufheben, dann Chance auf Aussetzen,
 *               dann Chance auf Selbsttreffer. Ergebnis: Act, Skip oder SelfHit.
 *            3. Am Rundenende (EndOfRound): Dauerschaden als Bruchteil der Maximal-KP, Dauer herunterzählen,
 *               bei 0 aufheben.
 *            4. Zurückschrecken ist ein Status mit Dauer 1, der nur wirkt, wenn das Ziel in dieser Runde noch nicht dran war.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java (turn, applyEnd, StatusHit), src/Persistierung/Effect.java,
 *            src/Logik/DmgCalc.java (burn, poison) (dort Java)
 * Braucht:   .NET 8 oder neuer (C# 12), keine Pakete.
 * Starten:   dotnet new console -o status && cp statuseffekte-im-kampf.cs status/Program.cs && dotnet run --project status
 * Geprüft:   nein, kein dotnet in der Prüfumgebung (Logik und Demo-Werte entsprechen den ausgeführten Fassungen in
 *            Java, TypeScript, Python und C++ im selben Ordner)
 *
 * Gegenüber dem Original bewusst anders: alle Wahrscheinlichkeiten stehen in der Tabelle (dort nur die Chance fürs
 * Auslösen, der Rest als nackte Zahlen im switch), die Dauer wird wirklich heruntergezählt (dort nie gelesen), und
 * die Verwirrung prüft den Status nach dem Aufheben (sonst trifft sich ein gerade Geheilter noch selbst).
 * Wie ein Zug und eine Runde drumherum aussehen, steht im Eintrag rundenbasiertes-kampfsystem.
 */
using System;
using System.Collections.Generic;

// ---- Demo (Top-Level-Anweisungen müssen in C# vor den Typdeklarationen stehen) -----------------------------------

Func<int, int> none = new Scripted().Roll;   // wirft, sobald doch gewürfelt wird

// Auslösen: Wurf muss unter der Chance liegen, ein vorhandener Status bleibt.
var c = new Combatant("Test");
Check(!Rules.TryApply(c, Effect.Burn, new Scripted(30).Roll), "30 ist nicht < 30");
Check(Rules.TryApply(c, Effect.Burn, new Scripted(29).Roll) && c.Status == Effect.Burn, "29 < 30: Brand");
Check(!Rules.TryApply(c, Effect.Poison, none) && c.Status == Effect.Burn, "zweiter Status prallt ab, ohne Wurf");

// Dauerschaden vom Maximum, nie unter 0.
Check(Rules.EndOfRound(c) == 5 && c.Hp == 75, "Brand: 80 / 16");
var poisoned = With(Effect.Poison);
poisoned.Hp = 4;
Check(Rules.EndOfRound(poisoned) == 10 && poisoned.Hp == 0, "Gift: 80 / 8, bei 0 gekappt");

// Einfrieren: 20 % Auftauen, sonst sicher aussetzen (kein zweiter Wurf).
c = With(Effect.Freeze);
var d = new Scripted(20);
Check(Rules.BeforeTurn(c, d.Roll) == Outcome.Skip && d.Used && c.Status == Effect.Freeze, "bleibt eingefroren");
Check(Rules.BeforeTurn(c, new Scripted(19).Roll) == Outcome.Act && c.Status == Effect.None, "aufgetaut, handelt sofort");

// Lähmung: hebt sich nie auf, lässt in 25 % der Züge aussetzen.
c = With(Effect.Paralyze);
Check(Rules.BeforeTurn(c, new Scripted(24).Roll) == Outcome.Skip, "gelähmt: setzt aus");
Check(Rules.BeforeTurn(c, new Scripted(25).Roll) == Outcome.Act && c.Status == Effect.Paralyze, "handelt, bleibt gelähmt");

// Verwirrung: erst Aufheben (30 %), dann Selbsttreffer (50 %).
c = With(Effect.Confusion);
Check(Rules.BeforeTurn(c, new Scripted(30, 49).Roll) == Outcome.SelfHit, "verwirrt: trifft sich selbst");
Check(Rules.BeforeTurn(c, new Scripted(30, 50).Roll) == Outcome.Act && c.Status == Effect.Confusion, "verwirrt, greift aber normal an");
d = new Scripted(29);
Check(Rules.BeforeTurn(c, d.Roll) == Outcome.Act && d.Used && c.Status == Effect.None, "geheilt: kein Selbsttreffer-Wurf mehr");

// Schlaf mit Dauer 3: auch wer nie aufwacht (Wurf 99), ist nach drei Rundenenden wach.
c = new Combatant("Sleeper");
Check(Rules.TryApply(c, Effect.Sleep, new Scripted(0).Roll) && c.RoundsLeft == 3, "schläft ein");
for (var round = 1; round <= 3; round++)
{
    Check(Rules.BeforeTurn(c, new Scripted(99).Roll) == Outcome.Skip, $"schläft in Runde {round}");
    Rules.EndOfRound(c);
}
Check(c.Status == Effect.None && Rules.BeforeTurn(c, none) == Outcome.Act, "nach 3 Runden wach, ohne Wurf");
Rules.EndOfRound(c);

// Zurückschrecken: wirkt nur auf den, der noch nicht dran war, und nur in dieser Runde.
var fast = new Combatant("Fast");
var slow = new Combatant("Slow");
Check(Rules.BeforeTurn(fast, none) == Outcome.Act, "der Schnelle handelt");
Check(Rules.TryApply(slow, Effect.Flinch, none), "der Langsame war noch nicht dran: schreckt zurück");
Check(Rules.BeforeTurn(slow, none) == Outcome.Skip, "und setzt aus");
Check(!Rules.TryApply(fast, Effect.Flinch, none), "der Schnelle war schon dran: kein Zurückschrecken");
Rules.EndOfRound(fast);
Rules.EndOfRound(slow);
Check(slow.Status == Effect.None && Rules.BeforeTurn(slow, none) == Outcome.Act, "nächste Runde wieder frei");

Console.WriteLine("OK: Statuseffekte");

static void Check(bool cond, string msg)
{
    if (!cond) throw new InvalidOperationException("Assertion: " + msg);
}

static Combatant With(Effect e) => new("Test") { Status = e, RoundsLeft = Rules.Of(e).MaxRounds };

// ---- Regeln --------------------------------------------------------------------------------------------------------

enum Effect { None, Burn, Poison, Freeze, Sleep, Paralyze, Confusion, Flinch }
enum Outcome { Act, Skip, SelfHit }

// Ein Effekt als Daten. Alle Chancen in Prozent, 0 = kommt nicht vor.
// DamageDivisor: Schaden am Rundenende = MaxHp / DamageDivisor. MaxRounds: 0 = hält, bis er aufgehoben wird.
record EffectRule(int ApplyChance, int CureChance, int SkipChance, int SelfHitChance, int DamageDivisor, int MaxRounds);

class Combatant(string name, int maxHp = 80)
{
    public string Name { get; } = name;
    public int MaxHp { get; } = maxHp;
    public int Hp { get; set; } = maxHp;
    public Effect Status { get; set; } = Effect.None;
    public int RoundsLeft { get; set; }             // nur von Bedeutung, wenn der Effekt eine Dauer hat
    public bool ActedThisRound { get; set; }        // für das Zurückschrecken
}

static class Rules
{
    // Ein C#-enum kann keine Felder tragen. Die Tabelle liegt daneben; das Dictionary wirft bei einem Effekt
    // ohne Zeile sofort (KeyNotFoundException), statt still mit Nullen zu rechnen.
    static readonly Dictionary<Effect, EffectRule> Table = new()
    {
        //                        auslösen aufheben aussetzen selbsttreffer schaden dauer
        [Effect.None]      = new( 0,       0,       0,        0,            0,      0),
        [Effect.Burn]      = new( 30,      0,       0,        0,            16,     0),
        [Effect.Poison]    = new( 60,      0,       0,        0,            8,      0),
        [Effect.Freeze]    = new( 20,      20,      100,      0,            0,      0),
        [Effect.Sleep]     = new( 50,      50,      100,      0,            0,      3),
        [Effect.Paralyze]  = new( 25,      0,       25,       0,            0,      0),
        [Effect.Confusion] = new( 50,      30,      0,        50,           0,      5),
        [Effect.Flinch]    = new( 100,     0,       100,      0,            0,      1),
    };

    public static EffectRule Of(Effect e) => Table[e];

    // Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. 0 und 100 würfeln gar nicht erst:
    // das spart Würfe und macht "nie" und "immer" unabhängig von der Zufallsquelle.
    // `dice` ist die Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1 (im Spiel: new Random().Next).
    static bool Chance(int percent, Func<int, int> dice) => percent > 0 && (percent >= 100 || dice(100) < percent);

    static void Cure(Combatant c)
    {
        c.Status = Effect.None;
        c.RoundsLeft = 0;
    }

    // Status auslösen. Ein vorhandener Status wird nie überschrieben.
    public static bool TryApply(Combatant target, Effect effect, Func<int, int> dice)
    {
        if (effect == Effect.None || target.Status != Effect.None) return false;
        // Zurückschrecken heißt "du verlierst deinen Zug in dieser Runde". Wer schon dran war, hat keinen mehr.
        if (effect == Effect.Flinch && target.ActedThisRound) return false;
        if (!Chance(Of(effect).ApplyChance, dice)) return false;
        target.Status = effect;
        target.RoundsLeft = Of(effect).MaxRounds;
        return true;
    }

    // Vor dem eigenen Zug aufrufen. Sagt, ob der Kämpfer handeln darf, aussetzt oder sich selbst trifft.
    public static Outcome BeforeTurn(Combatant c, Func<int, int> dice)
    {
        c.ActedThisRound = true;                    // auch ein ausgesetzter Zug ist verbraucht
        if (Chance(Of(c.Status).CureChance, dice)) Cure(c);
        // Ab hier c.Status frisch lesen: nach dem Aufheben ist er None und alle Chancen sind 0.
        if (Chance(Of(c.Status).SkipChance, dice)) return Outcome.Skip;
        if (Chance(Of(c.Status).SelfHitChance, dice)) return Outcome.SelfHit;
        return Outcome.Act;
    }

    // Am Rundenende für jeden Kämpfer aufrufen. Gibt den Dauerschaden zurück.
    public static int EndOfRound(Combatant c)
    {
        var rule = Of(c.Status);
        var dmg = 0;
        if (rule.DamageDivisor > 0)
        {
            dmg = Math.Max(1, c.MaxHp / rule.DamageDivisor);   // vom MAXIMUM, nicht von den aktuellen KP
            c.Hp = Math.Max(0, c.Hp - dmg);
        }
        if (rule.MaxRounds > 0 && --c.RoundsLeft <= 0) Cure(c);   // Dauer herunterzählen
        c.ActedThisRound = false;
        return dmg;
    }
}

// Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet.
class Scripted(params int[] rolls)
{
    private readonly Queue<int> _rolls = new(rolls);
    public int Roll(int n) => _rolls.Count > 0 ? _rolls.Dequeue() : throw new InvalidOperationException("mehr Würfe verlangt als geplant");
    public bool Used => _rolls.Count == 0;
}

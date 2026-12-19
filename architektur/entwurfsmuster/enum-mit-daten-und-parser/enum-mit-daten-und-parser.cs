/*
 * Enum mit Feldern und Parser aus Freitext
 * Wozu:      Eine feste Menge von Werten (hier Statuseffekte), bei der jeder Wert eigene Daten trägt
 *            (Chance, Dauer, Schaden). C#-Enums sind nur benannte Zahlen; die Daten liegen deshalb in
 *            einem Dictionary, erreichbar über Erweiterungsmethoden (effect.Data(), effect.Describe()).
 * Ablauf:    1. enum Effect deklarieren.
 *            2. Dictionary<Effect, EffectData> als Tabelle; ein statischer Konstruktor prüft Vollständigkeit.
 *            3. Erweiterungsmethode Data() schlägt nach.
 *            4. Parse(text): Stichwortliste in fester Reihenfolge, erster Treffer gewinnt, sonst Effect.None.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Effect.java (dort als Java-Enum mit Konstruktor)
 * Braucht:   .NET 8 (C# 12)
 * Starten:   dotnet new console -o demo && cp enum-mit-daten-und-parser.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Diagnostics;

// Top-Level-Anweisungen müssen vor den Typdeklarationen stehen.
Check(Effects.Parse("May BURN the target.") == Effect.Burn, "Groß-/Kleinschreibung egal");
Check(Effects.Parse("Deals damage.") == Effect.None, "kein Stichwort -> None");
Check(Effects.Parse(null) == Effect.None, "null -> None");
Check(Effects.Parse("May poison or burn.") == Effect.Burn, "Tabellenreihenfolge entscheidet");
Check(Effect.Burn.Data().Chance == 30, "Daten hängen am Wert");
Check(Enum.TryParse<Effect>("Poison", out var parsed) && parsed == Effect.Poison, "exakter Name");
Check(Effect.Flinch.Describe() == "verliert eine Runde", "switch-Ausdruck");
foreach (var e in Enum.GetValues<Effect>())
    Console.WriteLine($"{e,-7} {e.Data()}  {e.Describe()}");
Console.WriteLine("ok");

// Eigene Prüfung statt Debug.Assert: das wird im Release-Build entfernt.
static void Check(bool condition, string what)
{
    if (!condition) throw new InvalidOperationException(what);
}

public enum Effect { None, Burn, Freeze, Flinch, Poison }

// record struct: unveränderlich, Wertvergleich und ToString() geschenkt.
public readonly record struct EffectData(int Chance, int Duration, double Damage);

public static class Effects
{
    private static readonly Dictionary<Effect, EffectData> Table = new()
    {
        [Effect.None] = new(0, 0, 0),
        [Effect.Burn] = new(30, 100, 0.0625),
        [Effect.Freeze] = new(20, 100, 0),
        [Effect.Flinch] = new(100, 1, 0),
        [Effect.Poison] = new(60, 3, 0.125),
    };

    // Reihenfolge hat Bedeutung: "may poison or burn" enthält zwei Stichwörter, der frühere Eintrag gewinnt.
    private static readonly (string Keyword, Effect Effect)[] Keywords =
    {
        ("freeze", Effect.Freeze),
        ("flinch", Effect.Flinch),
        ("burn", Effect.Burn),
        ("poison", Effect.Poison),
    };

    // Der Compiler prüft nicht, ob die Tabelle jeden Enum-Wert enthält. Diese Prüfung läuft einmal
    // beim ersten Zugriff und meldet eine vergessene Zeile sofort statt irgendwann als KeyNotFoundException.
    // (Statische Feldinitialisierer laufen in Textreihenfolge VOR dem statischen Konstruktor.)
    static Effects()
    {
        foreach (var e in Enum.GetValues<Effect>())
            if (!Table.ContainsKey(e)) throw new InvalidOperationException($"Keine Daten für {e}");
    }

    public static EffectData Data(this Effect effect) => Table[effect];

    // Fallstrick: Stichwortsuche im Freitext ist brüchig ("cannot be burned" ergäbe Burn).
    // Bestimmt man das Datenformat selbst, lieber den Namen speichern und Enum.TryParse nehmen.
    public static Effect Parse(string? text)
    {
        if (text is null) return Effect.None;
        foreach (var (keyword, effect) in Keywords)
            // OrdinalIgnoreCase: unabhängig von der Kultur des Rechners (türkisches I).
            if (text.Contains(keyword, StringComparison.OrdinalIgnoreCase)) return effect;
        return Effect.None;
    }

    // Fallstrick: Ein C#-Enum kann jeden int enthalten ((Effect)99 ist gültig). Deshalb braucht der
    // switch-Ausdruck einen Auffangfall; er wirft, statt einen falschen Text zu liefern.
    public static string Describe(this Effect effect) => effect switch
    {
        Effect.None => "kein Effekt",
        Effect.Burn or Effect.Poison => $"Schaden über {effect.Data().Duration} Runden",
        Effect.Freeze => "setzt aus",
        Effect.Flinch => "verliert eine Runde",
        _ => throw new UnreachableException($"Unbekannter Effekt {(int)effect}"),
    };
}

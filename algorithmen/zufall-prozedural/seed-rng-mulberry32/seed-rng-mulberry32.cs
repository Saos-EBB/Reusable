/*
 * Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL
 *
 * Wozu:      Für erzeugte Karten, Tests mit Zufall oder "alle spielen dieselbe Runde" braucht man einen
 *            Generator, der aus demselben Seed immer dieselbe Zahlenfolge liefert, und einen Weg, aus
 *            einem Start-Seed beliebig viele weitere Seeds abzuleiten (Karte 1, Karte 2, Versuch 3 …).
 *            new Random(seed) kann das auch, aber die Folge ist nicht über .NET-Versionen hinweg
 *            zugesichert, und ein Client in TypeScript kann sie nicht nachrechnen. Mit mulberry32
 *            rechnen Server und Browser dieselbe Karte aus.
 * Ablauf:    1. new SeededRng(seed): Next() gibt bei jedem Aufruf eine Zahl in [0, 1)
 *               (mulberry32: ein 32-Bit-Zähler, dessen Wert durchgemischt wird).
 *            2. Helfer darauf: Range (Kommazahl), NextInt (beide Grenzen inklusive), Pick, Chance.
 *            3. MixSeed(teile...) macht per FNV-1a-Hash aus Text und Zahlen einen neuen Seed.
 *            4. SeedFromUrl liest ?seed=<n>; ohne gültigen Wert 0 = "kein fester Seed, selbst würfeln".
 *            5. Der Generator wird an alle Methoden durchgereicht, die Zufall brauchen.
 * Herkunft:  AoeGrinder: src/mapgen/rng.ts, tests/rng.test.ts; eigenes Projekt (privat): PainInTextForm/test/seed.ts;
 *            eigenes Projekt (privat): src/ct/dots.ts (mulberry); dort TypeScript
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung (erwartete Ausgabe wie in den anderen Fassungen, erste
 *            Zeilen: first=546706134,278608789,931236917 und mix=2037677191,3029907482,2166136261)
 *
 * Fallstricke:
 * - Die Reihenfolge der Next()-Aufrufe ist Teil des Formats. Ein zusätzlicher Aufruf mitten im Generator
 *   verschiebt alles danach: alte Seeds ergeben dann andere Karten. Die festen Werte in der Demo sind
 *   deshalb als Test gedacht, der nie rot werden darf.
 * - Nirgends daneben Random.Shared verwenden, sonst ist der Lauf nicht mehr nachspielbar.
 * - Nicht für Sicherheit (Tokens, Passwörter): dafür System.Security.Cryptography.RandomNumberGenerator.
 */

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

public sealed class SeededRng
{
    private uint _state;

    public SeededRng(uint seed) => _state = seed;

    /// <summary>0 &lt;= x &lt; 1. unchecked: der Überlauf ist gewollt, auch wenn das Projekt sonst
    /// mit Überlaufprüfung (CheckForOverflowUnderflow) baut.</summary>
    public double Next()
    {
        unchecked
        {
            _state += 0x6d2b79f5u;
            uint t = _state;
            t = (t ^ (t >> 15)) * (t | 1u);
            t ^= t + (t ^ (t >> 7)) * (t | 61u);
            return (t ^ (t >> 14)) / 4294967296.0; // durch 2^32: die 1 wird nie erreicht
        }
    }

    /// <summary>a &lt;= x &lt; b</summary>
    public double Range(double a, double b) => a + Next() * (b - a);

    /// <summary>a … b, beide inklusive (+1, damit b selbst vorkommt). Random.Next(a, b) schließt b dagegen aus.</summary>
    public int NextInt(int a, int b) => (int)Math.Floor(a + Next() * (b - a + 1));

    public T Pick<T>(IReadOnlyList<T> items)
    {
        if (items.Count == 0) throw new ArgumentException("Pick: leere Liste", nameof(items));
        return items[(int)Math.Floor(Next() * items.Count)];
    }

    /// <summary>true mit Wahrscheinlichkeit p</summary>
    public bool Chance(double p) => Next() < p;

    /// <summary>
    /// FNV-1a über die mit "|" verbundenen Teile. Das Trennzeichen sorgt dafür, dass ("ab", "c") und
    /// ("a", "bc") verschiedene Seeds ergeben. Gehasht werden die UTF-8-Bytes, damit Umlaute in jeder
    /// Sprache denselben Seed ergeben. Nur Text und ganze Zahlen übergeben. string.GetHashCode() taugt
    /// hierfür nicht: es ist bei jedem Programmstart anders gesalzen.
    /// </summary>
    public static uint MixSeed(params object[] parts)
    {
        // InvariantCulture: Zahlen sollen unabhängig von der Spracheinstellung des Rechners gleich aussehen.
        string joined = string.Join("|", parts.Select(p => Convert.ToString(p, CultureInfo.InvariantCulture)));
        uint h = 2166136261u;
        unchecked
        {
            foreach (byte b in Encoding.UTF8.GetBytes(joined))
            {
                h ^= b;
                h *= 16777619u;
            }
        }
        return h;
    }

    /// <summary>
    /// ?seed=&lt;n&gt; aus dem Query-Teil einer Adresse. Nur 1 bis 9 Ziffern gelten; alles andere ergibt
    /// 0 = kein fester Seed. Bei doppeltem Parameter zählt der erste. Von Hand geprüft statt mit
    /// uint.TryParse, das auch Leerzeichen und ein Pluszeichen durchließe.
    /// </summary>
    public static uint SeedFromUrl(string search)
    {
        foreach (string pair in search.TrimStart('?').Split('&'))
        {
            if (!pair.StartsWith("seed=", StringComparison.Ordinal)) continue;
            string raw = pair.Substring(5);
            bool valid = raw.Length is >= 1 and <= 9 && raw.All(ch => ch >= '0' && ch <= '9');
            return valid ? uint.Parse(raw, CultureInfo.InvariantCulture) : 0;
        }
        return 0;
    }
}

public static class Program
{
    /// <summary>Eine Methode mit Zufall bekommt den Generator als Parameter, statt selbst zu würfeln.</summary>
    private static string BuildRow(SeededRng rng, int length)
    {
        var row = new StringBuilder();
        for (int i = 0; i < length; i++) row.Append(rng.Chance(0.2) ? "#" : rng.Pick(new[] { ".", ".", "~" }));
        return row.ToString();
    }

    public static void Main()
    {
        var fixedRng = new SeededRng(4242);
        var first = new List<long>();
        for (int i = 0; i < 3; i++) first.Add((long)Math.Floor(fixedRng.Next() * 1e9 + 0.5)); // Math.Round rundet ,5 zur geraden Zahl
        Console.WriteLine("first=" + string.Join(",", first));
        Check(string.Join(",", first) == "546706134,278608789,931236917", "feste Werte mulberry32 (dürfen sich nie ändern)");

        uint[] mixed = { SeededRng.MixSeed("wald", 4242, 0), SeededRng.MixSeed(4242, "portal", 1), SeededRng.MixSeed() };
        Console.WriteLine("mix=" + string.Join(",", mixed));
        Check(string.Join(",", mixed) == "2037677191,3029907482,2166136261", "feste Werte FNV-1a (dürfen sich nie ändern)");
        Check(SeededRng.MixSeed("ab", "c") != SeededRng.MixSeed("a", "bc"), "Trennzeichen hält die Teile auseinander");

        var rng = new SeededRng(7);
        var dice = new List<int>();
        for (int i = 0; i < 8; i++) dice.Add(rng.NextInt(1, 6));
        string picked = rng.Pick(new[] { "a", "b", "c" });
        bool coin = rng.Chance(0.5);
        long ranged = (long)Math.Floor(rng.Range(-3, 5) * 1000);
        Console.WriteLine($"dice={string.Join(",", dice)} pick={picked} chance={(coin ? "true" : "false")} range={ranged}");
        Check(dice.All(d => d >= 1 && d <= 6), "NextInt bleibt in den Grenzen");
        Check(ranged >= -3000 && ranged < 5000, "Range bleibt in den Grenzen");

        // Ein Start-Seed, daraus je Karte ein eigener Seed: derselbe Start-Seed spielt denselben Lauf nach.
        const uint runSeed = 4242;
        List<string> rows = Enumerable.Range(1, 3).Select(n => BuildRow(new SeededRng(SeededRng.MixSeed(runSeed, "map", n)), 16)).ToList();
        Console.WriteLine("maps=" + string.Join("|", rows));
        Check(BuildRow(new SeededRng(SeededRng.MixSeed(runSeed, "map", 1)), 16) == rows[0], "gleicher Seed, gleiche Karte");
        Check(rows.Distinct().Count() == 3, "abgeleitete Seeds ergeben verschiedene Karten");

        var fromUrl = new[] { "?seed=4242", "?seed=abc", "?other=1", "?seed=-5", "" }.Select(SeededRng.SeedFromUrl);
        Console.WriteLine("url=" + string.Join(",", fromUrl));
        Check(string.Join(",", fromUrl) == "4242,0,0,0,0", "Seed aus der URL");

        bool threw = false;
        try { rng.Pick(Array.Empty<int>()); } catch (ArgumentException) { threw = true; }
        Check(threw, "Pick auf leerer Liste wirft");
        Console.WriteLine("ok");
    }

    // Debug.Assert verschwindet im Release-Build, deshalb eine eigene Prüfung.
    private static void Check(bool condition, string what)
    {
        if (!condition) throw new InvalidOperationException($"Prüfung fehlgeschlagen: {what}");
    }
}

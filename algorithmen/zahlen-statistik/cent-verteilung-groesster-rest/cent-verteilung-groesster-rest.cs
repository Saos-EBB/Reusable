/*
 * Beträge centgenau verteilen (Methode des größten Rests) (C#-Fassung)
 *
 * Wozu:      Einen Geldbetrag proportional aufteilen (Versandkosten auf Steuersätze, Rabatt auf Positionen),
 *            ohne dass durch Runden ein Cent fehlt oder zu viel ist.
 * Ablauf:    1. Jeden Anteil ganzzahlig ABRUNDEN: total * gewicht / summe (long-Division).
 *            2. Rest = total minus Summe der abgerundeten Anteile.
 *            3. Die Rest-Cents einzeln an die Teile mit dem größten Divisionsrest geben; bei Gleichstand
 *               gewinnt der kleinere Index.
 *            4. Darauf aufbauend: MwSt aus Brutto herausrechnen, Netto als Differenz.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.ts (TypeScript-Original)
 * Braucht:   .NET 6 oder neuer.
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann: dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Collections.Generic;
using System.Linq;

public record Line(long GrossCents, int VatRate);
public record VatRow(int Rate, long GrossCents, long NetCents, long VatCents);

public static class Money
{
    // Geld als ganze Cents in long. (decimal wäre in C# die Alternative für Beträge mit Nachkommastellen;
    // das Verteilproblem bleibt dasselbe, sobald auf Cent gerundet werden muss.)
    public static long[] Distribute(long total, IReadOnlyList<long> weights)
    {
        if (total < 0 || weights.Any(w => w < 0))
            throw new ArgumentException("Betrag und Gewichte müssen >= 0 sein");
        if (weights.Count == 0)
        {
            if (total != 0) throw new ArgumentException("Betrag ohne Empfänger"); // ginge sonst verloren
            return Array.Empty<long>();
        }

        var sum = weights.Sum();
        var parts = new long[weights.Count];
        if (sum == 0) // alle Gewichte 0: nicht durch 0 teilen, alles dem ersten Teil geben
        {
            parts[0] = total;
            return parts;
        }

        var remainders = new long[weights.Count];
        var rest = total;
        for (var i = 0; i < weights.Count; i++)
        {
            // checked: Überlauf wirft OverflowException, statt still falsch zu rechnen.
            var product = checked(total * weights[i]);
            parts[i] = Math.DivRem(product, sum, out remainders[i]);
            rest -= parts[i];
        }

        // Größter Rest zuerst, bei Gleichstand der kleinere Index. OrderBy ist zwar stabil,
        // ThenBy macht die Regel aber sichtbar und unabhängig davon.
        var order = Enumerable.Range(0, weights.Count)
            .OrderByDescending(i => remainders[i])
            .ThenBy(i => i);
        foreach (var i in order.Take((int)rest)) parts[i]++;
        return parts;
    }

    // MwSt-Anteil im Bruttobetrag: brutto * satz / (100 + satz), kaufmännisch gerundet.
    // Ganzzahlig statt Math.Round: das rundet ohne Angabe .5 zur geraden Zahl (Banker's Rounding).
    public static long VatOf(long grossCents, int ratePercent)
    {
        long divisor = 100 + ratePercent;
        return (2 * grossCents * ratePercent + divisor) / (2 * divisor);
    }

    // Versand ist Nebenleistung und teilt sich im Verhältnis der Warenwerte auf die Steuersätze auf.
    public static List<VatRow> VatBreakdown(IEnumerable<Line> lines, long shippingCents)
    {
        var groups = lines.GroupBy(l => l.VatRate)
            .Select(g => (Rate: g.Key, Gross: g.Sum(l => l.GrossCents)))
            .OrderByDescending(g => g.Rate)
            .ToList();
        var shipping = Distribute(shippingCents, groups.Select(g => g.Gross).ToList());

        return groups.Select((g, i) =>
        {
            var gross = g.Gross + shipping[i];
            var vat = VatOf(gross, g.Rate);
            // Netto NIE getrennt runden, sondern als Differenz bilden: nur so gilt netto + mwst = brutto.
            return new VatRow(g.Rate, gross, gross - vat, vat);
        }).ToList();
    }
}

public static class Program
{
    public static void Main()
    {
        Expect(Money.Distribute(100, new long[] { 1, 1, 1 }), 34, 33, 33);
        Expect(Money.Distribute(10, new long[] { 1, 1, 1, 1 }), 3, 3, 2, 2); // Gleichstand: kleinere Indizes zuerst
        Expect(Money.Distribute(490, new long[] { 1000, 0 }), 490, 0);
        Expect(Money.Distribute(7, new long[] { 0, 0 }), 7, 0);
        Expect(Money.Distribute(0, new long[] { 1, 2 }), 0, 0);

        var random = new Random(12345); // fester Seed: der Test ist wiederholbar
        for (var run = 0; run < 2000; run++)
        {
            var weights = Enumerable.Range(0, 1 + random.Next(6)).Select(_ => (long)random.Next(5000)).ToArray();
            long total = random.Next(100_000);
            if (Money.Distribute(total, weights).Sum() != total) throw new Exception("Summe geht nicht auf");
        }

        if (Money.VatOf(1190, 19) != 190) throw new Exception("MwSt falsch");
        var rows = Money.VatBreakdown(new[] { new Line(1000, 19), new Line(500, 7) }, 490);
        // Records vergleichen ihre Werte, SequenceEqual reicht deshalb.
        if (!rows.SequenceEqual(new[] { new VatRow(19, 1327, 1115, 212), new VatRow(7, 663, 620, 43) }))
            throw new Exception("Aufteilung falsch");
        Console.WriteLine("ok");
    }

    private static void Expect(long[] actual, params long[] expected)
    {
        if (!actual.SequenceEqual(expected))
            throw new Exception($"erwartet [{string.Join(", ", expected)}], bekommen [{string.Join(", ", actual)}]");
    }
}

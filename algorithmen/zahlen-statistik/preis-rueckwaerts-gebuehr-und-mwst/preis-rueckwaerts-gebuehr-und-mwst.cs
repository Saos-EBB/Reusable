/*
 * Preis rückwärts rechnen: Wunschbetrag rein, Verkaufspreis raus (nach Zahlungsgebühr und MwSt), dazu der
 * effektive Stundenlohn (C#-Fassung)
 *
 * Wozu:      Kosten und Wunsch-Stundenlohn sind bekannt; gesucht ist der Bruttopreis, bei dem nach MwSt und
 *            Zahlungsgebühr (Prozent plus Fixbetrag) genau das übrig bleibt. Umgekehrt: Was bleibt bei einem
 *            festen Preis pro Stunde?
 * Ablauf:    1. Netto-Wunsch = (Material + Arbeitszeit * Stundenlohn + Verpackung) * (1 + Aufschlag).
 *            2. Vom Preis p bleibt p / (1 + v) - (p * g + fix); nach p aufgelöst:
 *               p = (Netto + fix) / (1 / (1 + v) - g), dann auf den Rundungsschritt aufrunden.
 *            3. Aufschlüsselung eines festen Preises bis zum effektiven Stundenlohn.
 *            Alles in Cent.
 * Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/price-calc.ts (TypeScript, hier nach C# übertragen;
 *            Vorschlagsformel exakt umgekehrt statt MwSt vor der Gebühr)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Erwartete Ausgabe wie die
 *            anderen Fassungen, erste Zeile: Netto-Wunsch 35,64 € -> Preis 44,00 € (bleibt 36,06 €)
 *
 * Gebührensätze sind Beispielwerte: den eigenen Vertrag eintragen. Kleinunternehmer ohne MwSt: vatPct = 0.
 * Math.Round rundet in .NET halb auf gerade (Banker's Rounding); für dieselben Cents wie in JS steht unten
 * JsRound (halb nach oben).
 */
#nullable enable
using System;
using System.Globalization;

public record Fee(double Pct, long FixedCents);

/// <param name="HourlyCents">gewünschter Stundenlohn</param>
/// <param name="MarginPct">Aufschlag für Rücklagen (Werkzeug, Ausschuss, Proben)</param>
public record PriceInput(long MaterialCents, long Minutes, long HourlyCents, long PackagingCents, double MarginPct);

/// <param name="Labor">tatsächlich für die Arbeit, höchstens wie geplant</param>
/// <param name="Reserve">was darüber hinaus bleibt</param>
/// <param name="EffectiveHourlyCents">null ohne Arbeitszeit</param>
public record Breakdown(long Fees, long Vat, long Material, long Packaging, long Labor, long Reserve, long? EffectiveHourlyCents);

public static class PriceBackwards
{
    static long JsRound(double x) => (long)Math.Floor(x + 0.5);

    public static long LaborCents(PriceInput c) => JsRound(c.Minutes / 60.0 * c.HourlyCents);

    /// <summary>Was vom Preis netto übrig bleiben soll.</summary>
    public static double TargetNetCents(PriceInput c) =>
        (c.MaterialCents + LaborCents(c) + c.PackagingCents) * (1 + c.MarginPct / 100);

    /// <summary>Was von einem Bruttopreis nach MwSt und Gebühr bleibt (ungerundet).</summary>
    public static double KeptCents(double price, double vatPct, Fee fee) =>
        price / (1 + vatPct / 100) - (price * fee.Pct / 100 + fee.FixedCents);

    /// <summary>Kleinster Preis (aufgerundet auf stepCents), bei dem mindestens der Netto-Wunsch bleibt.</summary>
    public static long SuggestPrice(PriceInput c, double vatPct, Fee fee, long stepCents = 100)
    {
        double keepShare = 1 / (1 + vatPct / 100) - fee.Pct / 100;
        if (!(keepShare > 0)) throw new ArgumentOutOfRangeException(nameof(fee), "Gebühr und MwSt fressen den ganzen Preis");
        double exact = (TargetNetCents(c) + fee.FixedCents) / keepShare;
        return (long)Math.Ceiling(exact / stepCents - 1e-9) * stepCents; // 1e-9: 1500.0000000001 nicht auf 1600 heben
    }

    public static Breakdown MakeBreakdown(PriceInput c, long priceCents, double vatPct, Fee fee)
    {
        long fees = JsRound(priceCents * fee.Pct / 100 + fee.FixedCents);
        long vat = JsRound(priceCents - priceCents / (1 + vatPct / 100));
        long forWork = priceCents - fees - vat - c.MaterialCents - c.PackagingCents;
        long planned = LaborCents(c);
        return new Breakdown(fees, vat, c.MaterialCents, c.PackagingCents,
            Math.Max(0, Math.Min(planned, forWork)), Math.Max(0, forWork - planned),
            c.Minutes > 0 ? JsRound(forWork / (c.Minutes / 60.0)) : null);
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    static string Euro(double cents) =>
        (cents / 100).ToString("F2", CultureInfo.InvariantCulture).Replace('.', ',') + " €";

    public static void Main()
    {
        var FEE = new Fee(1.5, 25); // Beispielwert
        var item = new PriceInput(840, 75, 1800, 150, 10);
        const double VAT = 19;

        double net = TargetNetCents(item);
        long price = SuggestPrice(item, VAT, FEE);
        Console.WriteLine($"Netto-Wunsch {Euro(net)} -> Preis {Euro(price)} (bleibt {Euro(KeptCents(price, VAT, FEE))})");
        Check(KeptCents(price, VAT, FEE) >= net, "beim Vorschlag bleibt mindestens der Wunsch");
        Check(KeptCents(price - 100, VAT, FEE) < net, "ein Euro weniger reicht nicht (kleinster Preis)");
        long exact = SuggestPrice(item, VAT, FEE, 1);
        Check(Math.Abs(KeptCents(exact, VAT, FEE) - net) < 1, "auf den Cent genau umgekehrt");

        // Die Formel aus der Quelle: MwSt auf den Betrag vor der Gebühr. Ohne Aufrunden bleibt zu wenig.
        double naive = (net * (1 + VAT / 100) + FEE.FixedCents) / (1 - FEE.Pct / 100);
        Console.WriteLine($"ohne Rundung: exakt {Euro(exact)}, Quell-Formel {Euro(JsRound(naive))} (bleibt {Euro(KeptCents(naive, VAT, FEE))})");
        Check(KeptCents(naive, VAT, FEE) < net, "Quell-Formel liegt knapp darunter");

        foreach (long p in new long[] { price, 3500, 2500 })
        {
            var b = MakeBreakdown(item, p, VAT, FEE);
            Console.WriteLine($"{Euro(p)}: Gebühr {Euro(b.Fees)}, MwSt {Euro(b.Vat)}, Arbeit {Euro(b.Labor)}, Rücklage {Euro(b.Reserve)}, Stundenlohn {Euro(b.EffectiveHourlyCents!.Value)}");
        }
        Check(MakeBreakdown(item, price, VAT, FEE).EffectiveHourlyCents >= item.HourlyCents, "beim Vorschlag mindestens der Wunsch-Stundenlohn");
        Check(MakeBreakdown(item, 2500, VAT, FEE).EffectiveHourlyCents < item.HourlyCents, "zu billig: weniger pro Stunde");
        Check(MakeBreakdown(item with { Minutes = 0 }, 2500, VAT, FEE).EffectiveHourlyCents == null, "ohne Arbeitszeit kein Stundenlohn");
        Check(SuggestPrice(item with { Minutes = 0, MaterialCents = 0, PackagingCents = 0 }, 0, new Fee(0, 0)) == 0, "nichts kostet nichts");
        Console.WriteLine("ok");
    }
}

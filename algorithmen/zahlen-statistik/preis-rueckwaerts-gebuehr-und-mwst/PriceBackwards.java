/*
 * Preis rückwärts rechnen: Wunschbetrag rein, Verkaufspreis raus (nach Zahlungsgebühr und MwSt), dazu der
 * effektive Stundenlohn (Java-Fassung)
 *
 * Wozu:      Kosten und Wunsch-Stundenlohn sind bekannt; gesucht ist der Bruttopreis, bei dem nach MwSt und
 *            Zahlungsgebühr (Prozent plus Fixbetrag) genau das übrig bleibt. Umgekehrt: Was bleibt bei einem
 *            festen Preis pro Stunde?
 * Ablauf:    1. Netto-Wunsch = (Material + Arbeitszeit * Stundenlohn + Verpackung) * (1 + Aufschlag).
 *            2. Vom Preis p bleibt p / (1 + v) - (p * g + fix); nach p aufgelöst:
 *               p = (Netto + fix) / (1 / (1 + v) - g), dann auf den Rundungsschritt aufrunden.
 *            3. Aufschlüsselung eines festen Preises bis zum effektiven Stundenlohn.
 *            Alles in Cent.
 * Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/price-calc.ts (TypeScript, hier nach Java übertragen;
 *            Vorschlagsformel exakt umgekehrt statt MwSt vor der Gebühr)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java PriceBackwards.java
 * Geprüft:   ja, am 2026-12-02 mit java PriceBackwards.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung
 *
 * Gebührensätze sind Beispielwerte: den eigenen Vertrag eintragen. Kleinunternehmer ohne MwSt: vatPct = 0.
 */
import java.util.Locale;

public class PriceBackwards {

    record Fee(double pct, long fixedCents) {}

    record PriceInput(long materialCents, long minutes, long hourlyCents, long packagingCents, double marginPct) {
        PriceInput withMinutes(long m) { return new PriceInput(materialCents, m, hourlyCents, packagingCents, marginPct); }
    }

    /** Wie Math.round in JS (halb nach oben); Javas Math.round macht dasselbe, hier nur ausdrücklich. */
    static long jsRound(double x) { return (long) Math.floor(x + 0.5); }

    static long laborCents(PriceInput c) { return jsRound(c.minutes() / 60.0 * c.hourlyCents()); }

    /** Was vom Preis netto übrig bleiben soll. */
    static double targetNetCents(PriceInput c) {
        return (c.materialCents() + laborCents(c) + c.packagingCents()) * (1 + c.marginPct() / 100);
    }

    /** Was von einem Bruttopreis nach MwSt und Gebühr bleibt (ungerundet). */
    static double keptCents(double price, double vatPct, Fee fee) {
        return price / (1 + vatPct / 100) - (price * fee.pct() / 100 + fee.fixedCents());
    }

    /** Kleinster Preis (aufgerundet auf stepCents), bei dem mindestens der Netto-Wunsch bleibt. */
    static long suggestPrice(PriceInput c, double vatPct, Fee fee, long stepCents) {
        double keepShare = 1 / (1 + vatPct / 100) - fee.pct() / 100;
        if (!(keepShare > 0)) throw new IllegalArgumentException("Gebühr und MwSt fressen den ganzen Preis");
        double exact = (targetNetCents(c) + fee.fixedCents()) / keepShare;
        return (long) Math.ceil(exact / stepCents - 1e-9) * stepCents; // 1e-9: 1500.0000000001 nicht auf 1600 heben
    }

    static long suggestPrice(PriceInput c, double vatPct, Fee fee) { return suggestPrice(c, vatPct, fee, 100); }

    /** labor: tatsächlich für die Arbeit, höchstens wie geplant; reserve: was darüber hinaus bleibt;
     *  effectiveHourlyCents: null ohne Arbeitszeit. */
    record Breakdown(long fees, long vat, long material, long packaging, long labor, long reserve,
                     Long effectiveHourlyCents) {}

    static Breakdown breakdown(PriceInput c, long priceCents, double vatPct, Fee fee) {
        long fees = jsRound(priceCents * fee.pct() / 100 + fee.fixedCents());
        long vat = jsRound(priceCents - priceCents / (1 + vatPct / 100));
        long forWork = priceCents - fees - vat - c.materialCents() - c.packagingCents();
        long planned = laborCents(c);
        return new Breakdown(fees, vat, c.materialCents(), c.packagingCents(),
                Math.max(0, Math.min(planned, forWork)), Math.max(0, forWork - planned),
                c.minutes() > 0 ? jsRound(forWork / (c.minutes() / 60.0)) : null);
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    static String euro(double cents) {
        return String.format(Locale.ROOT, "%.2f", cents / 100).replace('.', ',') + " €";
    }

    public static void main(String[] args) {
        Fee FEE = new Fee(1.5, 25); // Beispielwert
        PriceInput item = new PriceInput(840, 75, 1800, 150, 10);
        double VAT = 19;

        double net = targetNetCents(item);
        long price = suggestPrice(item, VAT, FEE);
        System.out.println("Netto-Wunsch " + euro(net) + " -> Preis " + euro(price) + " (bleibt "
                + euro(keptCents(price, VAT, FEE)) + ")");
        check(keptCents(price, VAT, FEE) >= net, "beim Vorschlag bleibt mindestens der Wunsch");
        check(keptCents(price - 100, VAT, FEE) < net, "ein Euro weniger reicht nicht (kleinster Preis)");
        long exact = suggestPrice(item, VAT, FEE, 1);
        check(Math.abs(keptCents(exact, VAT, FEE) - net) < 1, "auf den Cent genau umgekehrt");

        // Die Formel aus der Quelle: MwSt auf den Betrag vor der Gebühr. Ohne Aufrunden bleibt zu wenig.
        double naive = (net * (1 + VAT / 100) + FEE.fixedCents()) / (1 - FEE.pct() / 100);
        System.out.println("ohne Rundung: exakt " + euro(exact) + ", Quell-Formel " + euro(jsRound(naive))
                + " (bleibt " + euro(keptCents(naive, VAT, FEE)) + ")");
        check(keptCents(naive, VAT, FEE) < net, "Quell-Formel liegt knapp darunter");

        for (long p : new long[] {price, 3500, 2500}) {
            Breakdown b = breakdown(item, p, VAT, FEE);
            System.out.println(euro(p) + ": Gebühr " + euro(b.fees()) + ", MwSt " + euro(b.vat()) + ", Arbeit "
                    + euro(b.labor()) + ", Rücklage " + euro(b.reserve()) + ", Stundenlohn "
                    + euro(b.effectiveHourlyCents()));
        }
        check(breakdown(item, price, VAT, FEE).effectiveHourlyCents() >= item.hourlyCents(),
                "beim Vorschlag mindestens der Wunsch-Stundenlohn");
        check(breakdown(item, 2500, VAT, FEE).effectiveHourlyCents() < item.hourlyCents(), "zu billig: weniger pro Stunde");
        check(breakdown(item.withMinutes(0), 2500, VAT, FEE).effectiveHourlyCents() == null, "ohne Arbeitszeit kein Stundenlohn");
        PriceInput nothing = new PriceInput(0, 0, item.hourlyCents(), 0, item.marginPct());
        check(suggestPrice(nothing, 0, new Fee(0, 0)) == 0, "nichts kostet nichts");
        System.out.println("ok");
    }
}

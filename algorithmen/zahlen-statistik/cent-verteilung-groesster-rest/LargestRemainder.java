/*
 * Beträge centgenau verteilen (Methode des größten Rests) (Java-Fassung)
 *
 * Wozu:      Einen Geldbetrag proportional aufteilen (Versandkosten auf Steuersätze, Rabatt auf Positionen),
 *            ohne dass durch Runden ein Cent fehlt oder zu viel ist.
 * Ablauf:    1. Jeden Anteil ganzzahlig ABRUNDEN: total * gewicht / summe (long-Division).
 *            2. Rest = total minus Summe der abgerundeten Anteile.
 *            3. Die Rest-Cents einzeln an die Teile mit dem größten Divisionsrest geben; bei Gleichstand
 *               gewinnt der kleinere Index.
 *            4. Darauf aufbauend: MwSt aus Brutto herausrechnen, Netto als Differenz.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.ts (TypeScript-Original)
 * Braucht:   nichts (JDK 16+ wegen record; geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out LargestRemainder.java && java -cp /tmp/out LargestRemainder
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.TreeMap;
import java.util.stream.IntStream;

public class LargestRemainder {

    /** Geld immer als ganze Cents in long, nie als double (0.1 + 0.2 != 0.3). */
    static long[] distribute(long total, long[] weights) {
        if (total < 0 || Arrays.stream(weights).anyMatch(w -> w < 0)) {
            throw new IllegalArgumentException("Betrag und Gewichte müssen >= 0 sein");
        }
        if (weights.length == 0) {
            if (total != 0) throw new IllegalArgumentException("Betrag ohne Empfänger"); // ginge sonst verloren
            return new long[0];
        }
        long sum = Arrays.stream(weights).sum();
        long[] parts = new long[weights.length];
        if (sum == 0) { // alle Gewichte 0: nicht durch 0 teilen, alles dem ersten Teil geben
            parts[0] = total;
            return parts;
        }

        long[] remainders = new long[weights.length];
        long rest = total;
        for (int i = 0; i < weights.length; i++) {
            // multiplyExact wirft bei Überlauf, statt still falsch zu rechnen.
            long product = Math.multiplyExact(total, weights[i]);
            parts[i] = product / sum;      // für nichtnegative Zahlen ist "/" das Abrunden
            remainders[i] = product % sum;
            rest -= parts[i];
        }

        // Größter Rest zuerst, bei Gleichstand der kleinere Index. Der zweite Schlüssel macht das
        // Ergebnis eindeutig; boxed(), weil sich int[] nicht mit einem Comparator sortieren lässt.
        List<Integer> order = IntStream.range(0, weights.length).boxed()
                .sorted(Comparator.<Integer>comparingLong(i -> -remainders[i]).thenComparing(i -> i))
                .toList();
        for (int k = 0; k < rest; k++) parts[order.get(k)]++;
        return parts;
    }

    /** MwSt-Anteil im Bruttobetrag: brutto * satz / (100 + satz), kaufmännisch gerundet, ohne double. */
    static long vatOf(long grossCents, int ratePercent) {
        long divisor = 100L + ratePercent;
        return (2 * grossCents * ratePercent + divisor) / (2 * divisor); // ganzzahlig "halb aufrunden"
    }

    record Line(long grossCents, int vatRate) {}
    record VatRow(int rate, long grossCents, long netCents, long vatCents) {}

    /** Versand ist Nebenleistung und teilt sich im Verhältnis der Warenwerte auf die Steuersätze auf. */
    static List<VatRow> vatBreakdown(List<Line> lines, long shippingCents) {
        // TreeMap mit umgekehrter Ordnung: höchster Satz zuerst und feste Reihenfolge der Zeilen.
        Map<Integer, Long> grossByRate = new TreeMap<>(Comparator.reverseOrder());
        for (Line line : lines) grossByRate.merge(line.vatRate(), line.grossCents(), Long::sum);

        long[] shipping = distribute(shippingCents, grossByRate.values().stream().mapToLong(Long::longValue).toArray());
        List<VatRow> rows = new ArrayList<>();
        int i = 0;
        for (Map.Entry<Integer, Long> entry : grossByRate.entrySet()) {
            long gross = entry.getValue() + shipping[i++];
            long vat = vatOf(gross, entry.getKey());
            // Netto NIE getrennt runden, sondern als Differenz bilden: nur so gilt netto + mwst = brutto.
            rows.add(new VatRow(entry.getKey(), gross, gross - vat, vat));
        }
        return rows;
    }

    public static void main(String[] args) {
        expect(distribute(100, new long[]{1, 1, 1}), 34, 33, 33);
        expect(distribute(10, new long[]{1, 1, 1, 1}), 3, 3, 2, 2); // Gleichstand: kleinere Indizes zuerst
        expect(distribute(490, new long[]{1000, 0}), 490, 0);
        expect(distribute(7, new long[]{0, 0}), 7, 0);
        expect(distribute(0, new long[]{1, 2}), 0, 0);

        Random random = new Random(12345); // fester Seed: der Test ist wiederholbar
        for (int run = 0; run < 2000; run++) {
            long[] weights = random.longs(1 + random.nextInt(6), 0, 5000).toArray();
            long total = random.nextInt(100_000);
            long[] parts = distribute(total, weights);
            check(Arrays.stream(parts).sum() == total && Arrays.stream(parts).allMatch(p -> p >= 0));
        }

        check(vatOf(1190, 19) == 190);
        List<VatRow> rows = vatBreakdown(List.of(new Line(1000, 19), new Line(500, 7)), 490);
        check(rows.equals(List.of(
                new VatRow(19, 1327, 1115, 212),  // 1000 + 327 Versandanteil
                new VatRow(7, 663, 620, 43))));   //  500 + 163 Versandanteil
        check(rows.stream().mapToLong(VatRow::grossCents).sum() == 1990);
        System.out.println("ok");
    }

    private static void expect(long[] actual, long... expected) {
        if (!Arrays.equals(actual, expected)) {
            throw new AssertionError("erwartet " + Arrays.toString(expected) + ", bekommen " + Arrays.toString(actual));
        }
    }

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

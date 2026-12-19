/*
 * Beträge centgenau verteilen (Methode des größten Rests)
 *
 * Wozu:      Einen Geldbetrag proportional aufteilen (Versandkosten auf Steuersätze, Rabatt auf Positionen,
 *            Teilerstattung auf Rechnungszeilen), ohne dass durch Runden ein Cent fehlt oder zu viel ist.
 *            Einzeln gerundete Anteile ergeben oft 99 oder 101 statt 100.
 * Ablauf:    1. Jeden Anteil ganzzahlig ABRUNDEN: floor(total * gewicht / summe).
 *            2. Rest = total minus Summe der abgerundeten Anteile (immer kleiner als die Anzahl der Teile).
 *            3. Die Rest-Cents einzeln an die Teile mit dem größten abgeschnittenen Bruchteil geben;
 *               bei Gleichstand gewinnt der kleinere Index (damit das Ergebnis reproduzierbar ist).
 *            4. Darauf aufbauend: MwSt aus Brutto herausrechnen, Netto als Differenz.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.ts, Spec shop-invoice.spec.ts
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node cent-verteilung-groesster-rest.ts
 * Geprüft:   ja, am 2026-11-15 mit node cent-verteilung-groesster-rest.ts und tsc --noEmit --strict
 */

// Geld ist hier IMMER eine ganze Zahl in Cent. Mit 12.34 als Gleitkommazahl stimmt schon 0.1 + 0.2 nicht.
function distribute(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError('total muss eine ganze Zahl >= 0 sein');
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) throw new RangeError('Gewichte müssen ganze Zahlen >= 0 sein');
  // Ohne Empfänger ginge der Betrag still verloren (das Original gab hier [] zurück).
  if (weights.length === 0) {
    if (total !== 0) throw new RangeError('Betrag ohne Empfänger');
    return [];
  }

  const sum = weights.reduce((a, b) => a + b, 0);
  // Alle Gewichte 0 (z. B. nur Gratisartikel): nicht durch 0 teilen, alles dem ersten Teil geben.
  if (sum === 0) return weights.map((_, i) => (i === 0 ? total : 0));

  // Ganzzahlig rechnen: Quotient und Divisionsrest statt Nachkommastellen. Das Original verglich
  // Gleitkomma-Bruchteile (e - floor(e)); dort können zwei rechnerisch gleiche Bruchteile durch
  // Rundungsfehler verschieden aussehen und die Reihenfolge kippen.
  // total * w muss unter 2^53 bleiben (bei Cent-Beträgen kein Thema; sonst BigInt nehmen).
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  const remainders = weights.map((w) => (total * w) % sum);
  let rest = total - parts.reduce((a, b) => a + b, 0);

  const order = weights
    .map((_, i) => i)
    // Größter Rest zuerst; bei Gleichstand der kleinere Index. Ohne die zweite Bedingung hinge das
    // Ergebnis von der Sortier-Implementierung ab.
    .sort((a, b) => remainders[b]! - remainders[a]! || a - b);
  for (const i of order) {
    if (rest <= 0) break;
    parts[i]!++;
    rest--;
  }
  return parts;
}

// MwSt steckt im Bruttobetrag: brutto * satz / (100 + satz), NICHT brutto * satz / 100.
function vatOf(grossCents: number, ratePercent: number): number {
  return Math.round((grossCents * ratePercent) / (100 + ratePercent));
}

interface VatRow { rate: number; grossCents: number; netCents: number; vatCents: number }

// Versand ist Nebenleistung und teilt sich auf die Steuersätze im Verhältnis der Warenwerte auf.
function vatBreakdown(lines: readonly { grossCents: number; vatRate: number }[], shippingCents: number): VatRow[] {
  const grossByRate = new Map<number, number>();
  for (const line of lines) grossByRate.set(line.vatRate, (grossByRate.get(line.vatRate) ?? 0) + line.grossCents);

  const rates = [...grossByRate.keys()].sort((a, b) => b - a);
  const shipping = distribute(shippingCents, rates.map((r) => grossByRate.get(r)!));

  return rates.map((rate, i) => {
    const grossCents = grossByRate.get(rate)! + shipping[i]!;
    const vatCents = vatOf(grossCents, rate);
    // Netto NIE getrennt runden, sondern als Differenz bilden: nur so gilt netto + mwst = brutto.
    return { rate, grossCents, netCents: grossCents - vatCents, vatCents };
  });
}

// Gutschrift/Storno: erst mit positiven Beträgen verteilen, dann das Vorzeichen drehen.
// In JavaScript ist -0 ein eigener Wert (Object.is(-0, 0) === false, JSON macht daraus "0",
// Test-Vergleiche wie toEqual unterscheiden ihn). Deshalb 0 ausdrücklich als 0 lassen.
const negate = (n: number): number => (n === 0 ? 0 : -n);

function refundParts(originalGross: readonly number[], refundCents: number): number[] {
  return distribute(refundCents, originalGross).map(negate);
}

// --- Demo ---
function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: erwartet ${JSON.stringify(expected)}, bekommen ${JSON.stringify(actual)}`);
  }
}

expectEqual(distribute(100, [1, 1, 1]), [34, 33, 33], 'ein Drittel');
expectEqual(distribute(10, [1, 1, 1, 1]), [3, 3, 2, 2], 'Gleichstand: kleinere Indizes zuerst');
expectEqual(distribute(490, [1000, 0]), [490, 0], 'Gewicht 0 bekommt nichts');
expectEqual(distribute(7, [0, 0]), [7, 0], 'Summe 0');
expectEqual(distribute(0, [1, 2]), [0, 0], 'nichts zu verteilen');
// Naiv gerundet käme hier 33 + 33 + 33 = 99 heraus.
expectEqual([1, 1, 1].map((w) => Math.round((100 * w) / 3)), [33, 33, 33], 'naive Rundung verliert einen Cent');

// Eigenschaft: Die Summe geht IMMER auf (fester Pseudozufall, damit der Test wiederholbar ist).
let seed = 12345;
const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
for (let run = 0; run < 2000; run++) {
  const weights = Array.from({ length: 1 + next(6) }, () => next(5000));
  const total = next(100000);
  const parts = distribute(total, weights);
  if (parts.reduce((a, b) => a + b, 0) !== total || parts.some((p) => p < 0)) throw new Error('Summe geht nicht auf');
}

expectEqual(vatOf(1190, 19), 190, '19 % aus 11,90 brutto');
const rows = vatBreakdown([{ grossCents: 1000, vatRate: 19 }, { grossCents: 500, vatRate: 7 }], 490);
expectEqual(rows, [
  { rate: 19, grossCents: 1327, netCents: 1115, vatCents: 212 }, // 1000 + 327 Versandanteil
  { rate: 7, grossCents: 663, netCents: 620, vatCents: 43 }, //  500 + 163 Versandanteil
], 'Versand anteilig auf Steuersätze');
expectEqual(rows.reduce((s, r) => s + r.grossCents, 0), 1990, 'Gesamtbrutto');

const refund = refundParts([1327, 663], 1327);
if (!refund.every((n) => !Object.is(n, -0))) throw new Error('-0 in der Gutschrift');
expectEqual(refund, [-885, -442], 'Teilerstattung anteilig, negativ');
expectEqual(refundParts([500, 0], 100).map((n) => Object.is(n, -0)), [false, false], 'kein -0');
console.log('ok');

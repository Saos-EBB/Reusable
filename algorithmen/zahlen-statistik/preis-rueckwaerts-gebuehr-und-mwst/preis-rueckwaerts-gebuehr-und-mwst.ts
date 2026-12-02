/*
 * Preis rückwärts rechnen: Wunschbetrag rein, Verkaufspreis raus (nach Zahlungsgebühr und MwSt), dazu der
 * effektive Stundenlohn
 *
 * Wozu:      Wer Handgemachtes oder Dienstleistungen verkauft, kennt seine Kosten und den Stundenlohn, den er
 *            haben will. Gesucht ist der Bruttopreis, bei dem nach Abzug von MwSt und Zahlungsgebühr (Prozent
 *            plus Fixbetrag je Zahlung) genau das übrig bleibt. Umgekehrt: Was bleibt bei einem festen Preis
 *            wirklich pro Stunde?
 * Ablauf:    1. Netto-Wunsch = (Material + Arbeitszeit * Stundenlohn + Verpackung) * (1 + Aufschlag).
 *            2. Vom Preis p bleibt: p - MwSt(p) - Gebühr(p) = p / (1 + v) - (p * g + fix).
 *               Nach p aufgelöst: p = (Netto + fix) / (1 / (1 + v) - g). Auf den Rundungsschritt aufrunden.
 *            3. Aufschlüsselung eines festen Preises: Gebühr, MwSt, Material, Verpackung abziehen; was für die
 *               Arbeit bleibt, durch die Stunden teilen = effektiver Stundenlohn (kann unter dem Wunsch liegen).
 *            Alles in Cent (ganze Zahlen), gerundet wird nur an den benannten Stellen.
 * Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/price-calc.ts. Dort rechnet der Vorschlag die MwSt auf
 *            den Betrag VOR der Gebühr und teilt dann durch (1 - g); dann bleibt nach Abzug der MwSt auf den
 *            ganzen Preis ein paar Cent zu wenig. Hier die exakte Umkehrung (die Demo zeigt den Unterschied).
 * Braucht:   nichts (Node 22)
 * Starten:   node preis-rueckwaerts-gebuehr-und-mwst.ts
 * Geprüft:   ja, am 2026-12-02 mit node preis-rueckwaerts-gebuehr-und-mwst.ts und tsc --noEmit --strict;
 *            Ausgabe gleich der Python-Fassung
 *
 * Gebührensätze sind Beispielwerte, keine Auskunft über einen Anbieter: den eigenen Vertrag eintragen.
 * Kleinunternehmer ohne MwSt: vatPct = 0.
 */

export interface Fee { pct: number; fixedCents: number }

export interface PriceInput {
  materialCents: number;
  minutes: number;
  hourlyCents: number; // gewünschter Stundenlohn
  packagingCents: number;
  marginPct: number; // Aufschlag für Rücklagen (Werkzeug, Ausschuss, Proben)
}

export const laborCents = (c: PriceInput): number => Math.round((c.minutes / 60) * c.hourlyCents);

/** Was vom Preis netto übrig bleiben soll. */
export const targetNetCents = (c: PriceInput): number =>
  (c.materialCents + laborCents(c) + c.packagingCents) * (1 + c.marginPct / 100);

/** Was von einem Bruttopreis nach MwSt und Gebühr bleibt (ungerundet). */
export const keptCents = (price: number, vatPct: number, fee: Fee): number =>
  price / (1 + vatPct / 100) - (price * fee.pct / 100 + fee.fixedCents);

/** Kleinster Preis (aufgerundet auf `stepCents`), bei dem mindestens der Netto-Wunsch bleibt. */
export function suggestPrice(c: PriceInput, vatPct: number, fee: Fee, stepCents = 100): number {
  const keepShare = 1 / (1 + vatPct / 100) - fee.pct / 100;
  if (!(keepShare > 0)) throw new RangeError('Gebühr und MwSt fressen den ganzen Preis');
  const exact = (targetNetCents(c) + fee.fixedCents) / keepShare;
  return Math.ceil(exact / stepCents - 1e-9) * stepCents; // 1e-9: 1500.0000000001 nicht auf 1600 heben
}

export interface Breakdown {
  fees: number; vat: number; material: number; packaging: number;
  labor: number; // tatsächlich für die Arbeit, höchstens wie geplant
  reserve: number; // was darüber hinaus bleibt
  effectiveHourlyCents: number | null; // null ohne Arbeitszeit
}

export function breakdown(c: PriceInput, priceCents: number, vatPct: number, fee: Fee): Breakdown {
  const fees = Math.round((priceCents * fee.pct) / 100 + fee.fixedCents);
  const vat = Math.round(priceCents - priceCents / (1 + vatPct / 100));
  const forWork = priceCents - fees - vat - c.materialCents - c.packagingCents;
  const planned = laborCents(c);
  return {
    fees, vat, material: c.materialCents, packaging: c.packagingCents,
    labor: Math.max(0, Math.min(planned, forWork)),
    reserve: Math.max(0, forWork - planned),
    effectiveHourlyCents: c.minutes > 0 ? Math.round(forWork / (c.minutes / 60)) : null,
  };
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
const euro = (cents: number): string => (cents / 100).toFixed(2).replace('.', ',') + ' €';

const FEE: Fee = { pct: 1.5, fixedCents: 25 }; // Beispielwert
const item: PriceInput = { materialCents: 840, minutes: 75, hourlyCents: 1800, packagingCents: 150, marginPct: 10 };
const VAT = 19;

const net = targetNetCents(item);
const price = suggestPrice(item, VAT, FEE);
console.log(`Netto-Wunsch ${euro(net)} -> Preis ${euro(price)} (bleibt ${euro(keptCents(price, VAT, FEE))})`);
check(keptCents(price, VAT, FEE) >= net, 'beim Vorschlag bleibt mindestens der Wunsch');
check(keptCents(price - 100, VAT, FEE) < net, 'ein Euro weniger reicht nicht (kleinster Preis)');
const exact = suggestPrice(item, VAT, FEE, 1);
check(Math.abs(keptCents(exact, VAT, FEE) - net) < 1, 'auf den Cent genau umgekehrt');

// Die Formel aus der Quelle: MwSt auf den Betrag vor der Gebühr. Ohne Aufrunden bleibt zu wenig.
const naive = (net * (1 + VAT / 100) + FEE.fixedCents) / (1 - FEE.pct / 100);
console.log(`ohne Rundung: exakt ${euro(exact)}, Quell-Formel ${euro(Math.round(naive))} (bleibt ${euro(keptCents(naive, VAT, FEE))})`);
check(keptCents(naive, VAT, FEE) < net, 'Quell-Formel liegt knapp darunter');

for (const p of [price, 3500, 2500]) {
  const b = breakdown(item, p, VAT, FEE);
  console.log(`${euro(p)}: Gebühr ${euro(b.fees)}, MwSt ${euro(b.vat)}, Arbeit ${euro(b.labor)}, Rücklage ${euro(b.reserve)}, Stundenlohn ${euro(b.effectiveHourlyCents!)}`);
}
check(breakdown(item, price, VAT, FEE).effectiveHourlyCents! >= item.hourlyCents, 'beim Vorschlag mindestens der Wunsch-Stundenlohn');
check(breakdown(item, 2500, VAT, FEE).effectiveHourlyCents! < item.hourlyCents, 'zu billig: weniger pro Stunde');
check(breakdown({ ...item, minutes: 0 }, 2500, VAT, FEE).effectiveHourlyCents === null, 'ohne Arbeitszeit kein Stundenlohn');
check(suggestPrice({ ...item, minutes: 0, materialCents: 0, packagingCents: 0 }, 0, { pct: 0, fixedCents: 0 }) === 0, 'nichts kostet nichts');
console.log('ok');

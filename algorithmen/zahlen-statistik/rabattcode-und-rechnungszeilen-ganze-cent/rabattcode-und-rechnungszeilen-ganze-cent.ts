/*
 * Rabattcode prüfen und anrechnen, Rechnungszeilen mit ganzzahligem Einzelpreis (Position teilen)
 *
 * Wozu:      Ein Shop nimmt einen Rabattcode an und muss danach eine Rechnung schreiben, auf der jede Zeile
 *            „Menge × Einzelpreis“ in ganzen Cent zeigt und die Summe trotzdem exakt dem bezahlten Betrag
 *            entspricht. Ein 5-€-Gutschein auf 3 Becher zu 3,99 € und einen Saft zu 5 € lässt für die Becher 8,44 €,
 *            also 2,8133… € je Stück: das passt in keine Zeile.
 * Ablauf:    1. Code normalisieren (Leerzeichen raus, Großbuchstaben), in der DB nachschlagen.
 *            2. pruefeRabatt: unbekannt UND inaktiv geben dieselbe Meldung „unbekannt“ (wer Codes durchprobiert,
 *               erfährt nicht, welche es gibt); dann abgelaufen, aufgebraucht (Nutzungslimit), Mindestwert.
 *            3. rabattCent: Prozent per BigInt ABGERUNDET (der Kunde bekommt nie einen Cent zu viel), fester
 *               Betrag höchstens Warenwert. Grundlage ist nur der Warenwert, nie Versand oder Pfand.
 *            4. Rabatt anteilig (Gewicht = Preis × Menge) per größtem Rest auf die Positionen verteilen.
 *               Die Verteilung selbst ist erklärt in ../cent-verteilung-groesster-rest/ (hier nur die kurze
 *               BigInt-Fassung, damit die Datei allein läuft).
 *            5. rechnungsZeilen: Rest einer Position x = Preis × Menge − Rabattanteil. Ist r = x mod Menge ≠ 0,
 *               wird die Position geteilt: (Menge − r) Stück zu ⌊x/Menge⌋ und r Stück zu ⌊x/Menge⌋ + 1.
 *               Dann ist jeder Einzelpreis ganzzahlig und Σ Menge × Einzel = x exakt.
 * Herkunft:  Eigener Code: myWebLib module/bestellung/src/rechnen.ts (normalisiereCode, pruefeRabatt,
 *            rabattCent, verteile, rechnungsZeilen, fasseZusammen, summenMitPfand), dort ein Zuschnitt aus seinem
 *            eigenes Projekt (privat) (shop-discount.ts); Tabelle aus module/bestellung/sql/001.sql. Hier: Typen als Parameter,
 *            Prüfung auf negative Positionen ergänzt, Pfand-Summe ohne eigene Hilfsfunktion.
 * Braucht:   nichts (Node 22.18+ oder 23.6+, die .ts ohne Flag ausführen)
 * Starten:   SNIPPET_DEMO=1 node rabattcode-und-rechnungszeilen-ganze-cent.ts
 *            Ohne SNIPPET_DEMO=1 (oder beim Import) läuft nichts. Tabelle: rabattcode-und-rechnungszeilen-ganze-cent.sql
 * Geprüft:   ja, am 2026-12-17 mit SNIPPET_DEMO=1 node rabattcode-und-rechnungszeilen-ganze-cent.ts (Node 26.15)
 *            und tsc --noEmit --strict --noUncheckedIndexedAccess (tsc 7.0.2, ESM);
 *            5000 Zufallsfälle für die Summen-Eigenschaft
 *
 * Nicht drin: Steuerberechnung (siehe cent-verteilung-groesster-rest für MwSt je Satz), Checkout, Zahlung.
 * Alle Beträge sind ganze Cent. Welche Codes es gibt und mit welchen Werten, legt die Inhaberin fest.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- 1. Code normalisieren
/** „ sommer 10\t“ → „SOMMER10“. Muss danach zum CHECK der Tabelle passen (^[A-Z0-9][A-Z0-9_-]{2,39}$). */
export const normalisiereCode = (code: string): string => code.replace(/\s+/g, '').toUpperCase();

// ---------------------------------------------------------------- 2. Prüfen
export interface Rabattcode {
  readonly prozent: number | null; // genau eins von prozent / betragCent ist gesetzt (CHECK in der Tabelle)
  readonly betragCent: number | null;
  readonly mindestwertCent: number;
  readonly maxNutzungen: number | null; // null = unbegrenzt
  readonly gueltigBis: Date | null; // null = ohne Ablauf
  readonly aktiv: boolean;
}
export type RabattFehler = 'unbekannt' | 'abgelaufen' | 'aufgebraucht' | 'mindestwert';

/**
 * `genutzt` = Bestellungen mit diesem Code, die noch zählen (im Original: alle außer `verfallen`). Damit zwei
 * gleichzeitige Bestellungen das Limit nicht beide unterlaufen, die Code-Zeile vorher mit FOR UPDATE sperren
 * (siehe .sql) und in derselben Transaktion zählen und die Bestellung anlegen.
 */
export function pruefeRabatt(code: Rabattcode | null, warenwertCent: number, genutzt: number, jetzt: Date): RabattFehler | null {
  // Unbekannt und inaktiv bewusst gleich: sonst lässt sich abklopfen, welche Codes existieren.
  if (!code || !code.aktiv) return 'unbekannt';
  if (code.gueltigBis && code.gueltigBis.getTime() <= jetzt.getTime()) return 'abgelaufen';
  if (code.maxNutzungen !== null && genutzt >= code.maxNutzungen) return 'aufgebraucht';
  if (warenwertCent < code.mindestwertCent) return 'mindestwert';
  return null;
}

// ---------------------------------------------------------------- 3. Rabatt in Cent
/** Grundlage ist nur der Warenwert: nie Versand, nie Pfand. */
export function rabattCent(code: Pick<Rabattcode, 'prozent' | 'betragCent'>, warenwertCent: number): number {
  // BigInt: ganzzahlige Division schneidet ab (= abrunden bei positiven Zahlen), kein 0.1 + 0.2 und kein
  // Überlauf über 2^53 bei großen Warenwerten.
  if (code.prozent !== null) return Number((BigInt(warenwertCent) * BigInt(code.prozent)) / 100n);
  return Math.min(code.betragCent ?? 0, warenwertCent);
}

// ---------------------------------------------------------------- 4. Rabatt auf Positionen verteilen
/** Größter Rest, Gleichstand → kleinerer Index. Erklärung und Varianten: ../cent-verteilung-groesster-rest/ */
export function verteile(gewichte: readonly number[], summe: number): number[] {
  const G = gewichte.reduce((a, g) => a + BigInt(g), 0n);
  if (G === 0n || summe === 0) return gewichte.map(() => 0);
  const S = BigInt(summe);
  const aus = gewichte.map((g) => Number((S * BigInt(g)) / G));
  const reste = gewichte.map((g, i) => ({ i, r: (S * BigInt(g)) % G }));
  reste.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  let uebrig = summe - aus.reduce((a, b) => a + b, 0);
  for (const { i } of reste) {
    if (uebrig <= 0) break;
    aus[i]! += 1;
    uebrig -= 1;
  }
  // Da summe ≤ Σ Gewichte (Rabatt ≤ Warenwert), bekommt keine Position mehr Rabatt als sie kostet.
  return aus;
}

// ---------------------------------------------------------------- 5. Rechnungszeilen
export interface Position { readonly bezeichnung: string; readonly menge: number; readonly einzelpreisCent: number; readonly rabattCent: number }
export interface Zeile { readonly bezeichnung: string; readonly menge: number; readonly einzelCent: number }

/** Σ (menge × einzelCent) = Σ (einzelpreisCent × menge − rabattCent), jeder Einzelpreis eine ganze Zahl. */
export function rechnungsZeilen(positionen: readonly Position[]): Zeile[] {
  const aus: Zeile[] = [];
  for (const p of positionen) {
    if (!Number.isSafeInteger(p.menge) || p.menge < 1) throw new RangeError('menge muss eine ganze Zahl ≥ 1 sein');
    const x = p.einzelpreisCent * p.menge - p.rabattCent;
    if (!Number.isSafeInteger(x) || x < 0) throw new RangeError('Rabatt größer als die Position');
    const q = Math.floor(x / p.menge);
    const r = x - q * p.menge; // 0 ≤ r < menge
    if (r === 0) aus.push({ bezeichnung: p.bezeichnung, menge: p.menge, einzelCent: q });
    else {
      aus.push({ bezeichnung: p.bezeichnung, menge: p.menge - r, einzelCent: q });
      aus.push({ bezeichnung: p.bezeichnung, menge: r, einzelCent: q + 1 });
    }
  }
  return aus;
}

// ---------------------------------------------------------------- Drumherum: Warenkorb und Summen
export interface Wunsch { readonly produktId: string; readonly variantenId: string | null; readonly menge: number }

/** Gleiches Produkt + gleiche Variante zusammenfassen (vor dem Rechnen), Reihenfolge der ersten Nennung bleibt. */
export function fasseZusammen(positionen: readonly Wunsch[]): Wunsch[] {
  const m = new Map<string, Wunsch>();
  for (const p of positionen) {
    const k = `${p.produktId}|${p.variantenId ?? ''}`;
    const alt = m.get(k);
    m.set(k, alt ? { ...alt, menge: alt.menge + p.menge } : { ...p });
  }
  return [...m.values()];
}

export interface Summen { readonly warenwertCent: number; readonly rabattCent: number; readonly pfandCent: number; readonly versandCent: number; readonly gesamtCent: number }

/** Gesamt = Warenwert − Rabatt + Pfand + Versand. Der Rabatt kommt aus rabattCent(…, warenwertCent). */
export function summenMitPfand(positionen: readonly { readonly preisCent: number; readonly pfandCent: number; readonly menge: number }[], rabatt: number, versandCent: number): Summen {
  const warenwertCent = positionen.reduce((a, p) => a + p.preisCent * p.menge, 0);
  const pfandCent = positionen.reduce((a, p) => a + p.pfandCent * p.menge, 0);
  return { warenwertCent, rabattCent: rabatt, pfandCent, versandCent, gesamtCent: warenwertCent - rabatt + pfandCent + versandCent };
}

// ---------------------------------------------------------------- Demo
if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  assert.equal(normalisiereCode(' sommer 10\t'), 'SOMMER10');

  const jetzt = new Date('2027-03-01T12:00:00Z');
  const basis: Rabattcode = { prozent: 10, betragCent: null, mindestwertCent: 2000, maxNutzungen: 3, gueltigBis: new Date('2027-04-01T00:00:00Z'), aktiv: true };
  const code = (x: Partial<Rabattcode>): Rabattcode => ({ ...basis, ...x });
  assert.equal(pruefeRabatt(code({}), 2000, 2, jetzt), null, 'gültig: genau Mindestwert, eine Nutzung frei');
  assert.equal(pruefeRabatt(null, 5000, 0, jetzt), 'unbekannt');
  assert.equal(pruefeRabatt(code({ aktiv: false }), 5000, 0, jetzt), 'unbekannt', 'inaktiv = unbekannt');
  assert.equal(pruefeRabatt(code({ gueltigBis: jetzt }), 5000, 0, jetzt), 'abgelaufen', 'Ablauf genau jetzt zählt als abgelaufen');
  assert.equal(pruefeRabatt(code({ gueltigBis: new Date(jetzt.getTime() + 1) }), 5000, 0, jetzt), null);
  assert.equal(pruefeRabatt(code({}), 5000, 3, jetzt), 'aufgebraucht');
  assert.equal(pruefeRabatt(code({ maxNutzungen: null, gueltigBis: null }), 5000, 10_000, jetzt), null, 'unbegrenzt');
  assert.equal(pruefeRabatt(code({}), 1999, 0, jetzt), 'mindestwert', 'ein Cent unter Mindestwert');

  // Prozent abgerundet: 10 % von 999 = 99,9 → 99; 15 % von 1 = 0,15 → 0; 100 % = alles.
  assert.equal(rabattCent({ prozent: 10, betragCent: null }, 999), 99);
  assert.equal(rabattCent({ prozent: 15, betragCent: null }, 1), 0);
  assert.equal(rabattCent({ prozent: 100, betragCent: null }, 4321), 4321);
  assert.equal(rabattCent({ prozent: 33, betragCent: null }, 9_000_000_000_000_001), 2_970_000_000_000_000, 'BigInt statt Gleitkomma');
  assert.equal(rabattCent({ prozent: null, betragCent: 500 }, 300), 300, 'fester Betrag höchstens Warenwert');
  assert.equal(rabattCent({ prozent: null, betragCent: 500 }, 3000), 500);

  // Beispiel aus „Wozu“: 3 × 3,99 € und 1 × 5,00 € (25 ct Pfand), 5-€-Gutschein, 4,90 € Versand.
  const korb = [
    { bezeichnung: 'Becher', menge: 3, preisCent: 399, pfandCent: 0 },
    { bezeichnung: 'Saft', menge: 1, preisCent: 500, pfandCent: 25 },
  ];
  const s = summenMitPfand(korb, 0, 490);
  assert.equal(s.warenwertCent, 1697);
  const rabatt = rabattCent({ prozent: null, betragCent: 500 }, s.warenwertCent);
  assert.equal(rabatt, 500);
  const anteile = verteile(korb.map((p) => p.preisCent * p.menge), rabatt);
  assert.deepEqual(anteile, [353, 147]); // 500 × 1197/1697 = 352,68… und 147,31… → Rest-Cent an den größeren Bruchteil
  const zeilen = rechnungsZeilen(korb.map((p, i) => ({ bezeichnung: p.bezeichnung, menge: p.menge, einzelpreisCent: p.preisCent, rabattCent: anteile[i]! })));
  // Becher: 1197 − 353 = 844 = 2 × 281 + 1 × 282 → zwei Zeilen; Saft: 500 − 147 = 353.
  assert.deepEqual(zeilen, [
    { bezeichnung: 'Becher', menge: 2, einzelCent: 281 },
    { bezeichnung: 'Becher', menge: 1, einzelCent: 282 },
    { bezeichnung: 'Saft', menge: 1, einzelCent: 353 },
  ]);
  const mitRabatt = summenMitPfand(korb, rabatt, 490);
  assert.equal(mitRabatt.gesamtCent, 1697 - 500 + 25 + 490, 'Rabatt nie auf Pfand oder Versand');
  assert.equal(zeilen.reduce((a, z) => a + z.menge * z.einzelCent, 0) + mitRabatt.pfandCent + mitRabatt.versandCent, mitRabatt.gesamtCent);

  assert.deepEqual(fasseZusammen([
    { produktId: 'a', variantenId: null, menge: 1 }, { produktId: 'b', variantenId: 'x', menge: 2 }, { produktId: 'a', variantenId: null, menge: 4 },
  ]), [{ produktId: 'a', variantenId: null, menge: 5 }, { produktId: 'b', variantenId: 'x', menge: 2 }]);
  assert.throws(() => rechnungsZeilen([{ bezeichnung: 'x', menge: 1, einzelpreisCent: 100, rabattCent: 101 }]), RangeError);

  // Eigenschaft über Zufallsfälle (fester Seed, wiederholbar): Summe exakt, Einzelpreise ganz und ≥ 0,
  // höchstens zwei Zeilen je Position, die sich um genau einen Cent unterscheiden.
  let seed = 20261217;
  const zufall = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let lauf = 0; lauf < 5000; lauf++) {
    const pos = Array.from({ length: 1 + zufall(8) }, (_, i) => ({ bezeichnung: `p${i}`, menge: 1 + zufall(99), preisCent: zufall(20000) }));
    const waren = pos.reduce((a, p) => a + p.preisCent * p.menge, 0);
    const c = zufall(2) === 0
      ? { prozent: 1 + zufall(100), betragCent: null }
      : { prozent: null, betragCent: 1 + zufall(waren + 1000) };
    const rab = rabattCent(c, waren);
    assert.ok(rab >= 0 && rab <= waren);
    if (c.prozent !== null) assert.ok(rab * 100 <= waren * c.prozent && (rab + 1) * 100 > waren * c.prozent, 'Prozent abgerundet');
    const ant = verteile(pos.map((p) => p.preisCent * p.menge), rab);
    assert.equal(ant.reduce((a, b) => a + b, 0), rab);
    const z = rechnungsZeilen(pos.map((p, i) => ({ bezeichnung: p.bezeichnung, menge: p.menge, einzelpreisCent: p.preisCent, rabattCent: ant[i]! })));
    assert.equal(z.reduce((a, r) => a + r.menge * r.einzelCent, 0), waren - rab, 'Σ menge × einzel = Σ preis × menge − rabatt');
    assert.ok(z.every((r) => Number.isInteger(r.einzelCent) && r.einzelCent >= 0 && r.menge >= 1));
    for (const p of pos) {
      const eigene = z.filter((r) => r.bezeichnung === p.bezeichnung);
      assert.ok(eigene.length <= 2 && eigene.reduce((a, r) => a + r.menge, 0) === p.menge);
      if (eigene.length === 2) assert.equal(eigene[1]!.einzelCent - eigene[0]!.einzelCent, 1);
    }
  }
  console.log('ok');
}

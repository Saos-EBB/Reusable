/*
 * SEPA-Lastschrift als pain.008.001.08: IBAN und Gläubiger-ID per Mod 97, SEPA-Zeichensatz, Sequenztypen
 *
 * Wozu:      Ein Verein oder Abo-Anbieter zieht Beiträge per Lastschrift ein, ohne Zahlungsanbieter dazwischen:
 *            Er erzeugt eine pain.008-Datei und reicht sie im Onlinebanking ein. Dafür braucht es drei Dinge,
 *            die man leicht falsch macht: Prüfziffern (IBAN, Gläubiger-ID), den eingeschränkten SEPA-Zeichensatz
 *            und je Sequenztyp (FRST/RCUR/OOFF/FNAL) einen eigenen Block mit eigener Anzahl und Kontrollsumme.
 * Ablauf:    1. Eingabe prüfen: pruefeIban() (Länge je SEPA-Land + Mod 97 = 1), pruefeGlaeubigerId() (Mod 97 ohne
 *               die 3 Stellen Geschäftsbereich, Stellen 5-7). Prüfen beim Speichern des Mandats, nicht erst im Lauf.
 *            2. Sequenztyp je Posten: sequenzTyp() aus einmalig / bisherige Einzüge / letzter Einzug.
 *               Mehrere Posten desselben Mandats in EINEM Lauf: nur der erste ist FRST (sequenzenImLauf()).
 *            3. erzeugePain008(): Posten nach Sequenztyp gruppieren (je Gruppe ein PmtInf), NbOfTxs und CtrlSum
 *               im Kopf und je Gruppe aus ganzen Cent, alle Texte per sepaText() in den Zeichensatz, XML per
 *               fast-xml-parser XMLBuilder.
 *            4. Datei speichern (im Original: Tabelle lastschrift_lauf, UNIQUE(beitrag_id) gegen Doppeleinzug),
 *               bei der Bank einreichen. Der Beitrag bleibt offen, bis das Geld per Kontoauszug ankommt.
 * Herkunft:  Saos' eigener Code: myWebLib module/mitglieder/src/sepa.ts (Funktionen), sepa.test.ts und
 *            lastschrift.test.ts (Vektoren), module/mitglieder/src/index.ts (lastschriftLauf: FRST nur für den
 *            ersten Posten je Mandat), docs/kernel/module/mitglieder-sepa.md (Prüfliste). Eigenbau nach dem
 *            ISO-20022-Schema. Testvektoren: Beispiel-IBANs DE89…/AT61… aus SWIFT IBAN Registry / ECBS,
 *            Beispiel-Gläubiger-ID DE98ZZZ09999999999 der Deutschen Bundesbank. fast-xml-parser 5.12.1 (MIT).
 *            Neu gegenüber dem Original: erzeugePain008() lehnt Beträge ab, die keine positiven ganzen Cent sind,
 *            und Posten mit unbekanntem Sequenztyp (sonst passen Kopfsummen und Gruppen nicht zusammen).
 * Braucht:   npm i fast-xml-parser@5, Node 22.18+ (führt .ts direkt aus, ESM: "type": "module" in der
 *            package.json) oder npx tsx
 * Starten:   SNIPPET_DEMO=1 node sepa-lastschrift-pain008.ts (Demo mit Prüfungen, keine Datenbank;
 *            beim Import passiert nichts)
 * Geprüft:   ja, am 2026-12-17 mit SNIPPET_DEMO=1 node sepa-lastschrift-pain008.ts (Node 26.15,
 *            fast-xml-parser 5.12.1) und tsc --noEmit --strict (TypeScript 5): gültige und kaputte IBANs (DE/AT),
 *            Gläubiger-ID, Lauf mit FRST und RCUR (NbOfTxs, CtrlSum, Gruppen, Zeichensatz), kaputte Beträge und
 *            unbekannter Sequenztyp werfen; Ausgabe mit
 *            xmllint --noout wohlgeformt (libxml2, ohne Schema). NICHT gegen das
 *            ISO-XSD geprüft und nicht bei einer Bank eingereicht.
 *
 * XSD:       Das ISO-20022-Schema pain.008.001.08.xsd liegt hier bewusst nicht bei (nicht frei weitergebbar).
 *            Wer es hat (ISO, oder die Bank liefert es mit ihren Implementation Guidelines), prüft lokal:
 *              xmllint --noout --schema pain.008.001.08.xsd lauf.xml
 * Nicht drin: Mandatsverwaltung (Anlegen, Widerruf, Pre-Notification), Einreichen bei der Bank (EBICS, FinTS),
 *            Rücklastschriften (pain.002/camt), B2B-Lastschrift (LclInstrm B2B statt CORE).
 *
 * Fallstricke:
 *   - Welche pain.008-Version die Bank annimmt, legt die Bank fest (z. B. gibt es eine österreichische Variante).
 *     Nie raten: vor dem ersten Echtlauf fragen und zuerst eine Testdatei mit 1-2 Buchungen einreichen.
 *   - Gläubiger-ID, Name und IBAN des Gläubigers kommen aus der Config des Kunden. Ob die ID bei Bundesbank/
 *     OeNB beantragt und gültig ist, prüft die Prüfziffer NICHT, nur ein Mensch.
 *   - Mod 97 über eine 30-stellige Zahl sprengt Number. Stückweise rechnen (Rest * 10 + Ziffer) reicht, kein BigInt.
 *   - Sequenztyp: die Ableitung kennt nur Einzüge, die über DIESES System liefen. Wurde vorher woanders
 *     eingezogen, ist der erste Einzug hier eigentlich RCUR; bewusst prüfen.
 *   - Beträge nur in ganzen Cent rechnen und erst bei der Ausgabe "123.45" daraus machen (kein Float, kein toFixed
 *     auf Summen). CtrlSum je PmtInf und im Kopf müssen exakt passen, sonst lehnt die Bank die ganze Datei ab.
 *   - Zeichensatz: erlaubt sind nur a-z A-Z 0-9 / - ? : ( ) . , ' + und Leerzeichen. Umlaute werden umgeschrieben
 *     (ä → ae), Akzente entfernt, & → +, alles andere → Leerzeichen; danach auf die Feldlänge (35/70/140) gekürzt.
 *     Kontrollieren, dass ein Name danach noch erkennbar ist.
 *   - Ohne BIC: FinInstnId/Othr/Id = NOTPROVIDED (IBAN-only ist im SEPA-Raum erlaubt).
 *   - Die erzeugte Datei enthält Namen und IBANs: Aufbewahrung und Löschung gehören geklärt.
 */

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { XMLBuilder, XMLParser } from "fast-xml-parser";

export const PAIN_VERSION = "pain.008.001.08";
export type Sequenz = "FRST" | "RCUR" | "OOFF" | "FNAL";

// ---------------------------------------------------------------- Prüfziffern

/** IBAN-Längen der SEPA-Länder (Landeskennzeichen → Stellen gesamt). */
const IBAN_LAENGE: Record<string, number> = {
  AD: 24, AL: 28, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GG: 22, GI: 23, GR: 27,
  HR: 21, HU: 28, IE: 22, IM: 22, IS: 26, IT: 27, JE: 22, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, ME: 22, MK: 19, MT: 31, NL: 18, NO: 15, PL: 28,
  PT: 25, RO: 24, RS: 22, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
};

/** Buchstaben → 10..35 (A=10), Ziffern bleiben; dann Mod 97 Ziffer für Ziffer, so bleibt der Rest immer klein. */
export function mod97(text: string): number {
  let rest = 0;
  for (const z of text) {
    const n = /\d/.test(z) ? z : String(z.charCodeAt(0) - 55);
    for (const ziffer of n) rest = (rest * 10 + Number(ziffer)) % 97;
  }
  return rest;
}

export const normalisiereIban = (iban: string): string => iban.replace(/\s+/g, "").toUpperCase();

/** Format, Länge je Land, dann die ersten 4 Zeichen nach hinten: Mod 97 muss 1 ergeben. */
export function pruefeIban(iban: string): boolean {
  const s = normalisiereIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  if (IBAN_LAENGE[s.slice(0, 2)] !== s.length) return false;
  return mod97(s.slice(4) + s.slice(0, 4)) === 1;
}

/**
 * Gläubiger-ID (Creditor Identifier): Land (2), Prüfziffern (2), Geschäftsbereich (3, frei wählbar, meist ZZZ),
 * nationale Kennung. Die Prüfziffer rechnet über nationale Kennung + Land + Prüfziffern, OHNE Geschäftsbereich:
 * DE98ZZZ09999999999 und DE98ABC09999999999 sind beide gültig.
 */
export function pruefeGlaeubigerId(id: string): boolean {
  const s = id.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/.test(s)) return false;
  return mod97(s.slice(7) + s.slice(0, 4)) === 1;
}

// ---------------------------------------------------------------- Sequenztyp

export function sequenzTyp(o: { einmalig: boolean; bisherigeEinzuege: number; letzter: boolean }): Sequenz {
  if (o.einmalig) return "OOFF";
  if (o.letzter) return "FNAL";
  return o.bisherigeEinzuege === 0 ? "FRST" : "RCUR";
}

/**
 * Sequenztypen für einen ganzen Lauf. Hat ein Mandat zwei offene Posten (z. B. zwei Jahresbeiträge), zählt der
 * erste im selben Lauf schon als Einzug: nur er ist FRST, der zweite RCUR. Reihenfolge der Eingabe = Reihenfolge
 * der Einzüge (im Original: ORDER BY mandat, jahr, id).
 */
export function sequenzenImLauf<T extends { mandatId: string; einmalig: boolean; bisherigeEinzuege: number; letzter: boolean }>(
  posten: T[],
): (T & { sequenz: Sequenz })[] {
  const imLauf = new Map<string, number>();
  return posten.map((p) => {
    const dazu = imLauf.get(p.mandatId) ?? 0;
    imLauf.set(p.mandatId, dazu + 1);
    return { ...p, sequenz: sequenzTyp({ einmalig: p.einmalig, bisherigeEinzuege: p.bisherigeEinzuege + dazu, letzter: p.letzter }) };
  });
}

// ---------------------------------------------------------------- Zeichensatz und Beträge

/** Auf den SEPA-Zeichensatz bringen: Umlaute/ß umschreiben, Akzente weg, `&` → `+`, Rest → Leerzeichen, auf `max` Stellen. */
export function sepaText(text: string, max: number): string {
  const s = text
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss").replace(/ẞ/g, "SS")
    .normalize("NFD").replace(/[̀-ͯ]/g, "") // é → e + Akzent, Akzent weg
    .replace(/&/g, "+")
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ")
    .replace(/\s+/g, " ").trim();
  return s.slice(0, max).trim();
}

/** Ganze Cent → "123.45" (Punkt, 2 Stellen), ohne Float. */
export const betragText = (cent: number): string => `${Math.floor(cent / 100)}.${String(cent % 100).padStart(2, "0")}`;

// ---------------------------------------------------------------- pain.008.001.08

export interface Pain008Posten {
  endToEndId: string; betragCent: number; sequenz: Sequenz; mandatsId: string; unterschriebenAm: string;
  schuldnerName: string; schuldnerIban: string; schuldnerBic: string | null; verwendungszweck: string;
}
export interface Pain008Lauf {
  msgId: string; erstelltAm: string; einzugAm: string;
  glaeubiger: { id: string; name: string; iban: string; bic: string | null };
  posten: Pain008Posten[];
}

const REIHENFOLGE: Sequenz[] = ["FRST", "RCUR", "OOFF", "FNAL"];
const bank = (bic: string | null) => (bic ? { FinInstnId: { BICFI: bic } } : { FinInstnId: { Othr: { Id: "NOTPROVIDED" } } });

export function erzeugePain008(lauf: Pain008Lauf): string {
  for (const p of lauf.posten) {
    if (!Number.isSafeInteger(p.betragCent) || p.betragCent <= 0) throw new Error(`Betrag in ganzen Cent > 0 erwartet: ${p.endToEndId}`);
    // sonst fiele der Posten still aus allen PmtInf, zählte aber in NbOfTxs/CtrlSum des Kopfs mit
    if (!REIHENFOLGE.includes(p.sequenz)) throw new Error(`Sequenztyp FRST/RCUR/OOFF/FNAL erwartet: ${p.endToEndId}`);
  }
  const summe = (p: Pain008Posten[]) => p.reduce((a, x) => a + x.betragCent, 0);
  // je Sequenztyp ein PmtInf (die Bank verlangt den Typ pro Block, nicht pro Buchung); leere Gruppen fallen weg
  const gruppen = REIHENFOLGE.map((seq) => ({ seq, posten: lauf.posten.filter((p) => p.sequenz === seq) })).filter((g) => g.posten.length);
  const g = lauf.glaeubiger;
  const dok = {
    Document: {
      "@_xmlns": `urn:iso:std:iso:20022:tech:xsd:${PAIN_VERSION}`,
      CstmrDrctDbtInitn: {
        GrpHdr: {
          MsgId: sepaText(lauf.msgId, 35), CreDtTm: lauf.erstelltAm, NbOfTxs: String(lauf.posten.length), CtrlSum: betragText(summe(lauf.posten)),
          InitgPty: { Nm: sepaText(g.name, 70) },
        },
        PmtInf: gruppen.map(({ seq, posten }) => ({
          PmtInfId: sepaText(`${lauf.msgId}-${seq}`, 35), PmtMtd: "DD", BtchBookg: "true", NbOfTxs: String(posten.length), CtrlSum: betragText(summe(posten)),
          PmtTpInf: { SvcLvl: { Cd: "SEPA" }, LclInstrm: { Cd: "CORE" }, SeqTp: seq },
          ReqdColltnDt: lauf.einzugAm,
          Cdtr: { Nm: sepaText(g.name, 70) },
          CdtrAcct: { Id: { IBAN: normalisiereIban(g.iban) } },
          CdtrAgt: bank(g.bic),
          ChrgBr: "SLEV",
          CdtrSchmeId: { Id: { PrvtId: { Othr: { Id: g.id.replace(/\s+/g, "").toUpperCase(), SchmeNm: { Prtry: "SEPA" } } } } },
          DrctDbtTxInf: posten.map((p) => ({
            PmtId: { EndToEndId: sepaText(p.endToEndId, 35) },
            InstdAmt: { "@_Ccy": "EUR", "#text": betragText(p.betragCent) },
            DrctDbtTx: { MndtRltdInf: { MndtId: sepaText(p.mandatsId, 35), DtOfSgntr: p.unterschriebenAm } },
            DbtrAgt: bank(p.schuldnerBic),
            Dbtr: { Nm: sepaText(p.schuldnerName, 70) },
            DbtrAcct: { Id: { IBAN: normalisiereIban(p.schuldnerIban) } },
            RmtInf: { Ustrd: sepaText(p.verwendungszweck, 140) },
          })),
        })),
      },
    },
  };
  const xml = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: "@_", format: true, indentBy: "  " }).build(dok) as string;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`;
}

// ---------------------------------------------------------------- Demo

function demo() {

  // IBAN: gültige Beispiel-IBANs, Schreibweisen, kaputte Varianten
  assert.equal(pruefeIban("DE89370400440532013000"), true);
  assert.equal(pruefeIban("AT611904300234573201"), true);
  assert.equal(pruefeIban("de89 3704 0044 0532 0130 00"), true);
  assert.equal(pruefeIban("DE88370400440532013000"), false, "falsche Prüfziffer");
  assert.equal(pruefeIban("AT621904300234573201"), false, "falsche Prüfziffer AT");
  assert.equal(pruefeIban("DE89370400440532013001"), false, "letzte Stelle geändert");
  assert.equal(pruefeIban("DE89370400440523013000"), false, "zwei Stellen vertauscht");
  assert.equal(pruefeIban("DE8937040044053201300"), false, "zu kurz für DE");
  assert.equal(pruefeIban("AT6119043002345732010"), false, "zu lang für AT");
  assert.equal(pruefeIban("US89370400440532013000"), false, "kein SEPA-Land");
  assert.equal(pruefeIban(""), false);
  console.log("IBAN: DE/AT gültig, 8 kaputte abgelehnt");

  // Gläubiger-ID: Geschäftsbereich (Stellen 5-7) zählt nicht mit
  assert.equal(pruefeGlaeubigerId("DE98ZZZ09999999999"), true);
  assert.equal(pruefeGlaeubigerId("DE98ABC09999999999"), true, "anderer Geschäftsbereich, gleiche Prüfziffer");
  assert.equal(pruefeGlaeubigerId("DE99ZZZ09999999999"), false);
  assert.equal(pruefeGlaeubigerId("DE98ZZZ09999999998"), false);
  assert.equal(pruefeGlaeubigerId("irgendwas"), false);
  console.log("Gläubiger-ID: DE98ZZZ09999999999 gültig, Geschäftsbereich ignoriert");

  // Sequenztypen: Mandat A neu mit zwei Posten im selben Lauf, Mandat B schon 3x eingezogen
  const seq = sequenzenImLauf([
    { mandatId: "A", einmalig: false, bisherigeEinzuege: 0, letzter: false },
    { mandatId: "A", einmalig: false, bisherigeEinzuege: 0, letzter: false },
    { mandatId: "B", einmalig: false, bisherigeEinzuege: 3, letzter: false },
    { mandatId: "C", einmalig: true, bisherigeEinzuege: 0, letzter: false },
    { mandatId: "D", einmalig: false, bisherigeEinzuege: 2, letzter: true },
  ]).map((p) => p.sequenz);
  assert.deepEqual(seq, ["FRST", "RCUR", "RCUR", "OOFF", "FNAL"]);
  console.log("Sequenztypen:", seq.join(" "));

  // Zeichensatz
  assert.equal(sepaText("Cora Müller-Strauß & Söhne", 70), "Cora Mueller-Strauss + Soehne");
  assert.equal(sepaText("René Façade «Ö» #1", 70), "Rene Facade Oe 1");
  assert.equal(sepaText("x".repeat(50), 35).length, 35);

  // Lauf mit zwei FRST- und einem RCUR-Posten
  const lauf: Pain008Lauf = {
    msgId: "MSG-DEMO-0001", erstelltAm: "2031-03-01T10:00:00", einzugAm: "2031-03-05",
    glaeubiger: { id: "DE98 ZZZ0 9999 9999 99", name: "Testverein Graz", iban: "DE89 3704 0044 0532 0130 00", bic: null },
    posten: [
      { endToEndId: "E2E-1", betragCent: 6000, sequenz: "FRST", mandatsId: "M-0001", unterschriebenAm: "2030-12-01", schuldnerName: "Anna Muster", schuldnerIban: "AT611904300234573201", schuldnerBic: null, verwendungszweck: "RE-2031-00001" },
      { endToEndId: "E2E-2", betragCent: 12050, sequenz: "FRST", mandatsId: "M-0002", unterschriebenAm: "2030-12-02", schuldnerName: "Bert Beispiel", schuldnerIban: "DE89370400440532013000", schuldnerBic: "COBADEFFXXX", verwendungszweck: "RE-2031-00002" },
      { endToEndId: "E2E-3", betragCent: 777, sequenz: "RCUR", mandatsId: "M-0003", unterschriebenAm: "2029-05-17", schuldnerName: "Cora Müller-Strauß & Söhne", schuldnerIban: "AT611904300234573201", schuldnerBic: null, verwendungszweck: "Beitrag 2031 – Jahresbeitrag" },
    ],
  };
  const xml = erzeugePain008(lauf);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.doesNotMatch(xml, /[äöüßÄÖÜ–]/, "nur SEPA-Zeichen");
  assert.doesNotMatch(xml, /& /, "kein rohes & im Text");

  const liste = <T>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);
  const d = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml).Document;
  assert.equal(d["@_xmlns"], "urn:iso:std:iso:20022:tech:xsd:pain.008.001.08");
  const kopf = d.CstmrDrctDbtInitn.GrpHdr;
  assert.equal(kopf.NbOfTxs, "3");
  assert.equal(kopf.CtrlSum, "188.27");
  const inf = liste<any>(d.CstmrDrctDbtInitn.PmtInf);
  assert.deepEqual(inf.map((p) => p.PmtTpInf.SeqTp), ["FRST", "RCUR"]);
  const nach = Object.fromEntries(inf.map((p) => [p.PmtTpInf.SeqTp, p]));
  assert.equal(nach.FRST.NbOfTxs, "2");
  assert.equal(nach.FRST.CtrlSum, "180.50");
  assert.equal(nach.RCUR.NbOfTxs, "1");
  assert.equal(nach.RCUR.CtrlSum, "7.77");
  for (const p of inf) {
    assert.equal(p.CdtrAcct.Id.IBAN, "DE89370400440532013000");
    assert.equal(p.CdtrSchmeId.Id.PrvtId.Othr.Id, "DE98ZZZ09999999999");
    assert.equal(p.CdtrAgt.FinInstnId.Othr.Id, "NOTPROVIDED");
  }
  const tx = inf.flatMap((p) => liste<any>(p.DrctDbtTxInf));
  const t2 = tx.find((t) => t.PmtId.EndToEndId === "E2E-2");
  assert.equal(t2.InstdAmt["@_Ccy"], "EUR");
  assert.equal(t2.InstdAmt["#text"], "120.50");
  assert.equal(t2.DbtrAgt.FinInstnId.BICFI, "COBADEFFXXX");
  const t3 = tx.find((t) => t.PmtId.EndToEndId === "E2E-3");
  assert.equal(t3.Dbtr.Nm, "Cora Mueller-Strauss + Soehne");
  assert.equal(t3.RmtInf.Ustrd, "Beitrag 2031 Jahresbeitrag");
  assert.equal(t3.DrctDbtTx.MndtRltdInf.DtOfSgntr, "2029-05-17");
  console.log(`pain.008: NbOfTxs ${kopf.NbOfTxs}, CtrlSum ${kopf.CtrlSum}, FRST 2/180.50, RCUR 1/7.77, Zeichensatz ok`);

  // Kaputte Beträge werden nicht still als "0.-5" oder "1.5" geschrieben
  assert.throws(() => erzeugePain008({ ...lauf, posten: [{ ...lauf.posten[0]!, betragCent: 12.5 }] }), /ganzen Cent/);
  assert.throws(() => erzeugePain008({ ...lauf, posten: [{ ...lauf.posten[0]!, betragCent: 0 }] }), /ganzen Cent/);
  // Unbekannter Sequenztyp (z. B. aus JSON) fällt nicht still aus den Gruppen
  assert.throws(() => erzeugePain008({ ...lauf, posten: [{ ...lauf.posten[0]!, sequenz: "XX" as Sequenz }] }), /Sequenztyp/);
  console.log("Demo grün");
}

// Läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1; beim Import passiert nichts.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === "1") {
  demo();
}

/*
 * E-Rechnung lesen: Factur-X/ZUGFeRD-XML aus dem PDF holen, CII und UBL auf dieselben Felder, Beträge in Cent, Plausi
 *
 * Wozu:      Eine eingehende Rechnung (Beleg-Upload, Buchhaltungs-Export) soll ohne Abtippen und ohne LLM ihre
 *            Kopf-Felder liefern: Lieferant, Nummer, Datum, Netto/USt/Brutto, Währung, UID. E-Rechnungen tragen
 *            diese Daten maschinenlesbar: als CII-XML (Factur-X, ZUGFeRD, XRechnung-CII), meist eingebettet in
 *            ein PDF, oder als UBL-XML (XRechnung-UBL, Peppol). Beide Formate landen hier auf DENSELBEN Feldern.
 * Ablauf:    1. PDF: eingebetteten Anhang mit festem Namen suchen (factur-x.xml, zugferd-invoice.xml,
 *               xrechnung.xml; ohne Groß-/Kleinschreibung), Größe begrenzen, als UTF-8 lesen.
 *            2. XML parsen: Namespace-Präfixe weg, Entitäten AUS, keine Typumwandlung (Beträge bleiben Strings).
 *            3. Wurzel CrossIndustryInvoice → CII-Pfade, Wurzel Invoice → UBL-Pfade, sonst alles null.
 *               Pfade nehmen bei wiederholten Elementen den ersten Wert; Nicht-Gefundenes ist null.
 *            4. Beträge per String-Zerlegung in ganze Cent (nie Fließkomma), Datum (CII-Format 102 "20250315"
 *               oder "2025-03-15") als YYYY-MM-DD.
 *            5. Plausi liefert kurze Grund-Codes (leer = plausibel): fehlt_<feld>, ungueltig_<feld>,
 *               summe_stimmt_nicht (netto + USt ≠ brutto), datum_in_zukunft, uid_format.
 * Herkunft:  Saos' eigener Code, myWebLib module/belege/src/xml.ts (felderAusXml, cii, ubl, Parser-Optionen),
 *            pdf.ts (lesePdf, nur der Anhang-Teil), geld.ts (dezimalZuCent), plausi.ts (plausi, uidGueltig,
 *            normalisiereUid; dort mit zod, hier ohne), Testideen aus belege.test.ts. Abhängigkeiten:
 *            fast-xml-parser (NaturalIntelligence, MIT), pdfjs-dist (Mozilla, Apache-2.0), für die Demo pdf-lib
 *            (Hopding, MIT). Die Beispiel-XMLs unten sind selbst geschrieben (keine fremden Musterrechnungen).
 * Braucht:   Node 22.18+ (führt .ts direkt aus), package.json mit "type": "module",
 *            npm i fast-xml-parser@5 pdfjs-dist@6 pdf-lib@1; fürs Typprüfen typescript und @types/node
 * Starten:   SNIPPET_DEMO=1 node e-rechnung-cii-ubl-und-pdf-lesen.ts
 *            (die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1, beim Import nicht)
 * Geprüft:   ja, am 2026-12-17 mit SNIPPET_DEMO=1 node (Node 26.15, fast-xml-parser 5.12.1, pdfjs-dist 6.5.438,
 *            pdf-lib 1.17.1): CII und UBL auf dieselben Felder, wiederholte Elemente → erster Wert, interne
 *            Entities bleiben Text, externe werfen, Plausi-Fälle (Summe, UID, Zukunft, Fehlendes), Cent-Umrechnung,
 *            Test-PDF mit Anhang factur-x.xml erzeugt und wieder ausgelesen, PDF ohne Anhang → null, zu großer
 *            Anhang → null; tsc --noEmit --strict --skipLibCheck (TypeScript 7.0.2) grün. NICHT gegen echte Rechnungen
 *            verschiedener Erzeuger geprüft und ohne XSD/Schematron-Validierung.
 *
 * Nicht gebaut: Positionen/Zeilen, Rabatte und Zuschläge auf Kopfebene, mehrere Steuersätze einzeln,
 *               XSD- oder Schematron-Validierung (EN 16931), Schreiben von E-Rechnungen, Textebene des PDFs
 *               (Scan/Text-PDF ist ein eigener Weg, im Original Stufe 2 mit LLM).
 *
 * Fallstricke:
 *   - Entitäten: XML aus dem Netz ist unvertrauenswürdig. processEntities: false heißt, &name; bleibt als Text
 *     stehen, keine Expansion (Billion Laughs). Eine externe Entity (SYSTEM "file:…") lehnt fast-xml-parser 5
 *     mit einem Fehler ab: felderAusXml wirft, der Aufrufer behandelt das wie kaputtes XML.
 *   - Typumwandlung: fast-xml-parser macht aus "100.10" sonst die Zahl 100.1 und aus "0042" die 42. Darum
 *     parseTagValue/parseAttributeValue: false; Rechnungsnummern mit führenden Nullen bleiben so erhalten.
 *   - CII hat bei TaxTotalAmount oft zwei Elemente (je Währung, mit currencyID). Hier gilt das erste; wer
 *     Fremdwährungsrechnungen bekommt, muss auf currencyID = InvoiceCurrencyCode filtern.
 *   - UBL kann mehrere TaxTotal haben (eins in Steuerwährung). Ebenfalls: erster Wert.
 *   - UID: im CII unter SpecifiedTaxRegistration mit schemeID="VA" (FC ist die Steuernummer, nicht die UID).
 *   - Gültige Struktur heißt nicht richtige Rechnung: die Plausi ist nur der erste Filter, ein Mensch bestätigt.
 *   - pdfjs-dist ist ESM-only und braucht in Node den Legacy-Build; JavaScript/XFA im PDF wird nicht ausgeführt.
 *   - „Heute“ für datum_in_zukunft: hier Europe/Vienna (wie im Original); andere Zeitzone als Parameter übergeben.
 */
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { XMLParser } from "fast-xml-parser";

// ---------------------------------------------------------------------------------------------------------------
// Beträge in Cent, ohne Fließkomma
// ---------------------------------------------------------------------------------------------------------------

const DEZIMAL = /^([+-]?)(\d{1,12})(?:\.(\d+))?$/;
const MAX_CENT = 2_147_483_647; // passt in eine integer-Spalte

/** "100.00" → 10000, "5" → 500, "5.1" → 510, "1.230" → 123. Mehr als zwei Nachkommastellen nur bei Nullen, sonst null. */
export function dezimalZuCent(roh: string): number | null {
  const m = DEZIMAL.exec(roh.trim());
  if (!m) return null;
  const [, vz, ganz = "0", nach = ""] = m;
  if (/[^0]/.test(nach.slice(2))) return null; // "1.005" wäre eine Rundung, keine Umrechnung
  const cent = Number(ganz) * 100 + Number(nach.slice(0, 2).padEnd(2, "0"));
  if (!Number.isSafeInteger(cent) || cent > MAX_CENT) return null;
  return vz === "-" ? -cent : cent;
}

// ---------------------------------------------------------------------------------------------------------------
// XML → Felder (CII und UBL)
// ---------------------------------------------------------------------------------------------------------------

export interface RechnungsFelder {
  lieferant: string | null;
  rechnungsnummer: string | null;
  datum: string | null; // YYYY-MM-DD
  netto_cent: number | null;
  ust_cent: number | null;
  brutto_cent: number | null;
  waehrung: string | null;
  uid: string | null;
}

const LEER: RechnungsFelder = {
  lieferant: null, rechnungsnummer: null, datum: null, netto_cent: null, ust_cent: null, brutto_cent: null, waehrung: null, uid: null,
};

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text",
  removeNSPrefix: true, // rsm:/ram:/cbc:/cac: weg; die Präfixe wählt der Erzeuger frei
  parseTagValue: false, parseAttributeValue: false, // Beträge und Nummern bleiben Strings
  processEntities: false, // keine Entitäten auflösen
  trimValues: true,
});

type Knoten = unknown;
const ersterWert = (n: Knoten): Knoten => (Array.isArray(n) ? n[0] : n);

/** Geht den Pfad entlang; bei Arrays (wiederholte Elemente) jeweils der erste Eintrag. */
function kind(n: Knoten, ...pfad: string[]): Knoten {
  let k = ersterWert(n);
  for (const p of pfad) {
    if (k === null || typeof k !== "object") return undefined;
    k = ersterWert((k as Record<string, Knoten>)[p]);
  }
  return k;
}

/** Text eines Elements, auch wenn es Attribute hat ({ "#text": ..., "@_currencyID": ... }). Leer → null. */
function text(n: Knoten): string | null {
  const k = ersterWert(n);
  if (typeof k === "string") return k.trim() || null;
  if (k && typeof k === "object") {
    const t = (k as Record<string, unknown>)["#text"];
    if (typeof t === "string") return t.trim() || null;
  }
  return null;
}

function attr(n: Knoten, name: string): string | null {
  const k = ersterWert(n);
  if (!k || typeof k !== "object") return null;
  const v = (k as Record<string, unknown>)[`@_${name}`];
  return typeof v === "string" ? v : null;
}

const cent = (n: Knoten): number | null => {
  const t = text(n);
  return t === null ? null : dezimalZuCent(t);
};

/** "20250315" (CII, Format 102) oder "2025-03-15" (UBL) → "2025-03-15", sonst null. */
function datum(t: string | null): string | null {
  if (!t) return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function cii(w: Knoten): RechnungsFelder {
  const dok = kind(w, "ExchangedDocument");
  const handel = kind(w, "SupplyChainTradeTransaction");
  const abwicklung = kind(handel, "ApplicableHeaderTradeSettlement");
  const verkaeufer = kind(handel, "ApplicableHeaderTradeAgreement", "SellerTradeParty");
  const summen = kind(abwicklung, "SpecifiedTradeSettlementHeaderMonetarySummation");
  // Steuerregistrierungen: mehrere möglich; die UID hat schemeID="VA".
  const roh = verkaeufer && typeof verkaeufer === "object" ? (verkaeufer as Record<string, Knoten>).SpecifiedTaxRegistration : undefined;
  const regs = roh === undefined ? [] : Array.isArray(roh) ? roh : [roh];
  const va = regs.find((r) => attr(kind(r, "ID"), "schemeID") === "VA");
  return {
    lieferant: text(kind(verkaeufer, "Name")),
    rechnungsnummer: text(kind(dok, "ID")),
    datum: datum(text(kind(dok, "IssueDateTime", "DateTimeString"))),
    netto_cent: cent(kind(summen, "TaxBasisTotalAmount")),
    ust_cent: cent(kind(summen, "TaxTotalAmount")),
    brutto_cent: cent(kind(summen, "GrandTotalAmount")),
    waehrung: text(kind(abwicklung, "InvoiceCurrencyCode")),
    uid: text(kind(va, "ID")),
  };
}

function ubl(w: Knoten): RechnungsFelder {
  const partei = kind(w, "AccountingSupplierParty", "Party");
  const summen = kind(w, "LegalMonetaryTotal");
  return {
    lieferant: text(kind(partei, "PartyLegalEntity", "RegistrationName")) ?? text(kind(partei, "PartyName", "Name")),
    rechnungsnummer: text(kind(w, "ID")),
    datum: datum(text(kind(w, "IssueDate"))),
    netto_cent: cent(kind(summen, "TaxExclusiveAmount")),
    ust_cent: cent(kind(w, "TaxTotal", "TaxAmount")),
    brutto_cent: cent(kind(summen, "TaxInclusiveAmount")),
    waehrung: text(kind(w, "DocumentCurrencyCode")),
    uid: text(kind(partei, "PartyTaxScheme", "CompanyID")),
  };
}

/** Wirft bei kaputtem XML; unbekannte Wurzel → alle Felder null. */
export function felderAusXml(xml: string): RechnungsFelder {
  const baum = parser.parse(xml) as Record<string, Knoten>;
  if (baum.CrossIndustryInvoice) return cii(baum.CrossIndustryInvoice);
  if (baum.Invoice) return ubl(baum.Invoice);
  return { ...LEER };
}

// ---------------------------------------------------------------------------------------------------------------
// PDF → eingebettetes XML (Factur-X / ZUGFeRD / XRechnung als Anhang)
// ---------------------------------------------------------------------------------------------------------------

const XML_NAMEN = new Set(["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"]);
export const MAX_ANHANG = 5 * 1024 * 1024;

/** Liefert den Inhalt des ersten passenden Anhangs oder null (kein Anhang, falscher Name, zu groß). */
export async function xmlAusPdf(bytes: Uint8Array, maxAnhang = MAX_ANHANG): Promise<string | null> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), // Kopie: pdf.js gibt den Puffer an den (Fake-)Worker ab
    useSystemFonts: false, disableFontFace: true, verbosity: 0,
    enableXfa: false, // kein XFA; pdf.js 6 führt kein eval mehr aus
  });
  const doc = await task.promise;
  try {
    // pdf.js 6: Map id → Metadaten; der Inhalt kommt (bei großen Anhängen) erst auf Nachfrage.
    const anhaenge = (await doc.getAttachments()) as Map<string, { filename?: string; content?: Uint8Array }> | null;
    for (const [id, a] of anhaenge ?? []) {
      if (!XML_NAMEN.has(String(a.filename ?? "").toLowerCase())) continue;
      const inhalt: Uint8Array | null | undefined = a.content ?? (await (doc as unknown as { getAttachmentContent(id: string): Promise<Uint8Array | null> }).getAttachmentContent(id));
      if (inhalt && inhalt.length <= maxAnhang) return new TextDecoder("utf-8").decode(inhalt);
    }
    return null;
  } finally {
    await task.destroy();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Plausi
// ---------------------------------------------------------------------------------------------------------------

/** Leerzeichen raus, Großbuchstaben; leer → null. */
export function normalisiereUid(uid: string | null | undefined): string | null {
  const u = (uid ?? "").replace(/\s+/g, "").toUpperCase();
  return u === "" ? null : u;
}

/** Österreich streng (ATU + 8 Ziffern, ohne Prüfziffer-Rechnung), andere Länder nur grob. */
export function uidGueltig(uid: string): boolean {
  if (uid.startsWith("AT")) return /^ATU\d{8}$/.test(uid);
  return /^[A-Z]{2}[A-Z0-9]{2,12}$/.test(uid);
}

const PFLICHT = ["lieferant", "rechnungsnummer", "datum", "netto_cent", "ust_cent", "brutto_cent", "waehrung"] as const;
const heuteIn = (zeitzone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zeitzone }).format(new Date());

/** Gibt es den Kalendertag wirklich? Date.parse nimmt auch 2025-02-31, darum Rundlauf. */
function kalenderTag(s: string): boolean {
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** Grund-Codes, leer = plausibel. `heute` (YYYY-MM-DD) nur für Tests überschreiben. */
export function plausi(f: RechnungsFelder, heute: string = heuteIn("Europe/Vienna")): string[] {
  const gruende: string[] = [];
  for (const k of PFLICHT) if (f[k] === null || f[k] === "") gruende.push(`fehlt_${k}`);
  if (gruende.length) return gruende;
  if (f.lieferant!.length > 300) return ["ungueltig_lieferant"];
  if (f.rechnungsnummer!.length > 100) return ["ungueltig_rechnungsnummer"];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.datum!) || !kalenderTag(f.datum!)) return ["ungueltig_datum"];
  if (!/^[A-Z]{3}$/.test(f.waehrung!)) return ["ungueltig_waehrung"];
  if (f.netto_cent! + f.ust_cent! !== f.brutto_cent!) gruende.push("summe_stimmt_nicht");
  if (f.datum! > heute) gruende.push("datum_in_zukunft");
  const uid = normalisiereUid(f.uid);
  if (uid !== null && !uidGueltig(uid)) gruende.push("uid_format");
  return gruende;
}

// ---------------------------------------------------------------------------------------------------------------
// Demo (nur bei direktem Aufruf mit SNIPPET_DEMO=1)
// ---------------------------------------------------------------------------------------------------------------

/** Selbst geschriebenes, minimales CII (nur die Kopf-Felder, kein vollständiges EN-16931-Dokument). */
function demoCii(o: { nr: string; datum: string; name: string; netto: string; ust: string; brutto: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocument>
    <ram:ID>${o.nr}</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${o.datum}</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>${o.name}</ram:Name>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">12 345/6789</ram:ID></ram:SpecifiedTaxRegistration>
        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">ATU12345678</ram:ID></ram:SpecifiedTaxRegistration>
      </ram:SellerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:TaxBasisTotalAmount>${o.netto}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">${o.ust}</ram:TaxTotalAmount>
        <ram:TaxTotalAmount currencyID="USD">999.99</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${o.brutto}</ram:GrandTotalAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}

/** Selbst geschriebenes, minimales UBL mit denselben Werten wie das CII-Beispiel. */
const DEMO_UBL = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>0042-2025</cbc:ID>
  <cbc:IssueDate>2025-03-15</cbc:IssueDate>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty><cac:Party>
    <cac:PartyName><cbc:Name>Demo Werkstatt</cbc:Name></cac:PartyName>
    <cac:PartyTaxScheme><cbc:CompanyID>ATU12345678</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
    <cac:PartyLegalEntity><cbc:RegistrationName>Demo Werkstatt GmbH</cbc:RegistrationName></cac:PartyLegalEntity>
  </cac:Party></cac:AccountingSupplierParty>
  <cac:TaxTotal><cbc:TaxAmount currencyID="EUR">20.02</cbc:TaxAmount></cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">100.10</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">100.10</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">120.12</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">120.12</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
</Invoice>`;

async function demo(): Promise<void> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const HEUTE = "2026-12-17";
  const erwartet: RechnungsFelder = {
    lieferant: "Demo Werkstatt GmbH", rechnungsnummer: "0042-2025", datum: "2025-03-15",
    netto_cent: 10010, ust_cent: 2002, brutto_cent: 12012, waehrung: "EUR", uid: "ATU12345678",
  };
  const ciiOk = demoCii({ nr: "0042-2025", datum: "20250315", name: "Demo Werkstatt GmbH", netto: "100.10", ust: "20.02", brutto: "120.12" });

  // 1. CII und UBL → dieselben Felder (führende Null der Nummer bleibt, erstes TaxTotalAmount gilt, VA statt FC).
  assert.deepEqual(felderAusXml(ciiOk), erwartet);
  assert.deepEqual(felderAusXml(DEMO_UBL), erwartet);
  assert.deepEqual(plausi(erwartet, HEUTE), []);
  console.log("ok  CII und UBL liefern dieselben Felder, Plausi leer");

  // 2. Unbekannte Wurzel → alles null, die Plausi macht daraus fehlt_*.
  assert.deepEqual(felderAusXml("<Bestellung><ID>1</ID></Bestellung>"), LEER);
  assert.deepEqual(plausi(LEER, HEUTE).slice(0, 2), ["fehlt_lieferant", "fehlt_rechnungsnummer"]);
  console.log("ok  unbekannte Wurzel → null, Plausi meldet fehlt_*");

  // 3. Entity-Deklarationen werden nicht aufgelöst: interne bleiben als Text stehen (keine Expansion),
  //    eine externe (SYSTEM) lehnt fast-xml-parser mit einem Fehler ab, statt etwas zu laden.
  const intern = `<?xml version="1.0"?>
<!DOCTYPE Invoice [
  <!ENTITY a "AAAAAAAAAA">
  <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
]>
<Invoice xmlns:cbc="x" xmlns:cac="y"><cbc:ID>&b;</cbc:ID>
  <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>&a; GmbH</cbc:Name></cac:PartyName></cac:Party></cac:AccountingSupplierParty>
</Invoice>`;
  const f = felderAusXml(intern);
  assert.equal(f.rechnungsnummer, "&b;");
  assert.equal(f.lieferant, "&a; GmbH");
  const extern = `<?xml version="1.0"?>
<!DOCTYPE Invoice [ <!ENTITY datei SYSTEM "file:///etc/passwd"> ]>
<Invoice xmlns:cbc="x"><cbc:ID>&datei;</cbc:ID></Invoice>`;
  assert.throws(() => felderAusXml(extern), /External entities are not supported/);
  console.log("ok  Entitäten: intern bleibt Text (", f.rechnungsnummer, "), extern wird abgelehnt");

  // 4. Cent ohne Fließkomma.
  const faelle: [string, number | null][] = [
    ["100.00", 10000], ["5", 500], ["5.1", 510], ["1.230", 123], ["-0.05", -5], ["0.29", 29],
    ["1.005", null], ["1,50", null], ["1e3", null], ["", null], ["21474836.48", null],
  ];
  for (const [roh, soll] of faelle) assert.equal(dezimalZuCent(roh), soll, roh);
  console.log("ok  dezimalZuCent:", faelle.length, "Fälle");

  // 5. Plausi-Fälle.
  assert.deepEqual(plausi({ ...erwartet, brutto_cent: 12013 }, HEUTE), ["summe_stimmt_nicht"]);
  assert.deepEqual(plausi({ ...erwartet, uid: "ATU1234567" }, HEUTE), ["uid_format"]);
  assert.deepEqual(plausi({ ...erwartet, uid: "atu 1234 5678" }, HEUTE), []); // normalisiert
  assert.deepEqual(plausi({ ...erwartet, uid: "DE123456789" }, HEUTE), []);
  assert.deepEqual(plausi({ ...erwartet, uid: null }, HEUTE), []); // UID darf fehlen
  assert.deepEqual(plausi({ ...erwartet, datum: "2027-01-02" }, HEUTE), ["datum_in_zukunft"]);
  assert.deepEqual(plausi({ ...erwartet, waehrung: "eur" }, HEUTE), ["ungueltig_waehrung"]);
  assert.deepEqual(plausi({ ...erwartet, datum: "2025-02-31" }, HEUTE), ["ungueltig_datum"]); // Tag gibt es nicht
  assert.deepEqual(plausi({ ...erwartet, datum: "2024-02-29" }, HEUTE), []); // Schaltjahr ok
  // Summe falsch im XML selbst (Brutto nicht netto + USt) → Grund, keine stille Korrektur.
  const falsch = felderAusXml(demoCii({ nr: "X-1", datum: "20250315", name: "Demo", netto: "10.00", ust: "2.00", brutto: "12.01" }));
  assert.deepEqual(plausi(falsch, HEUTE), ["summe_stimmt_nicht"]);
  // Betrag mit 3 Nachkommastellen ≠ 0 → null → fehlt_netto_cent.
  const krumm = felderAusXml(demoCii({ nr: "X-2", datum: "20250315", name: "Demo", netto: "10.005", ust: "2.00", brutto: "12.01" }));
  assert.deepEqual(plausi(krumm, HEUTE), ["fehlt_netto_cent"]);
  console.log("ok  Plausi: Summe, UID, Zukunft, Währung, krummer Betrag");

  // 6. PDF mit eingebettetem factur-x.xml erzeugen (pdf-lib) und mit pdf.js wieder auslesen.
  const pdfBauen = async (anhang?: { name: string; inhalt: string }) => {
    const d = await PDFDocument.create();
    const seite = d.addPage([595, 842]);
    seite.drawText("Rechnung 0042-2025 (Inhalt steht im XML)", { x: 50, y: 780, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
    if (anhang) await d.attach(new TextEncoder().encode(anhang.inhalt), anhang.name, { mimeType: "text/xml", description: "Factur-X" });
    return d.save();
  };
  const xml = await xmlAusPdf(await pdfBauen({ name: "factur-x.xml", inhalt: ciiOk }));
  assert.ok(xml !== null, "Anhang nicht gefunden");
  assert.deepEqual(felderAusXml(xml), erwartet);
  assert.equal(await xmlAusPdf(await pdfBauen({ name: "XRechnung.XML", inhalt: DEMO_UBL })), DEMO_UBL); // Name ohne Groß/Klein
  assert.equal(await xmlAusPdf(await pdfBauen({ name: "notiz.xml", inhalt: ciiOk })), null); // falscher Name
  assert.equal(await xmlAusPdf(await pdfBauen()), null); // kein Anhang
  assert.equal(await xmlAusPdf(await pdfBauen({ name: "factur-x.xml", inhalt: ciiOk }), 100), null); // zu groß
  console.log("ok  PDF: factur-x.xml eingebettet und wieder gelesen; falscher Name, ohne Anhang, zu groß → null");

  console.log("Demo grün.");
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === "1") {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

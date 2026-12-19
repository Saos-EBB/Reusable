/*
 * CSV-Import: eigener RFC-4180-Parser, Zeilenfehler, Probelauf, sicheres Geld-Parsing
 * Wozu:      Jemand pflegt Artikel in Excel und lädt die Datei hoch. Der Import muss mit dem zurechtkommen,
 *            was Excel wirklich schreibt (Semikolon, BOM, Anführungszeichen, Zeilenumbruch in der Zelle,
 *            "1.234,50 €"), muss Fehler mit der Zeilennummer aus Excel melden und darf bei einem einzigen
 *            Fehler nichts schreiben.
 * Ablauf:    1. parseCsv: Zustandsautomat über die Zeichen; Trenner aus der Kopfzeile erkannt.
 *            2. Kopfzeile prüfen: Pflichtspalten da, keine unbekannten Spalten.
 *            3. Jede Zeile in einen Artikel wandeln und mit denselben Regeln prüfen wie das Formular.
 *               Fehler sammeln, nicht beim ersten abbrechen.
 *            4. Doppelte Schlüssel innerhalb der Datei melden.
 *            5. importProducts: zählen, was neu und was geändert würde. Bei Fehlern oder Probelauf hier enden.
 *            6. Sonst alles schreiben; vorhandene Artikel bekommen nur die Spalten, die in der Datei standen.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-csv.ts, shop-admin.service.ts, shop-csv.spec.ts;
 *            YourBrand: backend/src/modules/core/shop/shop-csv.ts (gleiche Datei)
 * Braucht:   nichts (geprüft mit node v22, tsc 6). Die Datenbankseite steht in csv-import-eigener-parser.sql.
 * Starten:   node csv-import-eigener-parser.ts
 * Geprüft:   ja, am 2026-11-15 mit node csv-import-eigener-parser.ts und tsc --noEmit --strict
 *
 * Gegenüber dem Original geändert:
 * - Zeilennummern: das Original zählte nach dem Wegwerfen der Leerzeilen. Stand vor der fehlerhaften Zeile
 *   eine leere, zeigte die Meldung eine Zeile zu früh. Hier bekommt jeder Datensatz seine Nummer vor dem Filtern.
 * - Ein nie geschlossenes Anführungszeichen verschluckte still den Rest der Datei. Hier ist es ein Fehler.
 * - Cent werden aus den Ziffern zusammengesetzt statt über Number("39.90") * 100 (Gleitkomma).
 */
import assert from "node:assert/strict";

// ---- 1. Parser ----
export interface CsvRecord {
  line: number; // Nummer wie in Excel: Kopfzeile = 1, eine Zelle mit Zeilenumbruch zählt als EINE Zeile
  cells: string[];
}

export function parseCsv(text: string): CsvRecord[] {
  const src = text.replace(/^﻿/, ""); // Excel stellt bei "CSV UTF-8" ein BOM voran; sonst hieße die erste Spalte "﻿sku"
  // Deutsches Excel schreibt ";", weil das Komma dort Dezimaltrenner ist. Die Kopfzeile verrät es.
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = count(";") > count(",") ? ";" : ",";

  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let quoted = false;
  const endRecord = () => {
    cells.push(field);
    records.push({ line: records.length + 1, cells });
    cells = [];
    field = "";
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      // Innerhalb von Anführungszeichen ist alles Text, auch Trenner und Zeilenumbruch. Einzige Ausnahme:
      // "" steht für ein einzelnes Anführungszeichen.
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true; // nur am Feldanfang; in 3,5" Diskette bleibt es Text
    else if (c === delimiter) {
      cells.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++; // CRLF ist EIN Zeilenende
      endRecord();
    } else field += c;
  }
  if (quoted) throw new Error(`Anführungszeichen in Zeile ${records.length + 1} nicht geschlossen`);
  if (field !== "" || cells.length > 0) endRecord(); // letzte Zeile ohne Zeilenende am Dateischluss

  // Excel hängt gern Zeilen aus lauter Trennern an (";;;"). Erst jetzt filtern, damit die Nummern stimmen.
  return records.filter((r) => r.cells.some((f) => f.trim() !== ""));
}

// ---- Geldbetrag ----
/** "39,90", "39.90", "1.234,50 €", "1,234.50" -> Cent. null, wenn es keine oder keine eindeutige Zahl ist. */
export function parsePriceCents(raw: string): number | null {
  let s = raw.replace(/[\s€]/g, ""); // \s trifft auch das geschützte Leerzeichen, das Excel vor "€" setzt
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", "."); // deutsch: Punkt = Tausender, Komma = Dezimal
  // "12,345" kann 12,35 € oder 12.345 € heißen. Ein falsch geratener Preis ist teurer als eine Rückfrage.
  else if (s.includes(",") && !s.includes(".")) return null;
  else s = s.replace(/,/g, ""); // englisch: Komma = Tausender
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s); // "1.234" fällt hier durch: drei Nachkommastellen, mehrdeutig
  if (!match) return null;
  // Aus Ziffern rechnen, nicht mit Gleitkomma multiplizieren: 4.35 * 100 ergibt 434.99999999999994.
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null; // über 2^53 wäre die Zahl ungenau: lieber ablehnen
}

function parseBool(raw: string): boolean | undefined {
  const s = raw.trim().toLowerCase();
  if (["1", "true", "ja", "yes", "x"].includes(s)) return true;
  if (["0", "false", "nein", "no"].includes(s)) return false;
  return undefined;
}

// ---- 2.-4. Zeilen zu geprüften Artikeln ----
export interface Product {
  sku: string;
  title: string;
  priceCents: number;
  stock: number | null; // null = unbegrenzt
  active: boolean;
}

// Obergrenze passend zur SQL-Spalte `integer` (2 147 483 647): ein größerer Wert endete sonst erst in der Datenbank
// mit einem Fehler statt als Zeilenfehler im Import.
export const MAX_INT = 2_147_483_647;

/** Die Regeln für EINEN Artikel. Formular und Import rufen dieselbe Funktion; gäbe es zwei, liefen sie auseinander. */
export function validateProduct(p: Product): string[] {
  const problems: string[] = [];
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(p.sku)) problems.push("sku: 1-40 Zeichen aus A-Z, 0-9, - und _");
  if (p.title === "" || p.title.length > 200) problems.push("title: 1-200 Zeichen");
  if (!Number.isSafeInteger(p.priceCents) || p.priceCents <= 0) problems.push("price: muss größer als 0 sein");
  else if (p.priceCents > MAX_INT) problems.push(`price: zu groß (höchstens ${MAX_INT} Cent)`);
  if (p.stock !== null && (!Number.isSafeInteger(p.stock) || p.stock < 0 || p.stock > MAX_INT)) problems.push(`stock: ganze Zahl von 0 bis ${MAX_INT} oder leer`);
  return problems;
}

const REQUIRED = ["sku", "title", "price"] as const;
const KNOWN = new Set<string>([...REQUIRED, "stock", "active"]);
export const MAX_ROWS = 2000;

export interface RowError {
  line: number;
  message: string;
}

export interface CsvImport {
  products: Product[];
  errors: RowError[];
  columns: string[]; // Spalten der Kopfzeile: beim Aktualisieren werden nur diese überschrieben
}

export function csvToProducts(text: string): CsvImport {
  const fail = (message: string, columns: string[] = []): CsvImport => ({ products: [], errors: [{ line: 1, message }], columns });
  let records: CsvRecord[];
  try {
    records = parseCsv(text);
  } catch (error) {
    return fail((error as Error).message);
  }
  const head = records[0];
  if (!head) return fail("Datei ist leer");

  const header = head.cells.map((h) => h.trim().toLowerCase());
  const missing = REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) return fail(`Spalten fehlen: ${missing.join(", ")}`, header);
  // Unbekannte Spalten ablehnen statt ignorieren: "preis" statt "price" fiele sonst erst auf, wenn alle Preise fehlen.
  const unknown = header.filter((h) => h !== "" && !KNOWN.has(h));
  if (unknown.length) return fail(`Unbekannte Spalten: ${unknown.join(", ")}`, header);
  if (records.length - 1 > MAX_ROWS) return fail(`Höchstens ${MAX_ROWS} Zeilen pro Import`, header);

  const products: Product[] = [];
  const errors: RowError[] = [];
  const firstSeen = new Map<string, number>();

  for (const { line, cells } of records.slice(1)) {
    const get = (column: string) => (cells[header.indexOf(column)] ?? "").trim();
    // Mehr Felder als Spalten heißt fast immer: ein Trenner im Text ohne Anführungszeichen. Dann sind alle
    // Felder dahinter verrutscht, und die Zeile darf nicht "so ungefähr" übernommen werden.
    if (cells.slice(header.length).some((c) => c.trim() !== "")) {
      errors.push({ line, message: "Mehr Felder als Spalten: Trennzeichen im Text in Anführungszeichen setzen" });
      continue;
    }
    const priceCents = parsePriceCents(get("price"));
    if (priceCents === null) {
      errors.push({ line, message: `Preis „${get("price")}“ ist keine eindeutige Zahl` });
      continue;
    }
    const active = get("active") === "" ? true : parseBool(get("active"));
    if (active === undefined) {
      errors.push({ line, message: `active „${get("active")}“: ja/nein erwartet` });
      continue;
    }
    // Number("") ist 0, Number("1e3") 1000 und Number("0x10") 16: Bestand nur als reine Ziffernfolge zulassen,
    // alles andere wird NaN und von validateProduct gemeldet.
    const stockRaw = get("stock").trim();
    const product: Product = { sku: get("sku"), title: get("title"), priceCents, stock: stockRaw === "" ? null : /^\d+$/.test(stockRaw) ? Number(stockRaw) : NaN, active };
    const problems = validateProduct(product);
    if (problems.length) {
      errors.push({ line, message: problems.join("; ") });
      continue;
    }
    const earlier = firstSeen.get(product.sku);
    if (earlier !== undefined) {
      errors.push({ line, message: `SKU ${product.sku} steht schon in Zeile ${earlier}` });
      continue;
    }
    firstSeen.set(product.sku, line);
    products.push(product);
  }
  return { products, errors, columns: header };
}

// ---- 5.-6. Import: alles oder nichts, optional nur als Probelauf ----
const FIELD_OF_COLUMN: Record<string, keyof Product> = { title: "title", price: "priceCents", stock: "stock", active: "active" };

/** store steht für die Datenbanktabelle (Schlüssel: sku). */
export function importProducts(store: Map<string, Product>, csv: string, dryRun: boolean) {
  const { products, errors, columns } = csvToProducts(csv);
  const updated = products.filter((p) => store.has(p.sku)).length;
  const result = { created: products.length - updated, updated, errors };
  // Der Probelauf läuft durch denselben Code wie der echte Import und biegt erst hier ab. So zeigt er genau
  // das, was der echte Lauf täte.
  if (errors.length > 0 || dryRun || products.length === 0) return { ...result, written: false };

  for (const product of products) {
    const existing = store.get(product.sku);
    if (!existing) {
      store.set(product.sku, product);
      continue;
    }
    // Nur Spalten überschreiben, die in der Datei standen. Eine Preisliste mit "sku;title;price" darf den
    // Lagerbestand nicht auf den Vorgabewert zurücksetzen.
    const patch: Partial<Product> = {};
    for (const column of columns) {
      const key = FIELD_OF_COLUMN[column];
      if (key) Object.assign(patch, { [key]: product[key] });
    }
    store.set(product.sku, { ...existing, ...patch });
  }
  return { ...result, written: true };
}

// ---- Demo ----
assert.deepEqual(
  parseCsv('﻿a;b\r\n"x;1";"sagt ""hi"""\r\n;;\r\n"zwei\nZeilen";3,5" Diskette').map((r) => [r.line, ...r.cells]),
  [[1, "a", "b"], [2, "x;1", 'sagt "hi"'], [4, "zwei\nZeilen", '3,5" Diskette']], // Zeile 3 (";;") fehlt, die Nummern bleiben
);
assert.deepEqual(parseCsv("a,b\n1,2\n").map((r) => r.cells), [["a", "b"], ["1", "2"]]);
assert.throws(() => parseCsv('a;b\n"offen;1\n2;3'), /Zeile 2 nicht geschlossen/);

for (const [raw, cents] of [
  ["39,90", 3990], ["39.90", 3990], ["1.234,50 €", 123450], ["1,234.50", 123450], ["4,35", 435], ["12", 1200], ["7,5", 750],
  ["12,345", null], ["1.234", null], ["abc", null], ["", null], ["-5", null], ["99999999999999999999", null],
] as const) {
  assert.equal(parsePriceCents(raw), cents, raw);
}

const store = new Map<string, Product>([["A-1", { sku: "A-1", title: "Alt", priceCents: 1000, stock: 7, active: false }]]);

// Datei mit Fehlern: alle Fehler auf einmal, mit Excel-Zeilennummern, und nichts wird geschrieben.
const broken = ["sku;title;price", "A-1;Mütze;12,50", ";;", "B-2;Schal;12,345", "A-1;Mütze doppelt;9", "C-3;a;b;1;2"].join("\r\n");
const failed = importProducts(store, broken, false);
assert.equal(failed.written, false);
assert.deepEqual(failed.errors.map((e) => e.line), [4, 5, 6]);
assert.match(failed.errors[1]!.message, /schon in Zeile 2/);
assert.equal(store.get("A-1")!.title, "Alt");

const good = 'sku;title;price\r\nA-1;"Mütze; rot";12,50\r\nB-2;Schal;1.234,50 €\r\n';
assert.deepEqual(importProducts(store, good, true), { created: 1, updated: 1, errors: [], written: false }); // Probelauf
assert.equal(store.size, 1);

assert.equal(importProducts(store, good, false).written, true);
// Vorhandener Artikel: Titel und Preis aus der Datei, Bestand und active unangetastet (standen nicht in der Datei).
assert.deepEqual(store.get("A-1"), { sku: "A-1", title: "Mütze; rot", priceCents: 1250, stock: 7, active: false });
assert.deepEqual(store.get("B-2"), { sku: "B-2", title: "Schal", priceCents: 123450, stock: null, active: true });

// Obergrenzen: Preis und Bestand passen in `integer`; Bestand nur als reine Ziffernfolge (kein 1e3, kein 0x10).
const limits = csvToProducts(["sku;title;price;stock", "A;x;99999999999999999999;1", "B;x;99999999999,99;1", "C;x;5;1e3", "D;x;5;0x10", "E;x;5;99999999999", "F;x;21474836,47;2147483647"].join("\n"));
assert.deepEqual(limits.errors.map((e) => e.line), [2, 3, 4, 5, 6]);
assert.match(limits.errors[0]!.message, /keine eindeutige Zahl/);
assert.match(limits.errors[1]!.message, /price: zu groß/);
assert.match(limits.errors[2]!.message, /stock: ganze Zahl/);
assert.equal(limits.products.length, 1, "Grenzwert selbst ist erlaubt (21474836,47 € und Bestand 2147483647)");

assert.match(csvToProducts("sku;titel;price\nA;b;1").errors[0]!.message, /Spalten fehlen: title/);
assert.match(csvToProducts("sku;title;price;farbe\nA;b;1;rot").errors[0]!.message, /Unbekannte Spalten: farbe/);
console.log("ok");

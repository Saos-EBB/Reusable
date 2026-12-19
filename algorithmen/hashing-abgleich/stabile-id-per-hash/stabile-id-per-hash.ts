/*
 * Stabile ID aus normalisierten Feldern per SHA-256
 * Wozu:      Derselbe Datensatz kommt aus mehreren Quellen in leicht anderer Schreibweise (hier: dieselbe Stelle
 *            auf zwei Jobportalen). Die ID wird nicht vergeben, sondern aus dem Inhalt berechnet: gleiche Stelle
 *            = gleiche ID, egal woher. Speichern unter dieser ID entfernt Dubletten von selbst.
 * Ablauf:    1. Die Felder wählen, die den Datensatz fachlich ausmachen (hier Titel + Firma, NICHT die URL).
 *            2. Jedes Feld normalisieren: Unwichtiges entfernen (Gender-Marker, Rechtsform, Diakritika),
 *               Kleinschreibung, Interpunktion und Leerraum zu EINEM Leerzeichen.
 *            3. Die Felder als JSON-Array serialisieren (eindeutige Feldgrenzen) und mit SHA-256 hashen.
 *            4. Den Hex-Wert auf 16 Zeichen (64 Bit) kürzen.
 * Herkunft:  eigenes Projekt (privat): lib/hash.ts, test/hash.test.ts; einfachere Vorstufe in
 *            eigenes Projekt (privat): tools/scrape-to-mail/lib/hash.ts (nur trim, klein, Leerraum)
 * Braucht:   node:crypto (geprüft mit node v22, tsc 6)
 * Starten:   node stabile-id-per-hash.ts
 * Geprüft:   ja, am 2026-11-15 mit node stabile-id-per-hash.ts und tsc --noEmit --strict; die IDs der Demo
 *            stimmen mit der Java- und der Python-Fassung überein
 *
 * Fallstrick: Wer die Normalisierung später ändert, ändert die IDs. Schon gespeicherte Datensätze tragen dann
 * die alte ID und werden nicht mehr als Dublette erkannt. Dagegen hilft ein Test mit fest eingetragenen IDs
 * (siehe Demo) und ein Abgleich über die neu berechnete ID (Eintrag duplikate-finden-und-mergen).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

// Rechtsformen am Ende des Firmennamens. Die LÄNGSTE zuerst: sonst passt "kg" auf "GmbH & Co KG" und
// "GmbH & Co" bleibt stehen.
const LEGAL_FORM_RE = /\s*[,.]?\s*\b(gmbh\s*(?:&|und)\s*co\s*kg|gesmbh|gmbh|mbh|co\s*kg|ohg|ag|kg|og|e\.?u\.?)\b\.?\s*$/i;

// Gender-Marker im Stellentitel: "(m/w/d)", "w-m-d", "m/f/x" in jeder Reihenfolge. Sie werden entfernt, nicht
// vereinheitlicht, denn sie unterscheiden keine zwei Stellen.
const GENDER_MARKER_RE = /\(?\b[mwfdx](?:[/-][mwfdx]){1,3}\b\)?/gi;

// Angehängte Gender-Endungen: "Entwickler:in", "Expert*in", "Kolleg_innen". Der Anker ist das Satzzeichen;
// ein Wort, das nur auf "in" endet (Berlin, Marketing), bleibt unberührt.
const GENDER_SUFFIX_RE = /(\p{L})[:*_/]in(?:nen)?\b/giu;

/** "RÜBIG" -> "RUBIG": NFD zerlegt Ü in U + Trema-Zeichen, die Zeichen U+0300..U+036F fliegen dann raus.
 *  ß hat keine Zerlegung und muss von Hand ersetzt werden. */
function stripDiacritics(s: string): string {
  return s.replace(/ß/g, "ss").normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Alles, was kein Buchstabe und keine Ziffer ist, wird zu EINEM Leerzeichen. Nur Leerraum zu vereinheitlichen
 *  reicht nicht (echter Fall: ein Portal schrieb "Engineer (m/w/d) – 1st Level", das andere ohne Gedankenstrich). */
function collapse(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function normalizeTitle(s: string): string {
  // Reihenfolge zählt: die Gender-Regeln hängen an Satzzeichen ("/", ":", "*") und müssen laufen, BEVOR
  // collapse() die Satzzeichen entfernt.
  return collapse(s.replace(GENDER_MARKER_RE, " ").replace(GENDER_SUFFIX_RE, "$1"));
}

function normalizeCompany(s: string): string {
  return collapse(stripDiacritics(s).replace(LEGAL_FORM_RE, ""));
}

export function stableId(record: { title: string; company: string }): string {
  // JSON.stringify statt "titel|firma": mit einem Trennzeichen ergäben ("a|b", "c") und ("a", "b|c") denselben
  // Text und damit dieselbe ID. JSON setzt Anführungszeichen um jedes Feld und maskiert sie im Inhalt.
  const canonical = JSON.stringify([normalizeTitle(record.title), normalizeCompany(record.company)]);
  // 16 Hex-Zeichen = 64 Bit. Für einige Millionen Datensätze ist eine zufällige Kollision praktisch ausgeschlossen
  // (Geburtstagsgrenze bei etwa 4 Milliarden). Nicht als Sicherheitsmerkmal verwenden: die ID ist erratbar.
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

// ---- Demo ----
const id = (title: string, company: string) => stableId({ title, company });

const base = id("Junior Dev", "ACME");
assert.match(base, /^[0-9a-f]{16}$/);
assert.equal(id(" junior   dev ", "acme"), base); // Leerraum, Groß/Klein
assert.notEqual(id("a|b", "c"), id("a", "b|c")); // Trennzeichen im Inhalt führt nicht zur Kollision

assert.equal(id("Dev", "RÜBIG GmbH & Co KG"), id("Dev", "Rubig")); // Rechtsform + Diakritika
assert.equal(id("Dev", "Straßenbau Huber AG"), id("Dev", "Strassenbau Huber"));

const plain = id("Junior-Projektleiter Elektrotechnik", "ACME");
assert.equal(id("Junior-Projektleiter Elektrotechnik (m/w/d)", "ACME"), plain);
assert.equal(id("Junior-Projektleiter Elektrotechnik w-m-d", "ACME"), plain);
assert.equal(id("Technical Support Engineer (m/w/d) – 1st Level", "ACME"), id("Technical Support Engineer 1st Level", "ACME"));
assert.equal(id("Entwickler:in Backend", "ACME"), id("Entwickler Backend", "ACME"));
assert.notEqual(id("Marketing in Berlin", "ACME"), id("Marketg Berl", "ACME")); // "in" ohne Satzzeichen bleibt

assert.notEqual(id("Dev", ""), id("Dev", "ACME")); // leere Firma ist ein eigener Schlüssel, kein Platzhalter

// Festgeschriebene IDs: schlägt das fehl, wurde die Normalisierung geändert und der Altbestand trägt andere IDs.
assert.equal(base, "dc6e706d7b4355ff");
assert.equal(id("Softwareentwickler:in (m/w/d) – Köln", "Müller & Söhne GmbH"), "9e935a4f38dcafcb");
console.log("ok", base, id("Softwareentwickler:in (m/w/d) – Köln", "Müller & Söhne GmbH"));

/*
 * Datensätze aus Textdatei lesen und per Prüfziffer aussortieren
 *
 * Wozu:      Eine Datei enthält pro Zeile einen Datensatz, dessen letzte Stelle eine Prüfziffer
 *            ist. Beschädigte oder vertippte Zeilen sollen erkannt und getrennt gesammelt werden,
 *            bevor mit den gültigen gerechnet wird.
 *            Format hier: Seriennummer;z1;z2;z3;z4;z5;z6;Prüfziffer   (Lottoschein mit 6 Zahlen)
 * Ablauf:    1. Datei zeilenweise lesen (Stream wird sicher wieder geschlossen).
 *            2. Je Zeile die Prüfsumme über alles vor der letzten Stelle bilden und vergleichen.
 *            3. Gültige Zeilen in Objekte umwandeln, ungültige mit Seriennummer merken.
 *            4. Gültige auswerten (hier: Anzahl Scheine mit 3, 4, 5, 6 Richtigen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (transferTxtToArray, validate, getTip), dort Java
 * Braucht:   Node 22 (führt .ts direkt aus); fürs Typprüfen mit tsc zusätzlich @types/node
 * Starten:   node pruefziffer-zeilen-validieren.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict (--types node) und node pruefziffer-zeilen-validieren.ts
 */
import { createReadStream, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

interface Ticket {
  serial: string;
  numbers: number[];
}

/**
 * Summe der ZEICHENCODES modulo 10, nicht der Ziffernwerte. Die Trennzeichen ";" (Code 59) zählen
 * mit. Wer hier Number(c) rechnet, bekommt andere Ergebnisse als das Programm, das die Datei
 * erzeugt hat. Beide Seiten müssen dieselbe Regel verwenden.
 */
function checkDigit(payload: string): number {
  let sum = 0;
  for (let i = 0; i < payload.length; i++) sum += payload.charCodeAt(i);
  return sum % 10;
}

function isValid(line: string): boolean {
  // Regex statt Number(): Number(" ") und Number("") ergeben 0 und gingen als Ziffer durch.
  return /\d$/.test(line) && checkDigit(line.slice(0, -1)) === Number(line.at(-1));
}

/** Eine Zeile kann eine passende Prüfziffer haben und trotzdem unbrauchbar sein. */
function toTicket(fields: string[]): Ticket | null {
  if (fields.length !== 8) return null;
  const numberFields = fields.slice(1, 7);
  if (!numberFields.every((field) => /^\d+$/.test(field))) return null;
  return { serial: fields[0]!, numbers: numberFields.map(Number) };
}

async function readTickets(path: string): Promise<{ valid: Ticket[]; invalidSerials: string[] }> {
  const valid: Ticket[] = [];
  const invalidSerials: string[] = [];
  // readline liest zeilenweise, ohne die ganze Datei in den Speicher zu laden.
  // crlfDelay: Infinity behandelt \r\n als EINEN Zeilenumbruch (Dateien aus Windows).
  const stream = createReadStream(path, { encoding: "utf8" });
  try {
    for await (const raw of createInterface({ input: stream, crlfDelay: Infinity })) {
      const line = raw.trim();
      if (line === "") continue;
      // split statt fester Positionen (slice(0, 5)): die Seriennummer darf beliebig lang sein.
      const fields = line.split(";");
      const ticket = isValid(line) ? toTicket(fields) : null;
      // Zwei Listen füllen statt mit splice() aus dem Array zu löschen, über das gerade
      // iteriert wird (dabei würde das nachgerückte Element übersprungen).
      if (ticket) valid.push(ticket);
      else invalidSerials.push(fields[0]!);
    }
  } finally {
    stream.destroy(); // gibt die Datei auch bei einem Fehler mitten in der Schleife frei
  }
  return { valid, invalidSerials };
}

/** hits[n] = Anzahl Scheine mit genau n Richtigen. */
function countHits(tickets: Ticket[], draw: Set<number>): number[] {
  const hits = new Array<number>(7).fill(0);
  for (const ticket of tickets) {
    const matches = ticket.numbers.filter((n) => draw.has(n)).length;
    hits[matches]!++;
  }
  return hits;
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}
const withCheckDigit = (payload: string) => payload + checkDigit(payload);

const wrong = (checkDigit("100003;6;7;11;27;37;41;") + 1) % 10;
const lines = [
  withCheckDigit("100001;1;3;13;14;18;44;"), // 6 Richtige
  withCheckDigit("100002;1;3;13;20;30;40;"), // 3 Richtige
  `100003;6;7;11;27;37;41;${wrong}`, // falsche Prüfziffer
  withCheckDigit("100004;2;4;6;8;10;12;"), // 0 Richtige
  "",
  withCheckDigit("100005;1;3;13;14;"), // Prüfziffer stimmt, aber Zahlen fehlen
  withCheckDigit("100006;1;3;13;14;18;45;"), // 5 Richtige
];
// Vorgerechnet: Summe der Zeichencodes von "1;" ist 49 + 59 = 108, also Prüfziffer 8.
check(checkDigit("1;") === 8, "Zeichencodes samt Trennzeichen");

// In eine Funktion verpackt: "await" auf oberster Ebene geht nur in ES-Modulen (package.json "type": "module").
async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "tickets-"));
  try {
    const file = join(dir, "tickets.txt");
    writeFileSync(file, lines.join("\r\n") + "\r\n", "utf8");

    const { valid, invalidSerials } = await readTickets(file);
    check(valid.length === 4, "vier gültige Scheine");
    check(invalidSerials.join() === "100003,100005", "zwei aussortiert");

    const hits = countHits(valid, new Set([1, 3, 13, 14, 18, 44]));
    check(hits[0] === 1 && hits[3] === 1 && hits[5] === 1 && hits[6] === 1, "Trefferverteilung");

    console.log(`gültig: ${valid.length}, ungültig: ${invalidSerials.join(", ")}`);
    console.log(`3er: ${hits[3]}, 4er: ${hits[4]}, 5er: ${hits[5]}, 6er: ${hits[6]}`);
    console.log("ok");
  } finally {
    rmSync(dir, { recursive: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

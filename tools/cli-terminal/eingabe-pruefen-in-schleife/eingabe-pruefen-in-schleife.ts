/*
Konsoleneingabe so lange wiederholen, bis sie gültig ist

Wozu:      Ein Konsolenprogramm soll bei Tippfehlern nicht abstürzen und nicht mit halb gültigen Werten
           weiterarbeiten. Kleine Lesefunktionen je Eingabeart fragen so lange nach, bis der Wert passt;
           der restliche Code bekommt nur fertige Werte (number, Date, boolean).
Ablauf:    1. Zeilenquelle: readline-Interface als asynchroner Iterator (eine Zeile pro `next()`).
           2. Eine allgemeine Schleife `ask(frage, pruefer)`: Zeile holen, trimmen, Prüfer aufrufen.
           3. Der Prüfer liefert `{ ok: true, value }` oder `{ ok: false, error }` (Typ `Parsed<T>`).
           4. Fehler -> Hinweis ausgeben, erneut fragen. Sonst Wert zurückgeben.
           5. Eingabeende (Strg+D, leere Pipe) -> Fehler werfen statt endlos zu fragen.
Herkunft:  eigenes Projekt (privat): src/UI/Menu.java; java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
           (aus Java übertragen)
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node eingabe-pruefen-in-schleife.ts               (Selbsttest mit vorgegebenen Eingaben)
           node eingabe-pruefen-in-schleife.ts --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `node eingabe-pruefen-in-schleife.ts` und
           `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --types node` (Befehl am 2026-12-03 korrigiert: mit nodenext scheitert await auf oberster Ebene, TS1309)

Fallstricke:
- `regex.test(text)` sucht irgendwo im Text. Für "ganzer Text" immer `^…$` schreiben.
- Für Buchstaben mit Umlauten und Akzenten `\p{L}` und das Flag `u`. `[a-zA-Z]` verliert ä, é, ß.
- `Number('')` ist 0, `Number(' 7 ')` ist 7, `parseInt('7abc')` ist 7. Erst die Form per Regex prüfen,
  dann umwandeln.
- `new Date('2024-02-30')` wirft nicht: je nach Engine kommt der 1. März oder "Invalid Date" heraus.
  Gültigkeit prüfen, indem man das Datum baut und Jahr/Monat/Tag zurückliest.
- `rl.question()` mit await verliert Zeilen, wenn die Eingabe aus einer Pipe schneller kommt, als gefragt
  wird. Der asynchrone Iterator puffert und verliert nichts.
- Der Diskriminator `ok` lässt TypeScript nach `if (!result.ok)` wissen, dass `value` existiert.
- Erst trimmen, dann prüfen; sonst gilt "   " als Name.
*/
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (error: string): Parsed<never> => ({ ok: false, error });

/** Baut die Fragefunktion über einer beliebigen Zeilenquelle (Tastatur oder vorgegebener Text). */
function createAsker(input: NodeJS.ReadableStream, print: (text: string) => void = (t) => process.stdout.write(t)) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();

  async function ask<T>(prompt: string, parse: (text: string) => Parsed<T>): Promise<T> {
    for (;;) {
      print(`${prompt}: `);
      const next = await lines.next();
      if (next.done) throw new Error(`Eingabe beendet, bevor "${prompt}" beantwortet war`);
      const result = parse(next.value.trim());
      if (result.ok) return result.value;
      print(`  Fehler: ${result.error}\n`);
    }
  }
  return { ask, close: () => rl.close() };
}

// ── Prüfer je Eingabeart: reine Funktionen, einzeln testbar ──────────────────────────────────────────
/** Grenzen als Parameter statt einer kopierten Funktion pro Bereich. */
const parseChoice = (min: number, max: number) => (text: string): Parsed<number> => {
  if (!/^\d{1,3}$/.test(text)) return fail('bitte eine Zahl eingeben');
  const n = Number(text);
  return n >= min && n <= max ? ok(n) : fail(`nur ${min} bis ${max}`);
};

const parseName = (text: string): Parsed<string> =>
  /^\p{L}[\p{L} '-]{1,29}$/u.test(text) ? ok(text) : fail("2-30 Zeichen, nur Buchstaben, Leerzeichen, - und '");

/** Bleibt Text: eine PLZ "01234" darf ihre führende Null nicht verlieren. */
const parseDigits = (minLength: number, maxLength: number) => (text: string): Parsed<string> =>
  new RegExp(`^\\d{${minLength},${maxLength}}$`).test(text)
    ? ok(text)
    : fail(`nur Ziffern, ${minLength} bis ${maxLength} Stellen`);

function parseDate(text: string): Parsed<Date> {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return fail('Form JJJJ-MM-TT');
  const [year, month, day] = match.slice(1).map(Number) as [number, number, number];
  // UTC, damit keine Zeitzone den Tag verschiebt. Der 30.2. wird zum 1.3. -> Rücklesen deckt das auf.
  const date = new Date(Date.UTC(year, month - 1, day));
  const real = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return real ? ok(date) : fail('dieses Datum gibt es nicht');
}

function parseYesNo(text: string): Parsed<boolean> {
  switch (text.toLowerCase()) {
    case 'j': case 'ja': case 'y': case 'true': return ok(true);
    case 'n': case 'nein': case 'no': case 'false': return ok(false);
    default: return fail('nur j oder n');
  }
}

// ── Demo / Selbsttest ────────────────────────────────────────────────────────────────────────────────
async function selfTest(): Promise<void> {
  const script = ['abc', '7', '2', 'R2D2', '  Zoë Müller-Lüdenscheidt  ', '12a', '01234',
    '2024-2-3', '2024-02-30', '2024-02-29', 'vielleicht', 'J'].join('\n') + '\n';
  const { ask, close } = createAsker(Readable.from([script]));

  assert.equal(await ask('Wahl (1-3)', parseChoice(1, 3)), 2);
  assert.equal(await ask('Name', parseName), 'Zoë Müller-Lüdenscheidt');
  assert.equal(await ask('PLZ', parseDigits(4, 5)), '01234');
  assert.equal((await ask('Geburtstag (JJJJ-MM-TT)', parseDate)).toISOString().slice(0, 10), '2024-02-29');
  assert.equal(await ask('Regeln bekannt (j/n)', parseYesNo), true);
  await assert.rejects(ask('Wahl (1-3)', parseChoice(1, 3)), /Eingabe beendet/);
  close();
  console.log('\nDemo ok');
}

if (process.argv.includes('--interaktiv')) {
  const { ask, close } = createAsker(process.stdin);
  try {
    const choice = await ask('Wahl (1-3)', parseChoice(1, 3));
    const name = await ask('Name', parseName);
    const day = await ask('Geburtstag (JJJJ-MM-TT)', parseDate);
    console.log(`${choice} / ${name} / ${day.toISOString().slice(0, 10)}`);
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    close(); // sonst hält das offene stdin den Prozess am Leben
  }
} else {
  await selfTest();
}

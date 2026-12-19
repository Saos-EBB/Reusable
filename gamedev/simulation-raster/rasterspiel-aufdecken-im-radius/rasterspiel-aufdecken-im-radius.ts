/*
 * Rasterspiel mit Feldcodes und Aufdecken im Umkreis
 *
 * Wozu:      Gerüst für Rasterspiele im Terminal (Minesweeper, Schiffe versenken, Brettspiele): ein 2D-Feld aus
 *            Zustandscodes, Eingaben wie "B7" prüfen und in Indizes umrechnen, einen Umkreis um ein Feld bearbeiten,
 *            ohne über den Rand zu greifen, und das Spielende über Zähler bestimmen.
 * Ablauf:    1. Feld füllen: jeder Wert ist ein Code (Mine, sicher mit Radius 0/1/2, aufgedeckt, aufgedeckte Mine).
 *            2. Eingabe lesen, auf Form und Grenzen prüfen, in (Zeile, Spalte) umrechnen.
 *            3. Der Code des gewählten Feldes bestimmt den Radius: 1×1, 3×3 oder 5×5 wird aufgedeckt. Mine = verloren.
 *            4. Im Umkreis jedes Feld innerhalb der Grenzen umsetzen und dabei zwei Zähler führen.
 *            5. Gewonnen, wenn alle sicheren Felder aufgedeckt oder alle Minen im Umkreis sichtbar geworden sind.
 *            Bewusst anders als echtes Minesweeper: keine Nachbarzahlen, kein rekursives Aufdecken.
 * Herkunft:  eigenes Projekt (privat): MineSweaper/MinesweaperV2.java (Java; hier nach TypeScript übertragen).
 *            Berichtigt gegenüber dem Original: Spaltengrenze gegen die Spaltenzahl statt gegen die Zeilenzahl;
 *            eine schon aufgedeckte Mine zählt als "schon aufgedeckt".
 * Braucht:   nichts. Geprüft mit node v22.
 * Starten:   node rasterspiel-aufdecken-im-radius.ts          (Prüfungen an einem festen Feld)
 *            node rasterspiel-aufdecken-im-radius.ts play     (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions, "play" mit eingespielten Eingaben) und tsc --noEmit --strict
 */

import assert from 'node:assert/strict';
import { createInterface } from 'node:readline/promises';

// Feldzustände mit Namen statt nackter Zahlen. Ein Objekt mit `as const` statt `enum`: läuft auch dort,
// wo TypeScript nur Typen entfernt (`node datei.ts`), und der Typ unten ist trotzdem genau 0 | 1 | … | 5.
const Cell = { Mine: 0, SafeSmall: 1, SafeMedium: 2, SafeLarge: 3, Revealed: 4, RevealedMine: 5 } as const;
type Cell = (typeof Cell)[keyof typeof Cell];

type Outcome = 'continue' | 'already-revealed' | 'exploded' | 'won';
type Position = { row: number; col: number };

// Radius je Code als Tabelle. Was nicht drinsteht (Mine, Aufgedecktes), hat keinen Radius.
const RADIUS: Partial<Record<Cell, number>> = { [Cell.SafeSmall]: 0, [Cell.SafeMedium]: 1, [Cell.SafeLarge]: 2 };

class Minefield {
  readonly rows: number;
  readonly cols: number;
  hiddenMines = 0;      // Minen, die noch nicht sichtbar sind
  safeTotal = 0;        // sichere Felder insgesamt
  revealed = 0;         // davon aufgedeckt
  private cells: Cell[][];

  constructor(cells: Cell[][]) {
    this.cells = cells;
    this.rows = cells.length;
    this.cols = cells[0].length;
    for (const cell of cells.flat()) { if (cell === Cell.Mine) this.hiddenMines++; else this.safeTotal++; }
  }

  // Festes Feld aus Ziffern '0'..'3' je Zelle (0 = Mine), für Tests.
  static parse(...lines: string[]) { return new Minefield(lines.map(line => [...line].map(ch => Number(ch) as Cell))); }

  static random(rows: number, cols: number) {
    // Array.from mit Funktion: jede Zeile ein eigenes Array. `new Array(rows).fill([])` teilte EIN Array für alle Zeilen.
    return new Minefield(Array.from({ length: rows }, () => Array.from({ length: cols }, () => Math.floor(Math.random() * 4) as Cell)));
  }

  // "B7" -> Zeile 1, Spalte 7. null bei falscher Form oder außerhalb des Feldes.
  // Die Grenzen aus der Feldgröße prüfen, nicht per festem Muster /[A-J][0-9]/: sonst passt die Prüfung nicht mehr,
  // sobald das Feld eine andere Größe hat.
  parsePosition(input: string): Position | null {
    const s = input.trim().toUpperCase();
    if (s.length !== 2) return null;                  // eine Ziffer: reicht für bis zu 10 Spalten
    const row = s.charCodeAt(0) - 'A'.charCodeAt(0), col = s.charCodeAt(1) - '0'.charCodeAt(0);
    return row >= 0 && row < this.rows && col >= 0 && col < this.cols ? { row, col } : null;
  }

  pick({ row, col }: Position): Outcome {
    const cell = this.cells[row][col];
    if (cell === Cell.Mine) return 'exploded';
    const radius = RADIUS[cell];
    if (radius === undefined) return 'already-revealed';

    // Umkreis: jede Schleife prüft ihre EIGENE Grenze (Zeilen gegen rows, Spalten gegen cols).
    // In JavaScript ist der Fehler leise: cells[-1] ist undefined und cells[-1][0] wirft erst dann einen TypeError.
    for (let r = row - radius; r <= row + radius; r++) {
      if (r < 0 || r >= this.rows) continue;
      for (let c = col - radius; c <= col + radius; c++) {
        if (c < 0 || c >= this.cols) continue;
        const here = this.cells[r][c];
        if (here === Cell.Mine) { this.cells[r][c] = Cell.RevealedMine; this.hiddenMines--; }
        else if (here in RADIUS) { this.cells[r][c] = Cell.Revealed; this.revealed++; }
        // schon aufgedeckt: nicht doppelt zählen
      }
    }
    return this.revealed === this.safeTotal || this.hiddenMines === 0 ? 'won' : 'continue';
  }

  render(): string {
    const header = '  ' + Array.from({ length: this.cols }, (_, c) => ` ${c} `).join('');
    const lines = this.cells.map((row, r) => String.fromCharCode(65 + r) + ' ' +
      row.map(cell => (cell === Cell.Revealed ? '[ ]' : cell === Cell.RevealedMine ? '[*]' : '[?]')).join(''));
    return [header, ...lines].join('\n');
  }
}

// ---------------------------------------------------------------- Spiel im Terminal
async function play() {
  const field = Minefield.random(10, 10);
  const tried = new Set<string>();                    // Set statt Liste: has() ohne Durchsuchen
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    // for await über die Zeilen: endet von selbst, wenn die Eingabe zu ist (Strg+D), und verliert keine Zeile,
    // wenn mehrere auf einmal ankommen (rl.question in einer Schleife tut das bei umgeleiteter Eingabe).
    console.log(field.render() + '\nFeld (z. B. B7)?');
    for await (const line of rl) {
      const input = line.trim().toUpperCase();
      const position = field.parsePosition(input);
      if (!position || tried.has(input)) { console.log('Ungültig oder schon versucht.'); continue; }
      tried.add(input);
      const outcome = field.pick(position);
      if (outcome === 'exploded') { console.log('Mine. Verloren.'); return; }
      if (outcome === 'won') { console.log(field.render() + '\nGewonnen!'); return; }
      console.log(outcome === 'already-revealed' ? 'Schon aufgedeckt.' : `${field.revealed}/${field.safeTotal} aufgedeckt, noch ${field.hiddenMines} Minen verborgen.`);
      console.log(field.render() + '\nFeld (z. B. B7)?');
    }
  } finally {
    rl.close();                                       // sonst hält readline den Prozess offen
  }
}

// ---------------------------------------------------------------- Demo
function demo() {
  // 4 Zeilen × 6 Spalten, absichtlich nicht quadratisch. Minen (0) auf B1 und D0.
  const f = Minefield.parse('113111', '101111', '111112', '011111');
  const at = (text: string) => { const p = f.parsePosition(text); assert.ok(p, text); return p; };
  assert.deepEqual([f.safeTotal, f.hiddenMines], [22, 2]);

  assert.deepEqual(f.parsePosition(' b3 '), { row: 1, col: 3 });
  for (const bad of ['E0', 'A6', 'A', 'A10', '7B', '']) assert.equal(f.parsePosition(bad), null, bad);

  assert.equal(f.pick(at('A0')), 'continue');
  assert.equal(f.revealed, 1);
  assert.equal(f.pick(at('A0')), 'already-revealed');

  // C5 hat Radius 1 und liegt am rechten Rand: Zeilen B-D, Spalten 4-5 = 6 Felder.
  // Mit der Spaltengrenze gegen die Zeilenzahl (4) wären die Spalten 4 und 5 nie aufgedeckt worden.
  assert.equal(f.pick(at('C5')), 'continue');
  assert.equal(f.revealed, 7);

  // A2 hat Radius 2 am oberen Rand: Zeilen A-C, Spalten 0-4 = 15 Felder, davon 1 Mine und 3 schon aufgedeckt.
  assert.equal(f.pick(at('A2')), 'continue');
  assert.deepEqual([f.revealed, f.hiddenMines], [18, 1]);
  assert.equal(f.pick(at('B1')), 'already-revealed');   // sichtbare Mine ist kein neuer Zug
  assert.equal(f.pick(at('D0')), 'exploded');

  assert.equal(Minefield.parse('31', '11').pick({ row: 0, col: 0 }), 'won');       // alle sicheren Felder aufgedeckt
  assert.equal(Minefield.parse('2011', '1111').pick({ row: 0, col: 0 }), 'won');   // alle Minen sichtbar

  console.log(f.render());
  console.log('demo ok: Eingabeprüfung, Umkreis an den Rändern, Zähler und Spielende geprüft');
}

if (process.argv[2] === 'play') play(); else demo();

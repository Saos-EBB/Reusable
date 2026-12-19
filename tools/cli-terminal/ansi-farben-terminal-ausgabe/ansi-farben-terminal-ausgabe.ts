/*
Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen

Wozu:      Konsolenprogramme (Spielbrett, Statuskasten, Fehlermeldung) lesbarer machen, ohne Bibliothek
           wie chalk: Farben sind nur besondere Zeichenfolgen im Text, Rahmen sind Unicode-Linienzeichen.
Ablauf:    1. Farbcodes als Konstanten; `paint(text, farbe)` hängt IMMER ein RESET an.
           2. Zuordnung Zahl -> Farbe als Record (z. B. Spielsteine 1-6).
           3. Sichtbare Länge = Text ohne ANSI-Codes. Damit auffüllen (`padRight`), nicht mit padEnd.
           4. Rahmen: Breite aus der längsten sichtbaren Zeile berechnen.
           5. Tabelle/Spielbrett: jede Zelle einfärben und auf feste sichtbare Breite bringen.
           6. Farben abschalten, wenn die Ausgabe kein Terminal ist oder NO_COLOR gesetzt ist.
Herkunft:  eigenes Projekt (privat): src/UI/Art.java; eigenes Projekt (privat): MasterMind/MasterMind.java (print, color);
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (printResult) – aus Java übertragen
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node ansi-farben-terminal-ausgabe.ts
Geprüft:   ja, am 2026-11-16 mit `node ansi-farben-terminal-ausgabe.ts` (in einer Pipe und mit FORCE_COLOR=1)
           und `tsc --noEmit --strict`

Fallstricke:
- Nach jeder Farbe RESET, sonst bleibt alles Folgende gefärbt, auch der Shell-Prompt danach.
- `padEnd(6)` zählt die Farbcodes mit: ein gefärbtes "ab" hat length 11 und wird nicht aufgefüllt.
- Node kennt für einfache Fälle `util.styleText('red', 'text')`; die Breitenfrage bleibt dieselbe.
  `util.stripVTControlCharacters()` entfernt die Codes, falls man die Regex nicht selbst schreiben will.
- Bildschirm löschen: ESC[2J + ESC[H (oder console.clear()), nicht viele Leerzeilen.
*/
import assert from 'node:assert/strict';

const ESC = '\x1b';
export const RESET = `${ESC}[0m`;
export const BOLD = `${ESC}[1m`;
export const RED = `${ESC}[31m`, GREEN = `${ESC}[32m`, YELLOW = `${ESC}[33m`;
export const BLUE = `${ESC}[34m`, PURPLE = `${ESC}[35m`, CYAN = `${ESC}[36m`;
export const CLEAR_SCREEN = `${ESC}[2J${ESC}[H`;

// Zahl -> Farbe. Record statt switch: die Tabelle ist Daten, kein Ablauf.
const STONE_COLORS: Record<number, string> = { 1: RED, 2: YELLOW, 3: GREEN, 4: BLUE, 5: PURPLE, 6: CYAN };

const BANNER = `╔═╗╔═╗╔╦╗╔═╗
║ ╦╠═╣║║║║╣
╚═╝╩ ╩╩ ╩╚═╝
`;

const ANSI = /\x1b\[[0-9;]*m/g;

// Farben nur, wenn ein Mensch am Terminal sitzt. isTTY ist in einer Pipe undefined (nicht false!).
let colorEnabled = 'FORCE_COLOR' in process.env || (process.stdout.isTTY === true && !('NO_COLOR' in process.env));

/** 24-Bit-Schriftfarbe: ESC[38;2;R;G;Bm (48 statt 38 = Hintergrund). */
export const rgb = (r: number, g: number, b: number) => `${ESC}[38;2;${r};${g};${b}m`;

/** Einzige Stelle, die Farbe anhängt, und damit die einzige, die RESET vergessen könnte. */
export const paint = (text: string, color: string) => (colorEnabled ? `${color}${text}${RESET}` : text);

// [...text] zählt Codepoints; .length zählt UTF-16-Einheiten (Emoji = 2).
export const visibleLength = (text: string) => [...text.replace(ANSI, '')].length;

export const padRight = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - visibleLength(text)));

/** Rahmen um beliebig viele (auch gefärbte) Zeilen. Liefert Zeilen statt zu drucken: testbar. */
export function box(lines: string[]): string[] {
    const inner = Math.max(0, ...lines.map(visibleLength)) + 2;
    return [
        `┌${'─'.repeat(inner)}┐`,
        ...lines.map((line) => `│ ${padRight(line, inner - 2)} │`),
        `└${'─'.repeat(inner)}┘`,
    ];
}

/** Eine Brettzeile: jede Zelle 3 breit, Stein in seiner Farbe, 0 = leer. */
export function boardRow(cells: number[], note: string): string {
    const stones = cells.map((c) => (c === 0 ? ' ' : paint(String(c), STONE_COLORS[c] ?? RESET)));
    return `|${stones.map((s) => ` ${s} |`).join('')} ${padRight(note, 6)}|`;
}

// ---------- Demo ----------
process.stdout.write(paint(BANNER, rgb(205, 87, 255)));

const separator = '+---+---+---+---+-------+';
const board: [number[], string][] = [[[1, 2, 3, 4], paint('WON!', GREEN)], [[6, 5, 0, 0], '##+']];
for (const [cells, note] of board) {
    console.log(separator);
    console.log(boardRow(cells, note));
}
console.log(separator);
console.log(box([`Ergebnis: ${paint('42.00', BOLD + GREEN)}`, paint('Fehler: keine', RED)]).join('\n'));

// ---- Prüfungen ----
const saved = colorEnabled;
colorEnabled = true;
const red = paint('ab', RED);
assert.equal(red, '\x1b[31mab\x1b[0m');
assert.equal(red.length, 11);
assert.equal(visibleLength(red), 2);
assert.equal(red.padEnd(6).length, 11, 'padEnd füllt gefärbten Text nicht auf');
assert.equal(visibleLength(padRight(red, 6)), 6);
assert.equal(visibleLength(boardRow([1, 2, 3, 4], paint('WON!', GREEN))), separator.length);
assert.equal(new Set(box([paint('kurz', RED), 'eine längere Zeile']).map(visibleLength)).size, 1);
assert.equal(rgb(1, 2, 3), '\x1b[38;2;1;2;3m');
colorEnabled = false;
assert.equal(paint('ab', RED), 'ab');
colorEnabled = saved;
console.log('Demo ok');

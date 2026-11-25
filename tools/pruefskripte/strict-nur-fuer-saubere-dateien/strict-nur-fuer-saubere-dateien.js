/*
 * `noImplicitAny` schrittweise einführen: nur Fehler in einer Datei-Liste zählen
 *
 * Wozu:      Ein gewachsenes Projekt läuft ohne `strict`. Schaltet man eine strenge Option global
 *            ein, kommen Hunderte Fehler auf einmal, und niemand räumt sie auf. Stattdessen gibt es
 *            eine Liste "schon sauberer" Dateien: Nur dort zählen Fehler, und nur dort bricht der
 *            Check ab. Jede aufgeräumte Datei kommt dazu; die Liste wächst, bis sie alles umfasst.
 * Ablauf:    1. `tsconfig.strict.json` erbt die normale Konfig, schaltet die strenge Option ein und
 *               nennt unter "files" die sauberen Dateien.
 *            2. Das Skript startet `tsc --noEmit --pretty false -p tsconfig.strict.json`.
 *            3. Aus der Ausgabe nur die Fehlerzeilen behalten, deren Datei in der Liste steht.
 *            4. Exit 1, wenn davon welche übrig sind.
 * Herkunft:  AoeGrinder: scripts/strict.mjs, tsconfig.strict.json
 * Braucht:   Node >= 18, typescript im Projekt (oder global). Geprüft mit tsc 6.0.
 *            `--demo` braucht typescript GLOBAL (`npm i -g typescript`): das Beispielprojekt liegt im Temp-Ordner,
 *            dort findet `npx --no-install tsc` kein projektlokales typescript.
 * Starten:   node strict-nur-fuer-saubere-dateien.js --demo           (Beispielprojekt im Temp-Ordner)
 *            node strict-nur-fuer-saubere-dateien.js <projektordner> [--all]
 * Geprüft:   ja, am 2026-11-16 mit `node strict-nur-fuer-saubere-dateien.js --demo` (Node 22, tsc 6.0.2).
 *            Am 2026-11-25 ohne globales tsc: Demo bricht mit "tsc lief nicht" ab (erwartet); mit `npm i -g typescript`: Demo ok.
 *
 * tsconfig.strict.json:
 *     {
 *       "extends": "./tsconfig.json",
 *       "compilerOptions": { "noImplicitAny": true },
 *       "include": [],
 *       "files": ["src/state.ts", "src/storage.ts"]
 *     }
 * - "include": [] überschreibt das geerbte include; sonst wären doch wieder alle Dateien Einstieg.
 * - Warum das allein nicht reicht: tsc prüft immer das ganze PROGRAMM, also auch alles, was die
 *   gelisteten Dateien importieren (und deren Importe ...). Fehler in diesen noch unsauberen
 *   Dateien tauchen in der Ausgabe auf. Deshalb das Filtern in Schritt 3.
 */
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function runStrictCheck(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.strict.json'), 'utf8'));
  // normalize: "./src/a.ts" und "src\\a.ts" (Windows) sollen zum Pfad in der tsc-Ausgabe passen.
  const files = config.files.map((f) => path.normalize(f));

  // --pretty false: eine Zeile pro Fehler im Format  pfad(zeile,spalte): error TSxxxx: text
  //   Ohne das färbt tsc im Terminal ein und bricht über mehrere Zeilen um; nicht parsbar.
  // --no-install: Fehlt typescript, soll npx abbrechen. Ohne das Flag lädt npx ein Paket namens
  //   "tsc" aus der Registry, das NICHT der TypeScript-Compiler ist.
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['--no-install', 'tsc', '--noEmit', '--pretty', 'false', '-p', 'tsconfig.strict.json'],
    { cwd: root, encoding: 'utf8' }, // cwd = Projektordner: tsc gibt Pfade relativ dazu aus
  );
  if (result.error) throw result.error; // npx selbst nicht gefunden
  const output = result.stdout + result.stderr;
  const all = output.split('\n').filter((line) => /error TS\d+/.test(line));
  // Null Fehlerzeilen bei Exit-Code != 0 heißt: tsc ist gar nicht gelaufen (nicht installiert,
  // Konfig kaputt). Das darf nicht als "sauber" durchgehen.
  if (result.status !== 0 && all.length === 0) throw new Error(`tsc lief nicht:\n${output}`);
  // Fehler ohne Dateibezug (kaputte Konfig, z. B. "error TS5083") gelten für alle.
  const mine = all.filter((line) => !line.includes('(') || files.includes(path.normalize(line.split('(')[0])));
  return { files, mine, all };
}

function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'strict-demo-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  try {
    // Die normale Konfig: nicht streng.
    write('tsconfig.json', JSON.stringify({
      compilerOptions: { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', strict: false, noImplicitAny: false, noEmit: true },
      include: ['src'],
    }));
    write('tsconfig.strict.json', JSON.stringify({
      extends: './tsconfig.json', compilerOptions: { noImplicitAny: true }, include: [], files: ['src/clean.ts'],
    }));
    // legacy.ts ist unsauber (Parameter ohne Typ), wird aber von der sauberen Datei importiert.
    write('src/legacy.ts', 'export function double(x) { return x * 2; }\n');
    write('src/clean.ts', "import { double } from './legacy';\nexport const four: number = double(2);\n");

    let result = runStrictCheck(root);
    assert.equal(result.all.length, 1, 'tsc meldet den Fehler in der importierten Datei');
    assert.match(result.all[0], /^src\/legacy\.ts\(1,24\): error TS7006/);
    assert.equal(result.mine.length, 0, 'er zählt nicht, weil legacy.ts nicht in der Liste steht');

    // Jetzt verschlechtert jemand eine Datei aus der Liste: Das muss auffallen.
    write('src/clean.ts', "import { double } from './legacy';\nexport const add = (a, b: number) => double(a) + b;\n");
    result = runStrictCheck(root);
    assert.equal(result.mine.length, 1);
    assert.match(result.mine[0], /^src\/clean\.ts\(2,21\): error TS7006/);

    // legacy.ts aufgeräumt und in die Liste aufgenommen: beide sauber.
    write('src/legacy.ts', 'export function double(x: number) { return x * 2; }\n');
    write('src/clean.ts', "import { double } from './legacy';\nexport const four: number = double(2);\n");
    write('tsconfig.strict.json', JSON.stringify({
      extends: './tsconfig.json', compilerOptions: { noImplicitAny: true }, include: [], files: ['src/clean.ts', './src/legacy.ts'],
    }));
    result = runStrictCheck(root);
    assert.deepEqual([result.files.length, result.mine.length, result.all.length], [2, 0, 0]);
    console.log('Demo ok');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const arg = process.argv[2];
if (!arg) {
  console.error('Aufruf: node strict-nur-fuer-saubere-dateien.js --demo | <projektordner> [--all]');
  process.exit(2);
} else if (arg === '--demo') {
  demo();
} else {
  const { files, mine, all } = runStrictCheck(path.resolve(arg));
  for (const line of mine) console.log(line);
  // --all zeigt, wie weit der Weg noch ist: Fehler im ganzen Programm.
  const rest = process.argv.includes('--all') ? ` (im ganzen Programm ${all.length})` : '';
  console.log(`noImplicitAny: ${files.length} Dateien, ${mine.length} Fehler darin${rest}`);
  process.exit(mine.length ? 1 : 0);
}

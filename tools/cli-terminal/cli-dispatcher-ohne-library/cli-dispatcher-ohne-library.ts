/*
CLI ohne Framework: switch über argv, Hilfe-Text, Setup-Kommando mit Checkliste

Wozu:      Ein kleines Werkzeug mit einer Handvoll Unterkommandos braucht kein commander/yargs. Ein switch
           über das erste Argument reicht, und ein `setup`-Kommando sagt einem neuen Rechner (oder einem
           selbst nach einem Jahr) Schritt für Schritt, was noch fehlt.
Ablauf:    1. `process.argv.slice(2)` in Kommando und Rest zerlegen.
           2. `switch (command)`: je Kommando eine Funktion, die ihre eigenen Argumente prüft und einen
              Exit-Code zurückgibt. Kein Kommando / --help -> Hilfe (Code 0). Unbekannt -> Hilfe auf
              stderr und Code 2.
           3. `setup`: Prüfschritte der Reihe nach, jeder druckt ✓ oder ✗ mit Hinweis, was zu tun ist.
              Was sich gefahrlos selbst erledigen lässt (.env aus .env.example kopieren), wird erledigt.
           4. Ganz unten: `process.exitCode = await run(...)`, Fehler landen als eine Zeile auf stderr.
Herkunft:  ReleaseWatcher: src/cli/index.ts, src/cli/commands/setup.ts (dort mit Bun; hier auf Node
           übertragen, damit es ohne Bun läuft)
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node cli-dispatcher-ohne-library.ts --help
           node cli-dispatcher-ohne-library.ts demo       (Selbsttest in einem Temp-Ordner)
Geprüft:   ja, am 2026-11-16 mit `node cli-dispatcher-ohne-library.ts demo` und
           `tsc --noEmit --strict --target es2022 --module nodenext --types node`

Fallstricke:
- Im Original endet ein unbekanntes Kommando mit Exit-Code 0. Skripte und CI merken den Tippfehler dann
  nicht. Hier: Code 2 (üblich für "falsch aufgerufen"), 1 für "Kommando lief, aber fehlgeschlagen".
- `main()` ohne catch: eine abgelehnte Promise gibt einen Stacktrace statt einer lesbaren Meldung.
- Kommando-Funktionen bekommen Ausgabe und Arbeitsordner hereingereicht statt console/process.cwd()
  direkt zu benutzen. Nur deshalb lässt sich der Verteiler unten ohne Subprozess prüfen.
- .env NUR kopieren, wenn sie fehlt. Sonst überschreibt ein zweites `setup` eingetragene Schlüssel.
- Schlüssel nie ausgeben, nur "gesetzt / fehlt".
- Mit Bun geht der Versions-Check kürzer: `(await $`tool --version`.cwd(root).quiet().text()).trim()`.
  `.quiet()` unterdrückt die Ausgabe des Befehls, `.cwd()` setzt den Ordner. In Node: execFileSync.
- Ab etwa zehn Kommandos oder verschachtelten Optionen lohnt `util.parseArgs` (eingebaut) oder eine Library.
*/
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Der Hilfetext ist ein einziger String direkt neben dem switch: so bleiben beide beim Ändern im Blick.
const HELP = `notes-tool

Aufruf:
  setup               Prüft, ob alles eingerichtet ist, und legt .env an
  add <text>          Notiz hinzufügen
  list                Notizen anzeigen
  rm <nr>             Notiz entfernen
  --help              Diese Hilfe anzeigen
`;

/** Alles, was ein Kommando von außen braucht. Im Test durch einen Sammler ersetzt. */
interface Io {
  root: string;
  out: (line: string) => void;
  err: (line: string) => void;
}

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

export async function run(argv: string[], io: Io): Promise<number> {
  const [command, ...args] = argv;

  switch (command) {
    case 'setup':
      return setupCommand(io);
    case 'add':
      return addCommand(args, io);
    case 'list':
      return listCommand(io);
    case 'rm':
      return rmCommand(args, io);
    case '--help':
    case '-h':
    case undefined: // ohne Argument: Hilfe ist freundlicher als eine Fehlermeldung
      io.out(HELP);
      return EXIT_OK;
    default:
      io.err(`Unbekanntes Kommando: ${command}`);
      io.err(HELP);
      return EXIT_USAGE;
  }
}

// ── Kommandos: jedes prüft seine Argumente selbst ────────────────────────────────────────────────────
function notesFile(io: Io): string {
  return path.join(io.root, 'notes.json');
}

function readNotes(io: Io): string[] {
  if (!existsSync(notesFile(io))) return [];
  return JSON.parse(readFileSync(notesFile(io), 'utf8')) as string[];
}

function addCommand(args: string[], io: Io): number {
  const text = args.join(' ').trim(); // `add zwei worte` ohne Anführungszeichen soll auch gehen
  if (!text) {
    io.err('Aufruf: add <text>');
    return EXIT_USAGE;
  }
  writeFileSync(notesFile(io), JSON.stringify([...readNotes(io), text]));
  io.out(`hinzugefügt: ${text}`);
  return EXIT_OK;
}

function listCommand(io: Io): number {
  const notes = readNotes(io);
  if (notes.length === 0) io.out('(keine Notizen)');
  notes.forEach((note, i) => io.out(`${i + 1}  ${note}`));
  return EXIT_OK;
}

function rmCommand(args: string[], io: Io): number {
  const index = Number(args[0]);
  if (!Number.isInteger(index) || index < 1) {
    io.err('Aufruf: rm <nr>');
    return EXIT_USAGE;
  }
  const notes = readNotes(io);
  if (index > notes.length) {
    io.err(`Notiz ${index} gibt es nicht`);
    return EXIT_FAILED;
  }
  notes.splice(index - 1, 1);
  writeFileSync(notesFile(io), JSON.stringify(notes));
  return EXIT_OK;
}

// ── setup: Checkliste ────────────────────────────────────────────────────────────────────────────────
/** Version eines Programms oder '' wenn es fehlt. execFile statt exec: keine Shell, kein Quoting-Problem. */
function toolVersion(tool: string): string {
  try {
    return execFileSync(tool, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function setupCommand(io: Io): number {
  let allOk = true;
  // Eine Zeile pro Schritt, der Hinweis nur im Fehlerfall: die Ausgabe bleibt eine überfliegbare Liste.
  const check = (label: string, ok: boolean, hint?: string): boolean => {
    io.out(`  ${ok ? '✓' : '✗'} ${label}`);
    if (!ok && hint) io.out(`    → ${hint}`);
    if (!ok) allOk = false;
    return ok;
  };

  io.out('Setup\n');

  // 1. Laufzeit. Fehlt sie, haben die weiteren Schritte keinen Sinn -> früh raus.
  const nodeVersion = toolVersion('node');
  if (!check(`Node installiert (${nodeVersion || 'FEHLT'})`, nodeVersion !== '', 'Node >= 22 installieren')) {
    return EXIT_FAILED;
  }

  // 2. Abhängigkeiten. Das Original installiert hier selbst; ein Hinweis ist die vorsichtigere Wahl,
  //    wenn das Kommando auch in fremden Ordnern laufen kann.
  if (existsSync(path.join(io.root, 'package.json'))) {
    check('Abhängigkeiten installiert', existsSync(path.join(io.root, 'node_modules')), 'npm install ausführen');
  }

  // 3. .env: nur anlegen, wenn sie fehlt (siehe Fallstricke).
  const envPath = path.join(io.root, '.env');
  const examplePath = path.join(io.root, '.env.example');
  if (!existsSync(envPath) && existsSync(examplePath)) {
    copyFileSync(examplePath, envPath);
    io.out('  … .env aus .env.example erstellt');
  }
  const hasEnv = check('.env vorhanden', existsSync(envPath), '.env.example fehlt, .env von Hand anlegen');

  // 4. Pflichtwerte: nur prüfen, OB sie gesetzt sind. `^…$` mit m-Flag, damit auskommentierte Zeilen
  //    und Namen, die nur so enden (MY_API_KEY), nicht zählen.
  if (hasEnv) {
    const envText = readFileSync(envPath, 'utf8');
    const value = envText.match(/^API_KEY=(.*)$/m)?.[1]?.trim();
    check('API_KEY gesetzt', Boolean(value), 'API_KEY in .env eintragen');
  }

  io.out(allOk ? '\nAlles bereit. Weiter mit: list' : '\nNoch nicht fertig, siehe ✗ oben.');
  return allOk ? EXIT_OK : EXIT_FAILED;
}

// ── Demo / Selbsttest ────────────────────────────────────────────────────────────────────────────────
async function demo(): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'cli-demo-'));
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { root, out: (l) => out.push(l), err: (l) => err.push(l) };
  try {
    assert.equal(await run([], io), EXIT_OK);
    assert.ok(out.join('\n').includes('Aufruf:'), 'ohne Argument kommt die Hilfe');

    assert.equal(await run(['frobnicate'], io), EXIT_USAGE);
    assert.ok(err[0]?.includes('Unbekanntes Kommando: frobnicate'));

    assert.equal(await run(['add'], io), EXIT_USAGE);
    assert.equal(await run(['add', 'Milch', 'kaufen'], io), EXIT_OK);
    assert.equal(await run(['add', 'Brot'], io), EXIT_OK);
    assert.equal(await run(['rm', '9'], io), EXIT_FAILED);
    assert.equal(await run(['rm', '1'], io), EXIT_OK);
    out.length = 0;
    assert.equal(await run(['list'], io), EXIT_OK);
    assert.deepEqual(out, ['1  Brot']);

    // setup, erster Lauf: .env wird aus der Vorlage erzeugt, der Schlüssel fehlt noch -> Code 1.
    writeFileSync(path.join(root, '.env.example'), '# API_KEY=auskommentiert\nAPI_KEY=\n');
    out.length = 0;
    assert.equal(await run(['setup'], io), EXIT_FAILED);
    assert.ok(out.some((l) => l.includes('✓ .env vorhanden')));
    assert.ok(out.some((l) => l.includes('✗ API_KEY gesetzt')));

    // Schlüssel eintragen; zweiter Lauf darf die .env NICHT wieder mit der Vorlage überschreiben.
    writeFileSync(path.join(root, '.env'), 'API_KEY=platzhalter\n');
    out.length = 0;
    assert.equal(await run(['setup'], io), EXIT_OK);
    assert.equal(readFileSync(path.join(root, '.env'), 'utf8'), 'API_KEY=platzhalter\n');
    assert.ok(!out.join('\n').includes('platzhalter'), 'Schlüssel wird nie ausgegeben');
    console.log(out.join('\n'));
    console.log('\nDemo ok');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ── Einstieg ─────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2); // [0] ist node, [1] die Skriptdatei
const entry = argv[0] === 'demo'
  ? demo().then(() => EXIT_OK)
  : run(argv, { root: process.cwd(), out: (l) => console.log(l), err: (l) => console.error(l) });

entry.then(
  // exitCode setzen statt process.exit(): so wird gepufferte Ausgabe noch fertig geschrieben.
  (code) => { process.exitCode = code; },
  (error: unknown) => {
    console.error(`Fehler: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = EXIT_FAILED;
  },
);

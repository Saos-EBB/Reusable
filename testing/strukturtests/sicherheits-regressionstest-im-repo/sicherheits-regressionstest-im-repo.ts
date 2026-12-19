/*
 * Test-Suite, die das Repo selbst prüft (gitignore, verfolgte Dateien, Historie)
 *
 * Wozu:      Ein Schlüssel oder private Daten in einem öffentlichen Repo lassen sich nicht zurückholen.
 *            Diese Tests laufen bei jedem Commit mit und fragen git direkt: Sind die heiklen Pfade
 *            ignoriert? Liegt trotzdem etwas davon im Index? Stehen echte Mailadressen in verfolgten
 *            Dateien? Tragen Commits unerwünschte Abbinder oder private Autor-Adressen?
 * Ablauf:    1. `git check-ignore -q --no-index -- <pfad>`: Exit 0 = ignoriert (funktioniert auch für Pfade, die es nicht gibt).
 *            2. `git ls-files`: alles, was verfolgt ist. Allgemeine Regel: keine verfolgte Datei darf ignoriert sein.
 *            3. `git show :<pfad>`: Inhalt aus dem INDEX lesen, also genau das, was committet wird.
 *            4. `git log --format=...`: Nachrichten und Autor-Adressen der Historie prüfen.
 *            5. In der CI als Teil eines `verify`-Skripts laufen lassen (siehe die .yml-Datei daneben).
 * Herkunft:  eigenes Projekt (privat): test/gitignore.test.ts, test/config-vorlagen.test.ts, .github/workflows/verify.yml
 * Braucht:   git, Node (geprüft mit Node 22, git 2.x). Keine Pakete.
 * Starten:   node --test sicherheits-regressionstest-im-repo.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test sicherheits-regressionstest-im-repo.ts` (Demo legt ein
 *            Wegwerf-Repo im Temp-Ordner an) und tsc --noEmit --strict; Umlaut-Dateinamen, Dateien über
 *            1 MB und laute Fehler am 2026-11-25 mit Node 22, git 2.x
 *
 * Fallstricke:
 * - `execFileSync('git', [args])` mit Argument-Array, nie einen zusammengebauten Shell-String: Dateinamen
 *   mit Leerzeichen oder Sonderzeichen würden sonst als Befehl gelesen. `--` trennt Optionen von Pfaden.
 * - `git check-ignore` ohne `--no-index` schaut in den Index und sagt für verfolgte Dateien immer
 *   "nicht ignoriert". Im Original fehlt die Option, der Test "keine ignorierte Datei ist verfolgt"
 *   konnte dort also nie rot werden. Mit `--no-index` zählen nur die Ignore-Regeln.
 * - `git ls-files` quotet Namen mit Umlauten ("gr\303\266\303\237e.md"); `git show :"…"` scheitert dann, und ein
 *   `catch { continue }` ließ die Datei still ungeprüft. Darum `-c core.quotePath=false` und `ls-files -z`
 *   (an NUL trennen), `maxBuffer` hoch (sonst ENOBUFS bei Dateien über 1 MB) und Fehler nie verschlucken.
 * - Aus dem Index lesen, nicht aus dem Arbeitsverzeichnis: dort können bereinigte, aber noch nicht
 *   gestagte Änderungen liegen, und der Test wäre grün, obwohl der alte Stand committet würde.
 * - Die Historie-Tests sehen nur, was ausgecheckt wurde. `actions/checkout` holt standardmäßig nur
 *   den letzten Commit; für die ganze Historie `fetch-depth: 0` setzen.
 * - Im echten Projekt entfällt der Parameter `cwd` nicht, aber er hat den Default `process.cwd()`:
 *   die Tests prüfen dann das Repo, in dem sie liegen. Der Parameter ist die Naht für die Demo unten.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// ── Prüf-Funktionen (liefern Fundlisten; leer = in Ordnung) ─────────────────

// maxBuffer: der Standard von 1 MB lässt execFileSync bei größeren Dateien mit ENOBUFS scheitern.
// Fehler werden NICHT verschluckt: git-Fehler laufen mit stderr als Ausnahme nach oben, damit ein
// grüner Test auch wirklich geprüft hat. (-c core.quotePath=false: Umlaute nicht als "\303\266" ausgeben.)
function git(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 * 1024,
    });
  } catch (err) {
    const e = err as Error & { stderr?: string; status?: number | null };
    throw Object.assign(new Error(`git ${args.join(' ')} fehlgeschlagen (${e.status ?? e.code ?? '?'}): ${e.stderr ?? e.message}`), { status: e.status });
  }
}

function isIgnored(path: string, cwd = process.cwd()): boolean {
  try {
    // Exit 1 = nicht ignoriert → execFileSync wirft.
    // --no-index ist entscheidend: ohne die Option meldet git eine bereits VERFOLGTE Datei nie als
    // ignoriert, und die Regel "keine verfolgte Datei ist ignoriert" wäre immer grün (prüft nichts).
    git(cwd, ['check-ignore', '-q', '--no-index', '--', path]);
    return true;
  } catch (err) {
    if ((err as { status?: number }).status === 1) return false; // nur Exit 1 heißt "nicht ignoriert"
    throw err; // Exit 128 u. Ä.: kein Repo, ungültiger Pfad … nicht als "nicht ignoriert" werten
  }
}

function trackedFiles(cwd = process.cwd(), pattern?: string): string[] {
  // -z: Namen durch NUL getrennt und nie gequotet (Umlaute, Leerzeichen, Zeilenumbrüche im Namen).
  const args = pattern === undefined ? ['ls-files', '-z'] : ['ls-files', '-z', '--', pattern];
  return git(cwd, args).split('\0').filter((name) => name.length > 0);
}

/** Der allgemeine Fall: was ignoriert ist, darf nicht im Index liegen. Fängt auch spätere Ignore-Einträge. */
function trackedButIgnored(cwd = process.cwd()): string[] {
  return trackedFiles(cwd).filter((file) => isIgnored(file, cwd));
}

// Längen begrenzt: ohne Grenze braucht die Suche in einer langen Zeile ohne "@" (minifiziertes JS, base64)
// quadratische Zeit und der Test hängt scheinbar.
const ADDRESS = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,}/g;
const ALLOWED_ADDRESS = /@example\.(com|org)$/;
// Auch .html/.csv: mitgeschnittene Test-Fixtures bringen gern echte Kontaktadressen und Tokens mit.
const TEXT_FILE = /\.(ts|tsx|js|json|md|yml|yaml|html|htm|txt|csv)$/;

function foreignAddresses(cwd = process.cwd()): string[] {
  const hits: string[] = [];
  for (const file of trackedFiles(cwd).filter((name) => TEXT_FILE.test(name))) {
    let content: string;
    try {
      content = git(cwd, ['show', `:${file}`]); // ":pfad" = Fassung im Index
    } catch (err) {
      // Nur dieser eine Fall ist harmlos: Datei ist mitten in einem Merge nicht auf Stufe 0.
      // Alles andere (Datei nicht lesbar, zu groß, kein Repo) lässt den Test scheitern.
      if (/not at stage 0/.test((err as Error).message)) continue;
      throw err;
    }
    for (const found of content.match(ADDRESS) ?? []) {
      if (!ALLOWED_ADDRESS.test(found)) hits.push(`${file}: ${found}`);
    }
  }
  return hits;
}

/** Zeilen, die in Commit-Nachrichten nicht vorkommen sollen (hier: automatisch angehängte Abbinder). */
const UNWANTED_TRAILERS = [/^\s*co-authored-by:/im, /^\s*generated (with|by)/im];

function unwantedTrailers(cwd = process.cwd()): string[] {
  const messages = git(cwd, ['log', '--format=%B%x00']);
  return UNWANTED_TRAILERS.filter((pattern) => pattern.test(messages)).map(String);
}

function privateAuthorAddresses(cwd = process.cwd()): string[] {
  const addresses = git(cwd, ['log', '--format=%ae%n%ce']).split('\n'); // Autor UND Committer
  return [...new Set(addresses)].filter((address) => /@(gmail|gmx|web|outlook|hotmail|yahoo)\./.test(address));
}

// ── Demo: dieselben Prüfungen gegen ein Wegwerf-Repo ────────────────────────
// Im Projekt stehen hier schlicht Tests wie
//   test('keine ignorierte datei ist verfolgt', () => assert.deepEqual(trackedButIgnored(), []));
// Die Demo baut zusätzlich den schlechten Zustand nach, damit sichtbar ist, dass die Prüfungen anschlagen.

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'repo-check-'));
  const run = (...args: string[]) =>
    git(dir, ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', ...args]);
  run('init', '-q');
  mkdirSync(join(dir, 'config'));
  writeFileSync(join(dir, '.gitignore'), '.env\n.env.*\n!.env.example\nconfig/*.json\n!config/*.example.json\ndata/\n');
  writeFileSync(join(dir, '.env.example'), 'API_KEY=\n');
  writeFileSync(join(dir, 'config/settings.example.json'), '{ "contact": "someone@example.com" }\n');
  run('add', '.');
  run('commit', '-q', '-m', 'initial');
  return dir;
}

test('sauberes Repo: alle Prüfungen bleiben leer', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));

  for (const path of ['.env', '.env.local', 'config/settings.json', 'data/jobs/any.json']) {
    assert.ok(isIgnored(path, repo), `${path} muss ignoriert sein`);
  }
  // Gegenrichtung genauso wichtig: Vorlagen müssen committet werden können.
  assert.ok(!isIgnored('.env.example', repo));
  assert.ok(!isIgnored('config/settings.example.json', repo));

  assert.ok(trackedFiles(repo).length > 0, 'ohne verfolgte Dateien testet das nichts');
  assert.deepEqual(trackedButIgnored(repo), []);
  assert.deepEqual(trackedFiles(repo, '.env*').filter((file) => file !== '.env.example'), []);
  assert.deepEqual(foreignAddresses(repo), []);
  assert.deepEqual(unwantedTrailers(repo), []);
  assert.deepEqual(privateAuthorAddresses(repo), []);
});

test('Umlaute im Dateinamen und große Dateien werden nicht übersehen', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const run = (...args: string[]) => git(repo, ['-c', 'user.name=Dev', '-c', 'commit.gpgsign=false', ...args]);

  writeFileSync(join(repo, 'größe.md'), 'Kontakt: jane.doe@company.test\n');
  writeFileSync(join(repo, 'big.txt'), `${'x'.repeat(2 * 1024 * 1024)}\nbob@company.test\n`); // über 1 MB
  mkdirSync(join(repo, 'data'));
  writeFileSync(join(repo, 'data/ü.json'), '{}\n'); // data/ ist ignoriert, wird per add -f verfolgt
  run('add', 'größe.md', 'big.txt');
  run('add', '-f', 'data/ü.json');

  assert.deepEqual(trackedFiles(repo).sort(), ['.env.example', '.gitignore', 'big.txt', 'config/settings.example.json', 'data/ü.json', 'größe.md'].sort());
  assert.deepEqual(trackedButIgnored(repo), ['data/ü.json']);
  assert.deepEqual(foreignAddresses(repo).sort(), ['big.txt: bob@company.test', 'größe.md: jane.doe@company.test']);
  // Fehler werden laut: ein Pfad, der kein Repo ist, ist kein "nicht ignoriert".
  assert.throws(() => isIgnored('x', tmpdir()), /fehlgeschlagen/);
});

test('schlechter Zustand wird gefunden', (t) => {
  const repo = makeRepo();
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const run = (...args: string[]) => git(repo, ['-c', 'user.name=Dev', '-c', 'commit.gpgsign=false', ...args]);

  // 1. Ignorierte Datei mit Gewalt in den Index gelegt (`add -f` umgeht .gitignore).
  writeFileSync(join(repo, '.env'), 'API_KEY=not-a-real-key\n');
  run('add', '-f', '.env');
  assert.deepEqual(trackedButIgnored(repo), ['.env']);

  // 2. Fremde Adresse ist gestagt; im Arbeitsverzeichnis schon wieder entfernt. Der Index zählt.
  writeFileSync(join(repo, 'notes.md'), 'Kontakt: jane.doe@company.test\n');
  run('add', 'notes.md');
  writeFileSync(join(repo, 'notes.md'), 'Kontakt: entfernt\n');
  assert.deepEqual(foreignAddresses(repo), ['notes.md: jane.doe@company.test']);

  // 3. Abbinder in der Nachricht und private Adresse als Autor.
  run('-c', 'user.email=someone@gmail.test', 'commit', '-q', '-m', 'change\n\nCo-authored-by: Tool <tool@example.com>');
  assert.equal(unwantedTrailers(repo).length, 1);
  assert.deepEqual(privateAuthorAddresses(repo), ['someone@gmail.test']);
});

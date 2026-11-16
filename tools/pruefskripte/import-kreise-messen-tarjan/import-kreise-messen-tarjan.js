/*
 * Import-Kreise im Projekt messen (eigener Parser + Tarjan) mit Grenze, die nur sinken darf
 *
 * Wozu:      In gewachsenem Code importieren sich Module im Kreis (a -> b -> c -> a). Das macht die
 *            Lade-Reihenfolge zufällig ("X is undefined" beim Start) und Module untrennbar. Alles auf
 *            einmal aufzulösen geht nicht; aber man kann messen und verhindern, dass es schlimmer
 *            wird: Die heutigen Zahlen stehen als Grenze im Skript, CI bricht ab, wenn sie steigen,
 *            und nach jedem Aufräumschritt setzt man die Grenze herunter ("Ratsche").
 * Ablauf:    1. Ab den Einstiegsdateien alle Laufzeit-Importe verfolgen (eigener kleiner Parser:
 *               Kommentare entfernen, dann Regex auf import/export ... from und import()).
 *            2. Graph Datei -> importierte Dateien aufbauen.
 *            3. Tarjan liefert die stark zusammenhängenden Komponenten (SCC): Jede Komponente mit
 *               mehr als einem Modul ist ein Knäuel, in dem jedes Modul jedes andere erreicht.
 *            4. Zwei Kennzahlen mit der Grenze vergleichen: größte Komponente, Module in Kreisen.
 * Herkunft:  AoeGrinder: scripts/cycles.mjs, docs/architecture.md (Abschnitt „Schichten und Import-Kreise")
 * Braucht:   Node >= 18, nichts sonst.
 * Starten:   node import-kreise-messen-tarjan.js --demo                     (Beispielprojekt im Temp-Ordner)
 *            node import-kreise-messen-tarjan.js <src-ordner> <einstieg.ts> [--list] [--max=N]
 * Geprüft:   ja, am 2026-11-16 mit `node import-kreise-messen-tarjan.js --demo` (Node 22).
 *
 * Grenzen des Ansatzes: Der Parser ist absichtlich klein. Ein Modul, das nur als Typ gebraucht, aber
 * ohne `type` importiert wird, zählt mit (der Bundler würfe den Import weg); die Zahlen sind also
 * eher zu hoch als zu niedrig. Für eine Ratsche ist das unschädlich, solange gleich gemessen wird.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

// Hier stehen die zuletzt gemessenen Werte. Dürfen nur sinken; nach jedem Umbau nachziehen und im
// Kommentar daneben notieren, welcher Schritt sie gesenkt hat (das ist die Fortschrittsanzeige).
// "static" = ohne import(), das ist die Lade-Reihenfolge beim Start. "dynamic" = import() zählt als
// Kante mit: Ein Kreis ist dann zwar kein Startproblem, die Module hängen aber trotzdem aneinander.
const LIMIT = { static: { largest: 3, inCycles: 3 }, dynamic: { largest: 3, inCycles: 5 } };

// --- 1. Kommentare entfernen ------------------------------------------------------------------
// Nötig, weil auskommentierte Importe sonst mitzählen. Die Schwierigkeit: "//" und "/*" kommen
// auch in Strings ('http://x') und in Regex-Literalen (/\/\//) vor und sind dort KEIN Kommentar.
function stripComments(src) {
  let out = '';
  let i = 0;
  let prev = ''; // letztes Token (Zeichen oder Wort), um Division von Regex-Anfang zu unterscheiden
  const n = src.length;
  // Ein "/" beginnt ein Regex, wenn davor ein Operator, eine öffnende Klammer oder ein Schlüsselwort
  // wie return steht; nach einem Namen, einer Zahl oder ")" ist es eine Division.
  const regexAllowed = () =>
    !prev || /[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || /\b(return|typeof|case|in|of|void|delete|new|throw|else|do)$/.test(prev);
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      out += ' '; // Leerzeichen, damit a/* */b nicht zu ab verschmilzt
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      // String unverändert übernehmen (Template-Strings grob: ${...} wird nicht ausgewertet).
      let j = i + 1;
      while (j < n && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      prev = c;
      i = j + 1;
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false; // in [...] beendet "/" das Regex nicht
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
        j++;
      }
      out += src.slice(i, j + 1);
      prev = '/';
      i = j + 1;
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = ((/\w/.test(c) && /\w$/.test(prev) ? prev : '') + c).slice(-20);
    i++;
  }
  return out;
}

// --- 1b. Import-Angaben aus dem bereinigten Text ----------------------------------------------
function importsOf(code, withDynamic) {
  const out = [];
  // import { type A, type B } from '…' ist rein typmäßig und verschwindet beim Übersetzen.
  const onlyTypes = (clause) => {
    const braces = clause.match(/^\{([^}]*)\}$/);
    if (!braces) return false;
    const names = braces[1].split(',').map((s) => s.trim()).filter(Boolean);
    return names.length > 0 && names.every((s) => /^type\s/.test(s));
  };
  const START = /(?:^|[;\n}])\s*/.source; // nur am Anweisungsanfang, nicht mitten in einem Ausdruck
  // import X from '…' | import { … } from '…' | import * as X from '…'     (import type … zählt nicht)
  const fromRe = new RegExp(START + /import\s+(type\s+)?([\w$]+\s*,\s*)?(\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+)\s*from\s*(['"])([^'"]+)\4/.source, 'g');
  for (const m of code.matchAll(fromRe)) {
    if (m[1]) continue;
    if (!m[2] && onlyTypes(m[3].trim())) continue;
    out.push(m[5]);
  }
  // import '…' (nur Seiteneffekt)
  for (const m of code.matchAll(new RegExp(START + /import\s*(['"])([^'"]+)\1/.source, 'g'))) out.push(m[2]);
  // export * from '…' | export { … } from '…'     (export type … zählt nicht)
  const exportRe = new RegExp(START + /export\s+(type\s+)?(\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})\s*from\s*(['"])([^'"]+)\3/.source, 'g');
  for (const m of code.matchAll(exportRe)) {
    if (m[1] || onlyTypes(m[2].trim())) continue;
    out.push(m[4]);
  }
  if (withDynamic) for (const m of code.matchAll(/\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g)) out.push(m[2]);
  return out;
}

// --- 2. Graph ---------------------------------------------------------------------------------
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.js'];

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null; // Pakete aus node_modules zählen nicht
  const base = path.resolve(path.dirname(fromFile), spec.split('?')[0]); // "./x.css?raw" -> "./x.css"
  for (const ext of EXTENSIONS) {
    const p = base + ext;
    if (/\.(ts|tsx|js|mjs)$/.test(p) && fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  const ts = base.replace(/\.js$/, '.ts'); // TS-Projekte importieren './x.js' und meinen x.ts
  return ts !== base && fs.existsSync(ts) ? ts : null; // sonst CSS, Bilder ...
}

function buildGraph(entries, withDynamic) {
  const graph = new Map(); // Datei -> Liste importierter Dateien
  const todo = [...entries];
  while (todo.length) {
    const file = todo.pop();
    if (graph.has(file)) continue;
    const deps = [];
    graph.set(file, deps);
    for (const spec of importsOf(stripComments(fs.readFileSync(file, 'utf8')), withDynamic)) {
      const target = resolveImport(file, spec);
      if (target && !deps.includes(target)) deps.push(target);
    }
    todo.push(...deps);
  }
  return graph;
}

// --- 3. Tarjan: stark zusammenhängende Komponenten ---------------------------------------------
// Idee: Tiefensuche, jeder Knoten bekommt eine laufende Nummer (index). low[v] = kleinste Nummer,
// die von v aus über Kanten zu Knoten erreichbar ist, die noch auf dem Stapel liegen. Ist nach dem
// Abarbeiten low[v] == index[v], dann ist v die Wurzel einer Komponente: alles, was über v auf dem
// Stapel liegt, gehört dazu. Iterativ statt rekursiv, damit lange Import-Ketten den Aufrufstapel
// nicht sprengen.
function tarjan(graph) {
  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];
  const visit = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
  };
  for (const start of graph.keys()) {
    if (index.has(start)) continue;
    visit(start);
    const work = [[start, 0]]; // [Knoten, Position in seiner Kantenliste]
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, k] = frame;
      const deps = graph.get(v);
      if (k < deps.length) {
        frame[1]++;
        const w = deps[k];
        if (!index.has(w)) {
          visit(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w))); // Rückwärtskante: Kreis gefunden
        }
      } else {
        work.pop();
        if (work.length) {
          const parent = work[work.length - 1][0];
          low.set(parent, Math.min(low.get(parent), low.get(v)));
        }
        if (low.get(v) === index.get(v)) {
          const component = [];
          let w;
          do {
            w = stack.pop();
            onStack.delete(w);
            component.push(w);
          } while (w !== v);
          components.push(component);
        }
      }
    }
  }
  return components;
}

// --- 4. Messen und vergleichen -------------------------------------------------------------------
function measure(entries, withDynamic) {
  const graph = buildGraph(entries, withDynamic);
  // Ein Kreis ist eine Komponente mit mehreren Modulen ODER ein Modul, das sich selbst importiert.
  const cycles = tarjan(graph)
    .filter((c) => c.length > 1 || graph.get(c[0]).includes(c[0]))
    .sort((a, b) => b.length - a.length);
  const sizes = cycles.map((c) => c.length);
  return { modules: graph.size, cycles, sizes, largest: sizes[0] ?? 0, inCycles: sizes.reduce((a, b) => a + b, 0) };
}

function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cycles-demo-'));
  const write = (file, text) => fs.writeFileSync(path.join(root, file), text);
  try {
    // Kreis aus drei Modulen: main -> a -> b -> c -> a
    write('main.ts', "import { a } from './a';\nimport './style.css';\nimport { x } from 'some-package';\na();\n");
    write('a.ts', "import { b } from './b.js';\nexport const a = () => b();\n");
    write('b.ts', "import { c } from './c';\nimport { lazy } from './lazy';\nexport const b = () => c() + lazy();\n");
    write('c.ts', "import type { T } from './types';\nimport { a } from './a';\nexport const c = () => a.length;\n");
    // Nur Typen: kein Kreis, obwohl types.ts auf c zurückzeigt.
    write('types.ts', "import { type C } from './c';\nexport type T = C;\n");
    // Fallen für den Kommentar-Stripper: Import im Kommentar, // im String und im Regex.
    write('lazy.ts', [
      "// import { main } from './main';",
      "/* import './main'; */",
      "const url = 'http://localhost/a//b';",
      'const re = /\\/\\/ import "x"/;',
      "export const lazy = () => import('./plugin');   // Kante nur in der dynamischen Zählweise",
    ].join('\n'));
    write('plugin.ts', "import { lazy } from './lazy';\nexport default lazy;\n");

    const entry = [path.join(root, 'main.ts')];
    const names = (cycle) => cycle.map((f) => path.basename(f, '.ts')).sort().join(',');

    const staticRun = measure(entry, false);
    assert.equal(staticRun.modules, 5); // main, a, b, c, lazy (types nur als Typ, plugin nur dynamisch)
    assert.deepEqual(staticRun.sizes, [3]);
    assert.equal(names(staticRun.cycles[0]), 'a,b,c');

    const dynamicRun = measure(entry, true);
    assert.deepEqual(dynamicRun.sizes, [3, 2]);
    assert.equal(names(dynamicRun.cycles[1]), 'lazy,plugin');
    assert.equal(dynamicRun.inCycles, 5);

    // Die Ratsche: Die Werte liegen genau an der Grenze, ein neuer Kreis reißt sie.
    assert.ok(staticRun.largest <= LIMIT.static.largest && dynamicRun.inCycles <= LIMIT.dynamic.inCycles);
    write('main.ts', "import { a } from './a';\nexport const main = 1;\n");
    write('c.ts', "import { a } from './a';\nimport { main } from './main';\nexport const c = () => a.length + main;\n");
    assert.equal(measure(entry, false).largest, 4, 'main hängt jetzt mit im Kreis: über der Grenze 3');

    // Stripper einzeln
    assert.equal(stripComments("a = 1; // weg\nb = 'http://x'; /* weg */ c = 4 / 2; // weg"), "a = 1; \nb = 'http://x';   c = 4 / 2; ");
    console.log('Demo ok');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args[0] === '--demo') {
  demo();
} else if (args.length < 2) {
  console.error('Aufruf: node import-kreise-messen-tarjan.js --demo | <src-ordner> <einstieg.ts> [--list] [--max=N]');
  process.exit(2);
} else {
  const src = path.resolve(args[0]);
  const entries = args.slice(1).filter((a) => !a.startsWith('--')).map((e) => path.join(src, e));
  const maxArg = args.find((a) => a.startsWith('--max='));
  let failed = false;
  for (const mode of ['static', 'dynamic']) {
    const result = measure(entries, mode === 'dynamic');
    const limit = maxArg ? { largest: Number(maxArg.slice(6)), inCycles: Infinity } : LIMIT[mode];
    console.log(`${mode === 'static' ? 'statisch    ' : 'mit import()'}: ${result.modules} Module, Kreise ${result.sizes.join('/') || '0'}, in Kreisen ${result.inCycles}`);
    if (args.includes('--list')) {
      for (const cycle of result.cycles) console.log(`  [${cycle.length}] ${cycle.map((f) => path.relative(src, f)).sort().join(', ')}`);
    }
    if (result.largest > limit.largest) {
      console.error(`  größte Komponente ${result.largest} > Grenze ${limit.largest}`);
      failed = true;
    }
    if (result.inCycles > limit.inCycles) {
      console.error(`  in Kreisen ${result.inCycles} > Grenze ${limit.inCycles}`);
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}

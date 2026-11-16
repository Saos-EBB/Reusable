/*
 * Skript, das Wörterbücher prüft: gleiche Keys, benutzte Keys vorhanden, gleiche Platzhalter
 *
 * Wozu:      Bei zwei Sprachdateien schleichen sich drei Fehler ein, die erst im Betrieb auffallen:
 *            ein Key fehlt in einer Sprache, der Code benutzt einen Key, den es nicht gibt (Tippfehler),
 *            oder ein Platzhalter heißt in der Übersetzung anders ({n} gegen {count}). Dieses Skript
 *            findet alle drei ohne Pakete und ohne den Code auszuführen; Exit-Code 1 für CI.
 * Ablauf:    1. Beide Wörterbücher per Regex Zeile für Zeile lesen (festes Zeilenformat, siehe unten).
 *            2. Keys vergleichen: fehlt in EN / fehlt in DE.
 *            3. Quelltext nach t('key') und HTML nach data-i18n="key" durchsuchen: benutzt, aber unbekannt.
 *            4. Verweise @{anderer.key} müssen auf vorhandene Keys zeigen.
 *            5. Platzhalter {name} müssen in beiden Sprachen dieselben sein.
 * Herkunft:  AoeGrinder: scripts/i18n-check.mjs, src/i18n/index.ts (t() mit Rückfall auf DE), src/i18n/de.ts (Kopf)
 * Braucht:   Node >= 18, nichts sonst.
 * Starten:   node i18n-check-skript.js --demo            (baut ein Beispielprojekt im Temp-Ordner)
 *            node i18n-check-skript.js <projektordner>   (erwartet src/i18n/de.ts, en.ts, src/, index.html)
 * Geprüft:   ja, am 2026-11-16 mit `node i18n-check-skript.js --demo` (Node 22).
 *
 * Voraussetzung, ohne die das Ganze nicht funktioniert: Die Wörterbücher haben EIN festes Format,
 * ein Eintrag pro Zeile, Key in einfachen, Text in doppelten Anführungszeichen (gültiges JSON):
 *     'settings.volume': "Lautstärke: {v}",
 * Damit reicht ein Regex statt eines TypeScript-Parsers. Der Preis: Keys müssen als Literal im Code
 * stehen. t('spell.' + id + '.name') sieht das Skript nicht; solche Keys gelten weder als benutzt
 * noch als fehlend.
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

function readDict(file, errors) {
  const dict = {};
  for (const [index, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
    const m = line.match(/^\s*'([^']+)': (".*"),?\s*$/);
    if (m) {
      try {
        dict[m[1]] = JSON.parse(m[2]);
        continue;
      } catch {
        /* fällt unten als Formatfehler auf */
      }
    }
    // Zeilen, die wie ein Eintrag anfangen, aber nicht ins Format passen (Text in einfachen
    // Anführungszeichen, mehrzeilig, Backticks), würden sonst stillschweigend fehlen und später
    // als "fehlt im Wörterbuch" gemeldet. Lieber gleich die richtige Ursache nennen.
    if (/^\s*['"`][\w.\-]+['"`]\s*:/.test(line)) errors.push(`${path.basename(file)}:${index + 1}: Zeile passt nicht ins Format 'key': "text",`);
  }
  return dict;
}

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'i18n') sourceFiles(p, out);
    } else if (/\.(ts|tsx|js)$/.test(entry.name)) out.push(p);
  }
  return out;
}

function usedKeys(root) {
  const used = new Set();
  // Lookbehind (?<![\w.$]): nur das freistehende t( zählt. Ohne ihn träfen auch split('a'),
  // obj.t('x'), format('…') und $t('…').
  for (const file of sourceFiles(path.join(root, 'src'))) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?<![\w.$])t\(\s*'([\w.\-]+)'/g)) used.add(m[1]);
  }
  // Statisches HTML: data-i18n="key" sowie data-i18n-title, -placeholder ...
  const html = path.join(root, 'index.html');
  if (fs.existsSync(html)) {
    for (const m of fs.readFileSync(html, 'utf8').matchAll(/data-i18n(?:-\w+)?="([\w.\-]+)"/g)) used.add(m[1]);
  }
  return used;
}

// Platzhalter {name}, aber nicht @{key}: Das @ davor macht daraus einen Verweis auf einen anderen Eintrag.
const placeholders = (text) => [...text.matchAll(/(?<!@)\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

function check(root) {
  const errors = [];
  const de = readDict(path.join(root, 'src/i18n/de.ts'), errors);
  const en = readDict(path.join(root, 'src/i18n/en.ts'), errors);

  for (const key of Object.keys(de)) if (!(key in en)) errors.push(`fehlt in EN: ${key}`);
  for (const key of Object.keys(en)) if (!(key in de)) errors.push(`fehlt in DE: ${key}`);

  const used = usedKeys(root);
  // Gegen DE prüfen: DE ist die Rückfallsprache, t() sucht dort, wenn die aktive Sprache nichts hat.
  for (const key of used) if (!(key in de)) errors.push(`im Code benutzt, fehlt im Wörterbuch: ${key}`);

  for (const [name, dict] of [['DE', de], ['EN', en]]) {
    for (const [key, text] of Object.entries(dict)) {
      for (const m of text.matchAll(/@\{([\w.\-]+)\}/g)) {
        if (!(m[1] in dict) && !(m[1] in de)) errors.push(`${name} ${key}: Verweis auf fehlenden Key ${m[1]}`);
      }
    }
  }
  for (const key of Object.keys(de)) {
    if (key in en && placeholders(de[key]) !== placeholders(en[key])) {
      errors.push(`Platzhalter unterschiedlich in ${key}: DE {${placeholders(de[key])}} EN {${placeholders(en[key])}}`);
    }
  }
  return { errors, counts: { de: Object.keys(de).length, en: Object.keys(en).length, used: used.size } };
}

function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-demo-'));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  try {
    write('src/i18n/de.ts', [
      'export const de: Record<string, string> = {',
      `  'menu.start': "Start",`,
      `  'menu.volume': "Lautstärke: {v}",`,
      `  'item.sword': "Schwert",`,
      `  'item.found': "@{item.sword} gefunden ({n} Stück)",`,
      `  'only.de': "Nur deutsch",`,
      '};',
    ].join('\n'));
    write('src/i18n/en.ts', [
      'export const en: Record<string, string> = {',
      `  'menu.start': "Start",`,
      `  'menu.volume': "Volume: {value}",`,
      `  'item.sword': "Sword",`,
      `  'item.found': "@{item.swrod} found ({n} pcs)",`,
      `  'bad.format': 'einfache Anführungszeichen',`,
      '};',
    ].join('\n'));
    write('src/main.ts', [
      `title.textContent = t('menu.start');`,
      `label.textContent = t('menu.volum', { v: 3 });   // Tippfehler`,
      `const parts = line.split('only.split');           // kein t(): darf nicht zählen`,
      `const other = obj.t('only.method');               // Methode eines anderen Objekts`,
    ].join('\n'));
    write('index.html', '<button data-i18n="menu.start" data-i18n-title="menu.tooltip"></button>');

    const { errors, counts } = check(root);
    assert.deepEqual(counts, { de: 5, en: 4, used: 3 });
    assert.deepEqual(errors.sort(), [
      'EN item.found: Verweis auf fehlenden Key item.swrod',
      'Platzhalter unterschiedlich in menu.volume: DE {v} EN {value}',
      "en.ts:6: Zeile passt nicht ins Format 'key': \"text\",",
      'fehlt in EN: only.de',
      'im Code benutzt, fehlt im Wörterbuch: menu.tooltip',
      'im Code benutzt, fehlt im Wörterbuch: menu.volum',
    ]);
    console.log(`Demo ok: ${errors.length} absichtliche Fehler gefunden`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const arg = process.argv[2];
if (!arg) {
  console.error('Aufruf: node i18n-check-skript.js --demo | <projektordner>');
  process.exit(2);
} else if (arg === '--demo') {
  demo();
} else {
  const { errors, counts } = check(path.resolve(arg));
  console.log(`${counts.de} Keys DE, ${counts.en} EN, ${counts.used} im Code`);
  if (errors.length) {
    console.log(errors.join('\n'));
    process.exit(1); // in package.json: "check:i18n": "node scripts/i18n-check.js ." und in CI vor dem Build
  }
  console.log('i18n ok');
}

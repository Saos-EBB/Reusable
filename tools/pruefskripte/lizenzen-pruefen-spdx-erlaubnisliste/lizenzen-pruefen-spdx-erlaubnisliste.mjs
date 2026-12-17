#!/usr/bin/env node
/*
 * Lizenzen aller node_modules gegen eine Erlaubnisliste prüfen (eigener SPDX-Parser, Ausnahmen mit Grund)
 *
 * Wozu:      Eine Regel wie „nur MIT, Apache-2.0, BSD, ISC" hält nur, wenn sie geprüft wird. Neue
 *            Abhängigkeiten ziehen transitiv Pakete nach, die niemand angesehen hat. Das Skript liest das
 *            license-Feld jedes installierten Pakets und bricht in der CI ab (Exit 1), sobald eines
 *            nicht erlaubt ist und auch nicht als begründete Ausnahme eingetragen ist.
 * Ablauf:    1. <wurzel>/node_modules rekursiv durchlaufen, auch @scope/-Ordner und verschachtelte
 *               node_modules. Symlinks (Workspace-Pakete des eigenen Monorepos) und Punkt-Ordner
 *               (.bin, .cache, .package-lock.json) werden übersprungen.
 *            2. Lizenz lesen: "license": "MIT", alte Form "license": { "type": "MIT" } oder
 *               "licenses": [{ "type": ... }, ...] (mehrere alte Einträge = Wahl, also OR).
 *            3. SPDX-Ausdruck auswerten: Klammern, AND bindet stärker als OR. OR: eine erlaubte Lizenz
 *               genügt. AND: alle müssen erlaubt sein. Unbekannter Bezeichner, WITH-Zusatz, kaputte
 *               Klammern oder "SEE LICENSE IN ..." gelten als nicht erlaubt.
 *            4. Ausnahmen aus <wurzel>/lizenzen-ausnahmen.json: [{ paket, lizenz, grund }], paket darf auf
 *               "*" enden (Präfix, z. B. Plattform-Binaries "lightningcss-*"). grund ist Pflicht.
 *               Die Ausnahme greift nur, solange das Paket genau die eingetragene Lizenz hat.
 *            5. NUR_MELDEN: Lizenzen, die nicht freigegeben sind, aber keinen Abbruch auslösen sollen
 *               (gilt nur, wenn der ganze Ausdruck genau diese Lizenz ist).
 *            Exit 0 = alles erlaubt, 1 = Abweichung, 2 = Aufruf-/Dateifehler oder kein einziges Paket.
 * Herkunft:  Saos' eigener Code: myWebLib bin/lizenzen.mjs und packages/betrieb/src/lizenzen.test.ts
 *            (dort in CI als `npm run lizenzen`). Hier erweitert: Pflicht-Grund nicht leer, Ausnahme nur
 *            für die eingetragene Lizenz, unbalancierte Klammern = nicht erlaubt, 0 Pakete = Exit 2, --demo.
 * Braucht:   Node >= 18, nichts sonst (nur Bordmittel, kein Netzabruf).
 * Starten:   node lizenzen-pruefen-spdx-erlaubnisliste.mjs --demo     (Beispiel-node_modules im Temp-Ordner)
 *            node lizenzen-pruefen-spdx-erlaubnisliste.mjs [wurzel]   (Standard: aktueller Ordner)
 *            in package.json: "lizenzen": "node tools/lizenzen-pruefen-spdx-erlaubnisliste.mjs"
 * Geprüft:   ja, am 2026-12-17 mit `node lizenzen-pruefen-spdx-erlaubnisliste.mjs --demo` (Node 26.15);
 *            zusätzlich gegen das echte node_modules von myWebLib (gleiches Ergebnis wie bin/lizenzen.mjs).
 *
 * Grenzen:   Geprüft wird nur, was im package.json steht, nicht die LICENSE-Datei. Pakete ohne Feld
 *            fallen auf („keine Lizenzangabe") und brauchen einen Blick von Hand plus Ausnahme.
 *            pnpm legt alles unter node_modules/.pnpm ab und verlinkt nach oben: dort findet das Skript
 *            nichts und endet mit Exit 2 (statt still grün). Für pnpm `pnpm licenses list --json` nutzen.
 *            Keine NOTICE-Erzeugung: welche Teile ausgeliefert werden, weiß nur das Projekt.
 * Verwandt:  ../import-kreise-messen-tarjan/ (gleiches Muster: Prüfskript ohne Pakete, Exit-Code für CI).
 */
import { readdirSync, readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

// Projektregel, hier die von AGENTS.md (Apache-2.0, MIT, BSD, ISC). Weitere nur nach Entscheidung eintragen.
const ERLAUBT = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC']);
// Nicht freigegeben, aber kein Abbruch, nur Meldung (z. B. Schriften unter OFL-1.1). Projektentscheidung.
const NUR_MELDEN = new Set(['OFL-1.1']);

// --- SPDX-Ausdruck ----------------------------------------------------------------------------
// Grammatik (vereinfacht): oder := und ("OR" und)* ; und := atom ("AND" atom)* ; atom := "(" oder ")" | id
// Ein Bezeichner darf aus mehreren Wörtern bestehen ("SEE LICENSE IN x", "Apache-2.0 WITH ..."):
// die Wörter werden zusammengefügt und sind dann eben nicht in ERLAUBT.
export function ausdruckErlaubt(text, erlaubt = ERLAUBT) {
  const tok = String(text).replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').split(/\s+/).filter(Boolean);
  let i = 0;
  let kaputt = false;
  const oder = () => {
    let ok = und();
    while (tok[i] === 'OR') { i++; const r = und(); ok = ok || r; } // erst auswerten, dann verknüpfen:
    return ok;                                                        // sonst bliebe i bei Kurzschluss stehen
  };
  const und = () => {
    let ok = atom();
    while (tok[i] === 'AND') { i++; const r = atom(); ok = ok && r; }
    return ok;
  };
  const atom = () => {
    if (tok[i] === '(') {
      i++;
      const r = oder();
      if (tok[i] === ')') i++; else kaputt = true;
      return r;
    }
    if (i >= tok.length || ['AND', 'OR', ')'].includes(tok[i])) { kaputt = true; return false; }
    let id = tok[i++];
    while (i < tok.length && !['AND', 'OR', '(', ')'].includes(tok[i])) id += ' ' + tok[i++];
    return erlaubt.has(id);
  };
  const r = oder();
  return r && !kaputt && i === tok.length;
}

export function lizenzText(pj) {
  if (typeof pj.license === 'string') return pj.license;
  if (pj.license && typeof pj.license === 'object' && typeof pj.license.type === 'string') return pj.license.type;
  if (Array.isArray(pj.licenses)) {
    const t = pj.licenses.map((l) => (typeof l === 'string' ? l : l?.type)).filter((x) => typeof x === 'string');
    if (t.length === 1) return t[0];
    if (t.length) return t.map((x) => `(${x})`).join(' OR ');
  }
  return null;
}

function ladeAusnahmen(wurzel) {
  const datei = join(wurzel, 'lizenzen-ausnahmen.json');
  if (!existsSync(datei)) return [];
  let a;
  try { a = JSON.parse(readFileSync(datei, 'utf8')); } catch (e) { throw new Error(`lizenzen-ausnahmen.json: kein JSON (${e.message})`); }
  const gut = (x) => ['paket', 'lizenz', 'grund'].every((k) => typeof x?.[k] === 'string' && x[k].trim() !== '');
  if (!Array.isArray(a) || !a.every(gut)) throw new Error('lizenzen-ausnahmen.json: erwartet [{ paket, lizenz, grund }], alle drei nicht leer');
  return a;
}

export function pruefe(wurzel) {
  const ausnahmen = ladeAusnahmen(wurzel);
  const passt = (a, name) => (a.paket.endsWith('*') ? name.startsWith(a.paket.slice(0, -1)) : name === a.paket);
  const verstoesse = [];
  const hinweise = [];
  let anzahl = 0;

  function paket(dir, fallbackName) {
    const datei = join(dir, 'package.json');
    if (existsSync(datei)) {
      let pj = null;
      try { pj = JSON.parse(readFileSync(datei, 'utf8')); } catch { verstoesse.push(`${fallbackName}: package.json nicht lesbar`); }
      if (pj) {
        anzahl++;
        const name = typeof pj.name === 'string' ? pj.name : fallbackName;
        const wer = `${name}@${pj.version ?? '?'}`;
        const l = lizenzText(pj);
        const ausnahme = ausnahmen.find((a) => passt(a, name));
        if (ausnahme && l !== null && ausnahme.lizenz === l.trim()) { /* begründet erlaubt */ }
        else if (ausnahme) verstoesse.push(`${wer}: ${l ?? 'keine Lizenzangabe'} (Ausnahme eingetragen für ${ausnahme.lizenz})`);
        else if (l === null) verstoesse.push(`${wer}: keine Lizenzangabe`);
        else if (NUR_MELDEN.has(l.trim())) hinweise.push(`${wer}: ${l}`);
        else if (!ausdruckErlaubt(l)) verstoesse.push(`${wer}: ${l}`);
      }
    }
    durchsuche(join(dir, 'node_modules')); // verschachtelte Kopien (andere Version als oben)
  }
  function durchsuche(nm) {
    let eintraege;
    try { eintraege = readdirSync(nm, { withFileTypes: true }); } catch { return; }
    for (const e of eintraege) {
      // Dirent folgt Symlinks nicht: ein Workspace-Link ist isSymbolicLink() und nicht isDirectory().
      if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.')) continue;
      const dir = join(nm, e.name);
      if (e.name.startsWith('@')) {
        for (const s of readdirSync(dir, { withFileTypes: true })) {
          if (s.isDirectory() && !s.isSymbolicLink()) paket(join(dir, s.name), `${e.name}/${s.name}`);
        }
      } else paket(dir, e.name);
    }
  }

  durchsuche(join(wurzel, 'node_modules'));
  return { anzahl, verstoesse: verstoesse.sort(), hinweise: hinweise.sort() };
}

function main(wurzel) {
  let erg;
  try { erg = pruefe(wurzel); } catch (e) { console.error(e.message); return 2; }
  if (erg.anzahl === 0) {
    console.error(`Lizenzen: kein Paket unter ${join(wurzel, 'node_modules')} gefunden (npm install vergessen? pnpm?)`);
    return 2;
  }
  if (erg.hinweise.length) {
    console.log(`Lizenzen: ${erg.hinweise.length} nur gemeldet (nicht freigegeben, kein Abbruch)`);
    for (const h of erg.hinweise) console.log(`  ${h}`);
  }
  if (erg.verstoesse.length) {
    console.error(`Lizenzen: ${erg.verstoesse.length} Abweichung(en) bei ${erg.anzahl} Paketen`);
    for (const v of erg.verstoesse) console.error(`  ${v}`);
    return 1;
  }
  console.log(`Lizenzen: ${erg.anzahl} Pakete, keine Abweichung`);
  return 0;
}

// --- Demo -------------------------------------------------------------------------------------
function demo() {
  // Parser einzeln
  assert.equal(ausdruckErlaubt('MIT'), true);
  assert.equal(ausdruckErlaubt('(MIT OR GPL-3.0)'), true);
  assert.equal(ausdruckErlaubt('MIT AND GPL-3.0'), false);
  assert.equal(ausdruckErlaubt('GPL-3.0 OR MIT AND ISC'), true, 'AND vor OR: GPL-3.0 OR (MIT AND ISC)');
  assert.equal(ausdruckErlaubt('(GPL-3.0 OR MIT) AND GPL-2.0'), false);
  assert.equal(ausdruckErlaubt('(MIT OR ISC'), false, 'Klammer fehlt');
  assert.equal(ausdruckErlaubt('MIT OR'), false);
  assert.equal(ausdruckErlaubt('Apache-2.0 WITH LLVM-exception'), false);
  assert.equal(ausdruckErlaubt('SEE LICENSE IN LICENSE.md'), false);
  assert.equal(lizenzText({ license: { type: 'ISC' } }), 'ISC');
  assert.equal(lizenzText({ licenses: [{ type: 'MIT' }, { type: 'GPL-2.0' }] }), '(MIT) OR (GPL-2.0)');

  const selbst = fileURLToPath(import.meta.url);
  const wurzeln = [];
  const lauf = (w) => spawnSync(process.execPath, [selbst, w], { encoding: 'utf8' });
  function baue(pakete, ausnahmen) {
    const w = mkdtempSync(join(tmpdir(), 'lizenzen-demo-'));
    wurzeln.push(w);
    for (const [pfad, pj] of Object.entries(pakete)) {
      mkdirSync(join(w, 'node_modules', pfad), { recursive: true });
      writeFileSync(join(w, 'node_modules', pfad, 'package.json'), JSON.stringify(pj));
    }
    if (ausnahmen) writeFileSync(join(w, 'lizenzen-ausnahmen.json'), JSON.stringify(ausnahmen));
    return w;
  }
  const p = (name, license) => ({ name, version: '1.0.0', ...(license === undefined ? {} : { license }) });

  try {
    // Gemischtes Projekt wie im Auftrag
    const w = baue({
      mit: p('mit', 'MIT'),
      dual: p('dual', '(MIT OR GPL-3.0)'),
      beides: p('beides', 'MIT AND GPL-3.0'),
      ohne: p('ohne'),
      '@fontsource/schrift': p('@fontsource/schrift', 'OFL-1.1'),
      'mit/node_modules/tief': p('tief', 'GPL-2.0'),
      alt: { name: 'alt', version: '1.0.0', licenses: [{ type: 'BSD-3-Clause', url: 'https://example.org' }] },
    });
    // Workspace-Paket des eigenen Monorepos: Symlink, darf nicht geprüft werden
    mkdirSync(join(w, 'pakete', 'eigenes'), { recursive: true });
    writeFileSync(join(w, 'pakete', 'eigenes', 'package.json'), JSON.stringify(p('eigenes', 'UNLICENSED')));
    symlinkSync(join(w, 'pakete', 'eigenes'), join(w, 'node_modules', 'eigenes'), 'dir');

    let r = lauf(w);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /3 Abweichung\(en\) bei 7 Paketen/);
    assert.match(r.stderr, /beides@1\.0\.0: MIT AND GPL-3\.0/);
    assert.match(r.stderr, /ohne@1\.0\.0: keine Lizenzangabe/);
    assert.match(r.stderr, /tief@1\.0\.0: GPL-2\.0/);
    assert.doesNotMatch(r.stderr, /dual|alt@|eigenes|mit@/);
    assert.match(r.stdout, /1 nur gemeldet[\s\S]*@fontsource\/schrift@1\.0\.0: OFL-1\.1/);

    // Mit begründeten Ausnahmen grün
    writeFileSync(join(w, 'lizenzen-ausnahmen.json'), JSON.stringify([
      { paket: 'beides', lizenz: 'MIT AND GPL-3.0', grund: 'Demo: nur Build-Werkzeug' },
      { paket: 'ohne', lizenz: 'keine', grund: 'Demo: Lizenzdatei von Hand geprüft' },
      { paket: 'ti*', lizenz: 'GPL-2.0', grund: 'Demo: Präfix-Ausnahme' },
    ]));
    r = lauf(w);
    assert.equal(r.status, 1, 'ohne Lizenzfeld passt keine Ausnahme-Lizenz');
    assert.match(r.stderr, /ohne@1\.0\.0: keine Lizenzangabe \(Ausnahme eingetragen für keine\)/);
    assert.doesNotMatch(r.stderr, /beides|tief/);
    rmSync(join(w, 'node_modules', 'ohne'), { recursive: true });
    r = lauf(w);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Lizenzen: 6 Pakete, keine Abweichung/);

    // Lizenzwechsel: Ausnahme greift nicht mehr
    writeFileSync(join(w, 'node_modules', 'beides', 'package.json'), JSON.stringify(p('beides', 'AGPL-3.0')));
    r = lauf(w);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /beides@1\.0\.0: AGPL-3\.0 \(Ausnahme eingetragen für MIT AND GPL-3\.0\)/);

    // Ausnahme ohne Grund: Dateifehler
    const w2 = baue({ a: p('a', 'GPL-3.0') }, [{ paket: 'a', lizenz: 'GPL-3.0', grund: '' }]);
    r = lauf(w2);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /grund/);

    // Leeres node_modules: nicht still grün
    const w3 = baue({});
    r = lauf(w3);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /kein Paket/);

    console.log('Demo ok: Parser (9 Fälle), gemischtes node_modules (Exit 1, 3 Abweichungen, OFL gemeldet, Symlink übersprungen),');
    console.log('         Ausnahmen mit Präfix (Exit 0), Lizenzwechsel (Exit 1), leerer Grund (Exit 2), 0 Pakete (Exit 2).');
  } finally {
    for (const w of wurzeln) rmSync(w, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--demo') demo();
  else process.exitCode = main(resolve(process.argv[2] ?? '.'));
}

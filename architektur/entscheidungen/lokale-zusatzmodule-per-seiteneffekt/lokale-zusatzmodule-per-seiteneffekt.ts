/*
 * Maschinenlokale Erweiterungen: gitignorierter Ordner, beim Start importiert, Selbstanmeldung
 *
 * Wozu:      Zusatzmodi, die nicht ins Repository gehören, liegen als .ts in einem gitignorierten Ordner.
 *            Der Kern importiert beim Start alles, was dort liegt; die Module melden sich selbst an.
 * Ablauf:    1. Registry + registerMode() im Kern; eingebaute Namen sind geschützt.
 *            2. loadLocalModules(dir): Ordner lesen, .ts ohne Tests, sortiert, dynamisch importieren.
 *            3. Das lokale Modul ruft beim Import registerMode() auf.
 *            4. Fehlender Ordner → leere Liste, kein Fehler.
 * Herkunft:  eigenes Projekt (privat): scripts/routes/local-modules.ts, scripts/routes/auto.ts (registerAutoModus),
 *            test/local-modules.test.ts
 * Braucht:   nichts (Node 22 lädt .ts direkt; im Original tsx)
 * Starten:   node lokale-zusatzmodule-per-seiteneffekt.ts
 * Geprüft:   ja, am 2026-11-15 mit node lokale-zusatzmodule-per-seiteneffekt.ts
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

// ---------- Kern: Registry mit Anmeldefunktion ----------
export interface ModeDef { label: string; run: () => string }

const BUILT_IN: Record<string, ModeDef> = { draft: { label: 'Entwurf', run: () => 'draft created' } };
const extraModes = new Map<string, ModeDef>();

export function registerMode(name: string, def: ModeDef): void {
  // Lokale Module dürfen erweitern, nicht ersetzen: sonst ändert eine Datei außerhalb des Repos still den Kern.
  if (name in BUILT_IN) throw new Error(`Modus "${name}" ist eingebaut`);
  extraModes.set(name, def);
}
export const allModes = (): string[] => [...Object.keys(BUILT_IN), ...extraModes.keys()];

// ---------- Kern: Lader ----------
export async function loadLocalModules(dir: string): Promise<string[]> {
  let files: string[];
  try {
    // Sortiert, damit die Ladereihenfolge nicht vom Dateisystem abhängt. Tests liegen oft daneben und
    // dürfen beim Serverstart nicht mitlaufen.
    files = readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort();
  } catch {
    return []; // kein Ordner = frischer Klon = Normalfall
  }
  // import() will für absolute Pfade eine file://-URL, kein nacktes "/home/…" oder "C:\…".
  // Bewusst kein try/catch hier: ein kaputtes lokales Modul soll den Start sichtbar abbrechen.
  for (const f of files) await import(pathToFileURL(join(dir, f)).href);
  return files;
}

// ---------- Demo ----------
// Die Demo läuft in einer Funktion ohne top-level await: die lokalen Module importieren diese Datei
// zurück (für registerMode), und mit top-level await würden beide aufeinander warten.
async function demo() {
  assert.deepEqual(await loadLocalModules('/does/not/exist'), []);

  const dir = mkdtempSync(join(tmpdir(), 'local-modules-'));
  try {
    // So sieht ein lokales Modul aus: Import der Anmeldefunktion aus dem Kern, Aufruf beim Laden.
    const core = JSON.stringify(pathToFileURL(import.meta.filename).href);
    const source = (name: string) => `import { registerMode } from ${core};\nregisterMode('${name}', { label: '${name}', run: () => '${name} ran' });\n`;
    writeFileSync(join(dir, 'b-send.ts'), source('send'));
    writeFileSync(join(dir, 'a-export.ts'), source('export'));
    writeFileSync(join(dir, 'a-export.test.ts'), 'throw new Error("darf nicht laden");');
    writeFileSync(join(dir, 'notes.md'), 'kein Modul');

    assert.deepEqual(await loadLocalModules(dir), ['a-export.ts', 'b-send.ts']);
    assert.deepEqual(allModes(), ['draft', 'export', 'send']); // der Kern kennt die Namen erst jetzt
    assert.equal(extraModes.get('send')!.run(), 'send ran');
    assert.throws(() => registerMode('draft', { label: 'x', run: () => '' }), /eingebaut/);
    console.log('ok: lokale Module geladen und angemeldet, Tests übersprungen, eingebaute Namen geschützt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// Nur starten, wenn die Datei selbst das Programm ist (nicht, wenn ein lokales Modul sie importiert).
if (process.argv[1] === import.meta.filename) demo().catch(err => { console.error(err); process.exitCode = 1; });

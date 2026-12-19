/*
 * Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)
 * Wozu:      Wird ein Programm mitten in writeFile() beendet, liegt eine halbe Datei auf der Platte und
 *            der nächste Start scheitert am Lesen. Mit Temp-Datei + rename sieht ein Leser immer
 *            entweder die alte oder die neue Fassung, nie etwas dazwischen.
 * Ablauf:    1. (optional) bisherige Fassung nach <datei>.bak kopieren.
 *            2. Inhalt in eine Temp-Datei mit Zufallssuffix IM SELBEN Verzeichnis schreiben.
 *            3. rename(temp, ziel): ersetzt das Ziel in einem Schritt.
 *            4. restore(): .bak zurückkopieren und das Backup löschen.
 *            5. Listings überspringen Dateien mit führendem Punkt (liegengebliebene Temp-Dateien).
 * Herkunft:  eigenes Projekt (privat): storage/json-store.ts (save), lib/config-store.ts (writeConfig/restoreConfig);
 *            eigenes Projekt (privat): profile/store.ts; eigenes Projekt (privat)/tools/scrape-to-mail: storage/json-store.ts
 * Braucht:   nichts (node:fs/promises, node:crypto), geprüft mit Node 22
 * Starten:   node atomares-schreiben-temp-rename.ts
 * Geprüft:   ja, am 2026-11-15 mit node atomares-schreiben-temp-rename.ts und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const isNotFound = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

export async function writeAtomic(target: string, content: string, opts: { backup?: boolean } = {}): Promise<void> {
  const dir = dirname(target);
  await mkdir(dir, { recursive: true });

  if (opts.backup) {
    try {
      await copyFile(target, `${target}.bak`);
    } catch (err) {
      if (!isNotFound(err)) throw err; // erste Fassung: nichts zu sichern, alles andere ist ein echter Fehler
    }
  }

  // Selbes Verzeichnis = selbes Dateisystem. rename() über Dateisystemgrenzen hinweg (z. B. aus
  // /tmp) ist nicht atomar bzw. scheitert mit EXDEV. Zufallssuffix statt fester Name, damit zwei
  // gleichzeitige Schreiber sich nicht die Temp-Datei teilen. Führender Punkt: siehe listFiles().
  const tmp = join(dir, `.tmp-${randomBytes(6).toString('hex')}-${basename(target)}`);
  try {
    await writeFile(tmp, content, 'utf8');
    await renameWithRetry(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => {}); // keine Temp-Leichen bei Fehlern
    throw err;
  }
  // Hinweis: Das schützt vor halben Dateien bei Prozessabbruch. Wer auch Stromausfall abdecken
  // muss, ruft vor dem rename zusätzlich fsync auf der Temp-Datei auf (FileHandle.sync()).
}

/** Windows: rename auf ein bestehendes Ziel kann kurz mit EPERM/EBUSY scheitern (Virenscanner, Leser). */
async function renameWithRetry(from: string, to: string, attempts = 5): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= attempts - 1 || (code !== 'EPERM' && code !== 'EBUSY')) throw err;
      await new Promise((r) => setTimeout(r, 20 * 2 ** i));
    }
  }
}

/** Holt die letzte Fassung zurück. Das Backup wird danach gelöscht: es wäre sonst identisch mit der Datei. */
export async function restoreBackup(target: string): Promise<boolean> {
  try {
    await copyFile(`${target}.bak`, target);
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
  await unlink(`${target}.bak`);
  return true;
}

/** Datendateien eines Ordners, ohne Temp-Dateien eines abgebrochenen Laufs. */
export async function listFiles(dir: string, ext: string): Promise<string[]> {
  return (await readdir(dir)).filter((f) => f.endsWith(ext) && !f.startsWith('.')).sort();
}

// ---- Demo ------------------------------------------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), 'atomic-'));
try {
  const file = join(dir, 'settings.json');
  await writeAtomic(file, '{"v":1}\n', { backup: true });
  await writeAtomic(file, '{"v":2}\n', { backup: true });
  assert.equal(await readFile(file, 'utf8'), '{"v":2}\n');
  assert.equal(await readFile(`${file}.bak`, 'utf8'), '{"v":1}\n');

  // Simulierter Abbruch: eine Temp-Datei bleibt liegen, das Listing ignoriert sie.
  await writeFile(join(dir, '.tmp-abc123-settings.json'), '{"v":');
  assert.deepEqual(await listFiles(dir, '.json'), ['settings.json']);

  assert.equal(await restoreBackup(file), true);
  assert.equal(await readFile(file, 'utf8'), '{"v":1}\n');
  assert.equal(await restoreBackup(file), false); // einstufig: nach dem Zurückholen ist das Backup weg

  // 20 gleichzeitige Schreiber: am Ende steht eine vollständige Fassung, keine Mischung.
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeAtomic(file, JSON.stringify({ v: i, pad: 'x'.repeat(5000) }))));
  assert.equal(JSON.parse(await readFile(file, 'utf8')).pad.length, 5000);
  assert.deepEqual(await listFiles(dir, '.json'), ['settings.json']);
  console.log('ok');
} finally {
  await rm(dir, { recursive: true, force: true });
}

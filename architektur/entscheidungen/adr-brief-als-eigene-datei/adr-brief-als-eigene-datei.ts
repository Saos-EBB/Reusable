/*
 * Freitext als eigene Datei neben dem Datensatz, Zugriff nur über das Storage-Interface
 *
 * Wozu:      Ein langer, von Hand editierbarer Text gehört zu einem JSON-Datensatz, soll aber nicht in dessen
 *            JSON stehen. Damit ihn niemand "verliert", kennt genau eine Stelle die Namensregel, und gesucht
 *            wird nur über das id-Präfix am Dateinamen.
 * Ablauf:    1. Dateiname = lesbarer Teil + "_" + erste 8 Zeichen der id + ".md".
 *            2. Finden: Ordner auflisten, Datei mit der Endung "_{id8}.md" nehmen. Der lesbare Teil ist egal.
 *            3. Schreiben: Zielname neu bilden; liegt für dieselbe id eine Datei unter anderem Namen, weg damit.
 *            4. Aufrufer kennen nur getLetter/saveLetter, nie einen Pfad.
 * Herkunft:  eigenes Projekt (privat): lib/anschreiben-datei.ts, storage/json-store.ts (getBrief/saveBrief),
 *            docs/adr/0001-anschreiben-storage.md
 * Braucht:   nichts (Node 22, führt .ts direkt aus)
 * Starten:   node adr-brief-als-eigene-datei.ts
 * Geprüft:   ja, am 2026-11-15 mit node adr-brief-als-eigene-datei.ts
 */
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

interface RecordRef { id: string; title: string; company: string }

// Das Interface ist die Entscheidung: Aufrufer bekommen Text oder null, keinen Pfad.
interface LetterStorage {
  getLetter(record: { id: string }): Promise<string | null>;
  saveLetter(record: RecordRef, text: string): Promise<void>;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Dieselbe Länge wie bei den Datensatz-Dateien, damit beide Ordner gleich zu lesen sind.
const idSuffix = (id: string) => `_${id.slice(0, 8)}`;

class FileLetterStorage implements LetterStorage {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  // Nur über das id-Präfix suchen. Titel, Firma, Datum ändern sich (neu eingelesen, Dubletten
  // zusammengeführt); wer daraus den Pfad errechnet, findet die alte Datei nicht mehr.
  private async find(id: string): Promise<string | null> {
    try {
      const hit = (await readdir(this.dir)).find(f => f.endsWith(`${idSuffix(id)}.md`));
      return hit ? join(this.dir, hit) : null;
    } catch {
      return null; // Ordner gibt es noch nicht: dann gibt es auch keinen Text
    }
  }

  async getLetter(record: { id: string }): Promise<string | null> {
    const path = await this.find(record.id);
    return path ? readFile(path, 'utf8') : null;
  }

  async saveLetter(record: RecordRef, text: string): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // Kein Datum im Namen: sonst kommt das Problem beim nächsten Einlesen zurück.
    const target = join(this.dir, `${slugify(record.title)}_${slugify(record.company)}${idSuffix(record.id)}.md`);
    // Altlast unter anderem Namen entfernen. Sonst gäbe es zwei Dateien für eine id, und welche
    // find() erwischt, hinge von der readdir-Reihenfolge ab.
    const old = await this.find(record.id);
    if (old && old !== target) await unlink(old).catch(() => { /* schon weg */ });
    await writeFile(target, text, 'utf8');
  }
}

// --- Demo -----------------------------------------------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), 'letters-'));
try {
  const store: LetterStorage = new FileLetterStorage(dir);
  const record = { id: '3fa9c1d2e4b5a697', title: 'Support Engineer', company: 'ACME GmbH' };

  assert.equal(await store.getLetter(record), null);

  // Altbestand: Name nach altem Schema mit Datum. Wird trotzdem gefunden, weil nur das Präfix zählt.
  await writeFile(join(dir, 'support-engineer_acme_2026-09-01_3fa9c1d2.md'), 'alter Text');
  assert.equal(await store.getLetter(record), 'alter Text');

  // Der Titel hat sich inzwischen geändert: egal, die id ist gleich.
  const renamed = { ...record, title: 'Senior Support Engineer' };
  assert.equal(await store.getLetter(renamed), 'alter Text');

  await store.saveLetter(renamed, 'neuer Text');
  assert.deepEqual(await readdir(dir), ['senior-support-engineer_acme-gmbh_3fa9c1d2.md']); // Altlast ist weg
  assert.equal(await store.getLetter({ id: record.id }), 'neuer Text');

  console.log('ok: Lookup über id-Präfix, alte Datei beim Schreiben ersetzt');
} finally {
  await rm(dir, { recursive: true, force: true });
}

/*
 * JSON-Datei-Store: eine Datei pro Datensatz, atomar geschrieben
 * Wozu:      Für kleine Werkzeuge reicht ein Ordner voller JSON-Dateien als Datenbank: lesbar, mit git
 *            und Texteditor prüfbar, ohne Dienst. Das Storage-Interface hält den Rest des Programms
 *            davon frei, sodass später SQLite o. Ä. dahinter passt.
 * Ablauf:    1. Dateiname = lesbarer Slug + Datum + volle id (16 Hex); gesucht wird NUR über die id am Dateiende,
 *               exakt verglichen (ein kürzeres Präfix kollidiert ab einigen zehntausend Einträgen).
 *            2. save(): Temp-Datei im Zielordner schreiben, per rename ersetzen.
 *            3. Der Status bestimmt den Unterordner; nach dem Schreiben wird die Altdatei aus allen
 *               ANDEREN Ordnern entfernt.
 *            4. update(): aktuellen Stand lesen, Patch einmischen, updatedAt setzen, speichern.
 *            5. list(): Temp-Dateien (führender Punkt) überspringen, kaputte Dateien melden statt abbrechen.
 * Herkunft:  eigenes Projekt (privat): storage/json-store.ts, lib/slugify.ts (jobBasename), lib/normalize.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: storage/json-store.ts, storage/index.ts
 * Braucht:   nichts (node:fs/promises, node:crypto), geprüft mit Node 22
 * Starten:   node json-datei-store.ts
 * Geprüft:   ja, am 2026-11-15 mit node json-datei-store.ts und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Status = 'new' | 'matched' | 'rejected' | 'done';

interface Item {
  id: string; // 16 Hex-Zeichen, aus dem Inhalt abgeleitet (gleicher Titel + Firma = gleiche id)
  title: string;
  company: string;
  status: Status;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

/** Das ist alles, was der Rest des Programms vom Speicher kennt. */
export interface Storage {
  exists(id: string): Promise<boolean>;
  save(item: Item): Promise<void>;
  get(id: string): Promise<Item | null>;
  list(filter?: { status?: Status }): Promise<Item[]>;
  update(id: string, patch: Partial<Item>): Promise<Item>;
  updateStatus(id: string, status: Status): Promise<Item>;
  delete(id: string): Promise<void>;
}

export function itemId(title: string, company: string): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  return createHash('sha256').update(`${norm(title)}|${norm(company)}`).digest('hex').slice(0, 16);
}

function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.length > 40 ? s.slice(0, 40).replace(/-+$/, '') : s; // Pfade haben eine Längengrenze
}

// Nur diese Status bekommen einen eigenen Ordner, alles andere liegt im Basisordner.
const STATUS_DIRS: Partial<Record<Status, string>> = { matched: 'matched', rejected: 'rejected' };

export class JsonStore implements Storage {
  private readonly dir: string;

  /** Das Verzeichnis kommt als Parameter herein, damit Tests einen Temp-Ordner nehmen können. */
  constructor(dir: string) {
    this.dir = dir;
  }

  // Die volle id (16 Hex = 64 Bit) steht im Dateinamen und wird exakt verglichen. Zwei Datensätze mit
  // gleichem 8er-Präfix (32 Bit) überschrieben sich früher gegenseitig. Dateien aus der Zeit mit 8er-Präfix
  // werden NICHT mehr gefunden: einmal umbenennen (…_<8 Zeichen>.json -> …_<16 Zeichen>.json).
  private idTag(id: string): string {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error(`Ungültige id: ${id}`);
    return id;
  }

  // Slug und Datum sind nur für Menschen. Sie können sich ändern (Titel korrigiert), die id nicht.
  private filename(item: Item): string {
    return `${slugify(item.title)}_${slugify(item.company)}_${item.createdAt.slice(0, 10)}_${this.idTag(item.id)}.json`;
  }

  private dirFor(status: Status): string {
    const sub = STATUS_DIRS[status];
    return sub ? join(this.dir, sub) : this.dir;
  }

  private allDirs(): string[] {
    return [this.dir, ...Object.values(STATUS_DIRS).map((sub) => join(this.dir, sub))];
  }

  private async findInDir(dir: string, id: string): Promise<string | null> {
    const tag = this.idTag(id); // vor dem try: eine ungültige id soll laut scheitern, nicht als "nicht gefunden" gelten
    try {
      const match = (await readdir(dir)).find((f) => !f.startsWith('.') && f.endsWith(`_${tag}.json`));
      return match ? join(dir, match) : null;
    } catch {
      return null; // Ordner existiert noch nicht
    }
  }

  private async findFile(id: string): Promise<string | null> {
    for (const dir of this.allDirs()) {
      const path = await this.findInDir(dir, id);
      if (path) return path;
    }
    return null;
  }

  async exists(id: string): Promise<boolean> {
    return (await this.findFile(id)) !== null;
  }

  async save(item: Item): Promise<void> {
    const targetDir = this.dirFor(item.status);
    await mkdir(targetDir, { recursive: true });
    const target = join(targetDir, this.filename(item));

    // Temp-Datei im selben Ordner (rename über Dateisysteme ist nicht atomar), mit führendem Punkt.
    const tmp = join(targetDir, `.tmp-${randomBytes(6).toString('hex')}.json`);
    await writeFile(tmp, JSON.stringify(item, null, 2), 'utf8');
    await rename(tmp, target);

    // Statuswechsel = anderer Ordner. Alle ANDEREN Ordner absuchen, nicht findFile() benutzen:
    // das liefert nur den ersten Treffer, und der wäre womöglich die eben geschriebene Datei.
    for (const dir of this.allDirs()) {
      const old = await this.findInDir(dir, item.id);
      // Im Zielordner nur löschen, wenn der Name anders ist (Titel geändert -> neuer Slug).
      if (old && old !== target) await unlink(old).catch(() => {});
    }
  }

  async get(id: string): Promise<Item | null> {
    const path = await this.findFile(id);
    if (!path) return null;
    try {
      return JSON.parse(await readFile(path, 'utf8')) as Item;
    } catch {
      return null;
    }
  }

  async list(filter?: { status?: Status }): Promise<Item[]> {
    const items: Item[] = [];
    for (const dir of this.allDirs()) {
      let files: string[];
      try {
        files = await readdir(dir);
      } catch {
        continue;
      }
      // !startsWith('.') überspringt .tmp-* eines abgebrochenen Laufs und .gitkeep.
      for (const f of files.filter((n) => n.endsWith('.json') && !n.startsWith('.'))) {
        try {
          const item = JSON.parse(await readFile(join(dir, f), 'utf8')) as Item;
          if (!filter?.status || item.status === filter.status) items.push(item);
        } catch {
          // Eine kaputte Datei darf nicht die ganze Liste verhindern.
          console.warn(`[storage] überspringe kaputte Datei: ${f}`);
        }
      }
    }
    return items;
  }

  /**
   * Liest den AKTUELLEN Stand und mischt nur den Patch ein. Nach langen Operationen (LLM-Lauf,
   * Download) immer update(id, { feld }) aufrufen, nicht save(altesObjekt): sonst gehen Änderungen
   * verloren, die jemand währenddessen gemacht hat.
   */
  async update(id: string, patch: Partial<Item>): Promise<Item> {
    const existing = await this.get(id);
    if (!existing) throw new Error(`Nicht gefunden: ${id}`);
    const updated: Item = { ...existing, ...patch, id: existing.id, updatedAt: new Date().toISOString() };
    await this.save(updated);
    return updated;
  }

  updateStatus(id: string, status: Status): Promise<Item> {
    return this.update(id, { status });
  }

  // Sucht über die volle id. Entfernt ALLE Treffer; im Original löschte delete(id) nur den ersten
  // und brauchte deshalb ein zweites deleteJob(objekt) für den Fall doppelter Dateien.
  async delete(id: string): Promise<void> {
    for (const dir of this.allDirs()) {
      const path = await this.findInDir(dir, id);
      if (path) await unlink(path).catch(() => {});
    }
  }
}

// ---- Demo ------------------------------------------------------------------------------------
const dir = await mkdtemp(join(tmpdir(), 'jsonstore-'));
try {
  const store: Storage = new JsonStore(dir);
  const now = '2026-11-15T09:00:00.000Z';
  const item: Item = {
    id: itemId('Junior Entwickler', 'Müller GmbH'),
    title: 'Junior Entwickler',
    company: 'Müller GmbH',
    status: 'new',
    createdAt: now,
    updatedAt: now,
  };
  await store.save(item);
  assert.deepEqual(await readdir(dir), [`junior-entwickler_mueller-gmbh_2026-11-15_${item.id}.json`]);
  assert.equal(await store.exists(item.id), true);

  // Statuswechsel verschiebt die Datei, im Basisordner bleibt kein Duplikat.
  await store.updateStatus(item.id, 'matched');
  assert.equal((await readdir(dir)).filter((f) => f.endsWith('.json')).length, 0);
  assert.equal((await readdir(join(dir, 'matched'))).length, 1);

  // Zwischenzeitliche Änderung bleibt erhalten, weil update() frisch liest.
  await store.update(item.id, { note: 'von Hand ergänzt' });
  const after = await store.update(item.id, { status: 'done' });
  assert.equal(after.note, 'von Hand ergänzt');
  assert.equal((await readdir(join(dir, 'matched'))).length, 0);

  // Temp-Rest und kaputte Datei stören das Listing nicht.
  await writeFile(join(dir, '.tmp-abc.json'), '{"half":');
  await writeFile(join(dir, 'broken_x_2026-01-01_deadbeef.json'), '{"half":');
  const warn = console.warn;
  let warned = 0;
  console.warn = () => void warned++;
  const all = await store.list();
  const onlyNew = await store.list({ status: 'new' });
  console.warn = warn;
  assert.equal(all.length, 1);
  assert.equal(onlyNew.length, 0);
  assert.equal(warned, 2); // je Listing eine Warnung für die kaputte Datei

  await store.delete(item.id);
  assert.equal(await store.get(item.id), null);
  await assert.rejects(store.update(item.id, { note: 'x' }), /Nicht gefunden/);

  // Kollisionstest: gleiches 8er-Präfix, verschiedene ids -> zwei Datensätze, nichts überschrieben.
  const mk = (id: string, title: string): Item => ({ id, title, company: 'X', status: 'new', createdAt: now, updatedAt: now });
  await store.save(mk('aaaaaaaa11111111', 'Job A'));
  await store.save(mk('aaaaaaaa22222222', 'Job B'));
  assert.equal((await store.list()).length, 2);
  assert.equal((await store.get('aaaaaaaa11111111'))?.title, 'Job A');
  assert.equal(await store.exists('aaaaaaaa33333333'), false);
  await store.delete('aaaaaaaa22222222');
  assert.equal((await store.get('aaaaaaaa11111111'))?.title, 'Job A', 'delete trifft nur die eigene id');
  await assert.rejects(store.get('../x'), /Ungültige id/);
  console.log('ok');
} finally {
  await rm(dir, { recursive: true, force: true });
}

/*
 * Release-Polling: Source-Interface, Registry, „nur Neues speichern“, Fehler pro Quelle sammeln
 *
 * Wozu:      Mehrere fremde APIs sollen regelmäßig nach neuen Einträgen (Folgen, Kapitel, Versionen) gefragt werden.
 *            Der Abgleich „was ist neu?“ soll nicht pro API neu geschrieben werden, und eine ausgefallene API darf
 *            den Lauf über die anderen nicht abbrechen.
 * Ablauf:    1. Jede Quelle erfüllt dasselbe Interface (search, getReleases) und trägt sich in eine Map ein.
 *            2. checkNew läuft über Beobachtungsliste × Quell-Referenzen und holt die Releases.
 *            3. saveIfNew fügt mit INSERT ... ON CONFLICT DO NOTHING ein; die DB entscheidet über „neu“.
 *            4. Fehler werden pro Quelle gefangen und als Text gesammelt; Rückgabe = neue Einträge + Fehlerliste.
 *            5. Der Aufrufer (CLI, HTTP-Route, Cron) gibt beides aus. Das Muster selbst hat keinen Daemon.
 * Herkunft:  ReleaseWatcher: src/core/types.ts, src/sources/index.ts, src/core/ops.ts (saveReleaseIfNew, checkNew),
 *            src/cli/commands/check-new.ts
 * Braucht:   Node 22 mit eingebautem node:sqlite (gibt eine ExperimentalWarning aus). Das Original nutzt bun:sqlite.
 * Starten:   node quellen-interface-und-polling.ts
 * Geprüft:   ja, am 2026-11-15 mit node quellen-interface-und-polling.ts (SQLite im Speicher, Attrappen-Quellen)
 */
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";

// ---------- Vertrag ----------

export interface SourceRef {
  source: string;       // Name der Quelle in der Registry
  externalId: string;   // ID des Titels bei dieser Quelle
}

export interface Release {
  season: number | null; // null bei Dingen ohne Staffel (Kapitel, Filme)
  number: number;
  name: string | null;
}

export interface Source {
  name: string;
  search(query: string): Promise<Array<{ externalId: string; name: string }>>;
  getReleases(ref: SourceRef): Promise<Release[]>;
}

// ---------- Registry ----------

const registry = new Map<string, Source>();

export function registerSource(source: Source): void {
  registry.set(source.name, source);
}

// Wirft bei unbekanntem Namen. Das passiert z. B., wenn in der DB noch Referenzen auf eine entfernte Quelle
// stehen. Der Aufruf gehört deshalb IN das try/catch der Schleife (siehe checkNew), nicht davor.
export function getSource(name: string): Source {
  const source = registry.get(name);
  if (!source) throw new Error(`Unknown source: ${name}`);
  return source;
}

// ---------- Speicher ----------

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE title (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE source_ref (title_id INTEGER NOT NULL, source TEXT NOT NULL, external_id TEXT NOT NULL);
  CREATE TABLE release (
    id INTEGER PRIMARY KEY,
    title_id INTEGER NOT NULL, source TEXT NOT NULL,
    season INTEGER, number INTEGER NOT NULL, name TEXT
  );
  -- Fallstrick: In einem UNIQUE-Index gelten zwei NULL als verschieden. Ohne COALESCE würde jeder Lauf
  -- staffellose Einträge erneut einfügen. (Das Original fragt stattdessen vorher mit "season IS ?" nach,
  -- das sind zwei Statements und zwischen ihnen kann ein zweiter Lauf dasselbe einfügen.)
  CREATE UNIQUE INDEX release_key ON release (title_id, source, COALESCE(season, -1), number);
`);

// true = war neu. Die Entscheidung trifft der UNIQUE-Index, nicht ein vorheriges SELECT.
export function saveIfNew(titleId: number, source: string, r: Release): boolean {
  const result = db
    .prepare(
      `INSERT INTO release (title_id, source, season, number, name) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(titleId, source, r.season, r.number, r.name);
  return result.changes === 1;
}

// ---------- Polling ----------

export interface NewRelease { titleId: number; titleName: string; source: string; release: Release }
export interface CheckResult { newReleases: NewRelease[]; errors: string[] }

export async function checkNew(): Promise<CheckResult> {
  const newReleases: NewRelease[] = [];
  const errors: string[] = [];
  const titles = db.prepare(`SELECT id, name FROM title ORDER BY id`).all() as Array<{ id: number; name: string }>;
  const refsOf = db.prepare(`SELECT source, external_id AS externalId FROM source_ref WHERE title_id = ?`);

  for (const title of titles) {
    for (const ref of refsOf.all(title.id) as unknown as SourceRef[]) {
      // try/catch pro (Titel, Quelle): Ein Timeout bei einer API kostet nur diesen einen Abruf.
      // Die Fehler werden gesammelt statt geworfen, damit der Aufrufer am Ende beides zeigen kann.
      try {
        const releases = await getSource(ref.source).getReleases(ref);
        for (const release of releases) {
          if (!saveIfNew(title.id, ref.source, release)) continue;
          newReleases.push({ titleId: title.id, titleName: title.name, source: ref.source, release });
        }
      } catch (err) {
        errors.push(`${title.name} (${ref.source}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { newReleases, errors };
}

// Ausgabe-Seite: Fehler nach stderr, Neues nach stdout. So lässt sich der Lauf in Cron verwenden
// (stdout leer = nichts Neues) und Fehler gehen trotzdem nicht unter.
export function report({ newReleases, errors }: CheckResult): void {
  for (const e of errors) console.error(`Fehler: ${e}`);
  if (newReleases.length === 0) return void console.log("Keine neuen Releases.");
  for (const n of newReleases) {
    const season = n.release.season != null ? `S${n.release.season}` : "";
    console.log(`[${n.titleId}] ${n.titleName} — ${season}E${n.release.number} (${n.source})`);
  }
}

// ---------- Demo ----------

async function demo(): Promise<void> {
  const episodes: Release[] = [{ season: 1, number: 1, name: "Pilot" }];
  registerSource({
    name: "series-api",
    search: async () => [{ externalId: "s-1", name: "Some Show" }],
    getReleases: async () => episodes,
  });
  registerSource({
    name: "chapter-api", // staffellos: season = null
    search: async () => [],
    getReleases: async () => [{ season: null, number: 7, name: null }],
  });
  registerSource({
    name: "broken-api",
    search: async () => [],
    getReleases: async () => { throw new Error("HTTP 503"); },
  });

  db.exec(`
    INSERT INTO title (id, name) VALUES (1, 'Some Show'), (2, 'Some Manga');
    INSERT INTO source_ref VALUES (1, 'series-api', 's-1'), (1, 'broken-api', 'x'),
                                  (2, 'chapter-api', 'm-9'), (2, 'removed-api', 'y');
  `);

  const first = await checkNew();
  assert.equal(first.newReleases.length, 2);
  // Ausfall und unbekannte Quelle stehen in der Fehlerliste, der Rest lief durch.
  assert.deepEqual(first.errors, ["Some Show (broken-api): HTTP 503", "Some Manga (removed-api): Unknown source: removed-api"]);

  // Zweiter Lauf ohne Änderung: nichts Neues, auch nicht der staffellose Eintrag.
  assert.equal((await checkNew()).newReleases.length, 0);

  // Eine neue Folge erscheint: nur sie wird gemeldet.
  episodes.push({ season: 1, number: 2, name: null });
  const third = await checkNew();
  assert.deepEqual(third.newReleases.map((n) => n.release.number), [2]);
  report(third);
  console.log("ok");
}

demo();

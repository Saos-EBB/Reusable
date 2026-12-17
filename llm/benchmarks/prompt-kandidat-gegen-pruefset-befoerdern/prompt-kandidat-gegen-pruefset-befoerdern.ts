/*
 * Prompt-Version nur befördern, wenn sie auf einem festen Prüfset strikt besser ist (Anwendungsseite)
 *
 * Wozu:      Wer Prompts nach Gefühl tauscht, merkt nicht, wenn der neue schlechter einstuft. Hier
 *            entscheidet ein Nachtjob: Kandidat und aktive Version laufen über dasselbe Prüfset aus
 *            menschlichen Korrekturen, umgeschaltet wird nur bei strikt mehr Treffern.
 * Ablauf:    1. korrigiere(): Ein Mensch korrigiert oder bestätigt eine Einstufung → Label. Der satz
 *               (beispiel/pruefung) kommt aus satzFuerId(id): erstes Byte von SHA-256(id) mod N.
 *               Kein Zufall, keine Uhrzeit: dieselbe ID landet immer im selben Satz; der Trigger in
 *               der .sql verbietet danach das Umhängen.
 *            2. beispiele(): Futter für neue Kandidaten-Prompts, filtert hart auf satz = 'beispiel'.
 *            3. bench(): Kandidat und aktive Version (ohne aktive: nur der Text) über das Prüfset
 *               schicken, Treffer zählen. Wirft der Einstufer, wirft der Job: nichts wird entschieden.
 *            4. In einer Transaktion Kandidat und aktive Version FOR UPDATE sperren und prüfen, dass
 *               beide noch so stehen wie gemessen. Strikt besser → alt 'abgeloest', neu 'aktiv';
 *               gleich gut oder schlechter → Kandidat 'abgelehnt'. Ergebnis in treffer/geprueft.
 * Herkunft:  Saos' eigener Code, myWebLib: module/automation/src/labels.ts (satzFuerId, korrigiere,
 *            beispiele), src/bench.ts (bench), src/lauf.ts (mitKontext); Port-/Kernel-Anbindung,
 *            Audit-Log und Zod-Prüfung weggelassen. Neu gegenüber dem Original: die aktive Version
 *            wird beim Umschalten mitgesperrt und mit der gemessenen verglichen.
 * Braucht:   PostgreSQL 13+ mit dem Schema aus prompt-kandidat-gegen-pruefset-befoerdern.sql,
 *            npm-Paket pg 8, Node 22.18+ (führt .ts direkt aus); ein Einstufer (LLM) als Funktion
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=… PGPORT=… PGUSER=… PGPASSWORD=… PGDATABASE=… \
 *              node prompt-kandidat-gegen-pruefset-befoerdern.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1, legt das Schema demo_prompt an,
 *            spielt die .sql ein und löscht das Schema am Ende wieder. Ein Import löscht nichts.
 * Siehe auch: llm/benchmarks/bench-skripte-fuer-modelle (Modelle/Presets per Hand vergleichen, feste
 *            Stichprobe nach ID; hier dasselbe Prinzip als Nachtjob mit Entscheidung),
 *            llm/agenten-tools/keyword-schicht-vor-dem-llm (Regeln vor dem Modell; was die Regeln
 *            abfangen, braucht keinen Prompt). Schema: prompt-kandidat-gegen-pruefset-befoerdern.sql
 * Werte:     pruefJeder (jedes N-te Label ins Prüfset) legt der Betreiber fest; ohne Wert (null) gibt
 *            es kein Prüfset und bench() entscheidet nie. Die 4 in der Demo ist nur ein Demo-Wert.
 * Geprüft:   ja, am 2026-12-17 mit SNIPPET_DEMO=1 node prompt-kandidat-gegen-pruefset-befoerdern.ts
 *            (Node 26.15, pg 8.23.1) gegen postgres:17-alpine (PostgreSQL 17.12, Wegwerf-Container) und
 *            tsc 7.0.2 --noEmit --strict; Fake-Einstufer statt LLM, 40 Labels mit festen IDs, 9 im Prüfset:
 *            besser → umgeschaltet, gleich gut und schlechter → abgelehnt, Modellausfall → nichts
 *            entschieden, UPDATE von satz → Fehler, satzFuerId mit festen UUIDs. Gegenproben: mit >= statt >
 *            und ohne Filter in beispiele() schlägt die Demo fehl. Kein echtes Sprachmodell.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export type Satz = 'beispiel' | 'pruefung';

/** Der Einstufer (im Betrieb ein LLM-Aufruf) ist injiziert: Demo und Tests brauchen kein Modell. */
export type Einstufer = (eingabe: { text: string; labels: string[] }) => Promise<string>;

/**
 * Fest nach ID: erstes Byte von SHA-256(id) mod pruefJeder === 0 → Prüfset (≈ 1/N, bei N > 256 nicht
 * mehr genau, ein Byte hat nur 256 Werte). null → kein Prüfset. Hängt NUR an der ID: weder Text noch
 * Kategorie noch Zeitpunkt, sonst könnte eine Korrektur ein Label zwischen den Sätzen verschieben.
 */
export function satzFuerId(id: string, pruefJeder: number | null): Satz {
  if (pruefJeder === null) return 'beispiel';
  return createHash('sha256').update(id).digest()[0]! % pruefJeder === 0 ? 'pruefung' : 'beispiel';
}

/** Kontext (Prompt-Version) vor den Text; ohne Kontext nur der Text (= Grundlinie). */
export const mitKontext = (kontext: string | null | undefined, text: string) => (kontext ? `${kontext}\n\n${text}` : text);

/**
 * Menschliche Korrektur → Label. Zweite Korrektur desselben Falls ändert nur die Kategorie, der satz bleibt
 * der des ersten Labels (ON CONFLICT setzt satz nicht, der Trigger würde es auch ablehnen).
 */
export async function korrigiere(
  pool: pg.Pool, fallRef: string, text: string, kategorie: string, pruefJeder: number | null,
  id: string = randomUUID(), // nur die Demo gibt feste IDs vor
): Promise<{ id: string; satz: Satz }> {
  const r = await pool.query<{ id: string; satz: Satz }>(
    `INSERT INTO labels (id, fall_ref, text, kategorie, satz) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (fall_ref) WHERE fall_ref IS NOT NULL DO UPDATE SET kategorie = EXCLUDED.kategorie
     RETURNING id, satz`,
    [id, fallRef, text, kategorie, satzFuerId(id, pruefJeder)]);
  return r.rows[0]!;
}

/** Beispiele für neue Kandidaten-Prompts. Das Prüfset kommt hier nie vor. */
export async function beispiele(pool: pg.Pool, limit = 20) {
  return (await pool.query<{ id: string; text: string; kategorie: string; satz: Satz }>(
    "SELECT id, left(text, 1000) AS text, kategorie, satz FROM labels WHERE satz = 'beispiel' ORDER BY erstellt DESC LIMIT $1",
    [limit])).rows;
}

export type BenchErgebnis =
  | { entschieden: false; grund: 'kein_kandidat' | 'kein_pruefset' | 'veraltet' }
  | { entschieden: true; umgeschaltet: boolean; kandidat: number; aktiv: number; geprueft: number };

/**
 * Nachtjob. Der Vergleich läuft OHNE offene Transaktion (Modellaufrufe dauern Sekunden bis Minuten),
 * entschieden wird danach kurz unter FOR UPDATE. Fehler des Einstufers fliegen durch: kein Teilergebnis.
 */
export async function bench(pool: pg.Pool, einstufen: Einstufer, kategorien: string[]): Promise<BenchErgebnis> {
  const kandidat = (await pool.query<{ id: string; kontext: string }>(
    "SELECT id, kontext FROM prompt_versionen WHERE status = 'kandidat' ORDER BY erstellt LIMIT 1")).rows[0];
  if (!kandidat) return { entschieden: false, grund: 'kein_kandidat' };
  // Nur Labels mit Kategorien, die es noch gibt: eine gestrichene Kategorie kann keiner treffen.
  const pruefset = (await pool.query<{ text: string; kategorie: string }>(
    "SELECT text, kategorie FROM labels WHERE satz = 'pruefung' AND kategorie = ANY($1::text[]) ORDER BY erstellt, id",
    [kategorien])).rows;
  if (pruefset.length === 0) return { entschieden: false, grund: 'kein_pruefset' };
  const aktiv = (await pool.query<{ id: string; kontext: string }>(
    "SELECT id, kontext FROM prompt_versionen WHERE status = 'aktiv'")).rows[0];

  const treffer = async (kontext: string | undefined) => {
    let n = 0;
    for (const p of pruefset) if ((await einstufen({ text: mitKontext(kontext, p.text), labels: kategorien })) === p.kategorie) n++;
    return n;
  };
  const alt = await treffer(aktiv?.kontext);
  const neu = await treffer(kandidat.kontext);
  const besser = neu > alt; // strikt: Gleichstand behält die bewährte Version

  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const offen = await c.query("SELECT 1 FROM prompt_versionen WHERE id = $1 AND status = 'kandidat' FOR UPDATE", [kandidat.id]);
    // Aktive Version mitsperren: hat sie inzwischen gewechselt, gilt die Messung nicht mehr.
    const jetzt = (await c.query<{ id: string }>("SELECT id FROM prompt_versionen WHERE status = 'aktiv' FOR UPDATE")).rows[0];
    if (!offen.rowCount || jetzt?.id !== aktiv?.id) {
      await c.query('ROLLBACK');
      return { entschieden: false, grund: 'veraltet' };
    }
    // Erst die alte Version ablösen, sonst verletzt der Kandidat kurz den Index "höchstens eine aktiv".
    if (aktiv) {
      await c.query(
        "UPDATE prompt_versionen SET status = CASE WHEN $4 THEN 'abgeloest' ELSE status END, treffer = $2, geprueft = $3, geprueft_am = now() WHERE id = $1",
        [aktiv.id, alt, pruefset.length, besser]);
    }
    await c.query('UPDATE prompt_versionen SET status = $2, treffer = $3, geprueft = $4, geprueft_am = now() WHERE id = $1',
      [kandidat.id, besser ? 'aktiv' : 'abgelehnt', neu, pruefset.length]);
    await c.query('COMMIT');
    return { entschieden: true, umgeschaltet: besser, kandidat: neu, aktiv: alt, geprueft: pruefset.length };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---- Demo mit Prüfungen ------------------------------------------------------------------
// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import der Funktionen passiert nichts.

/**
 * Deterministischer Fake-Einstufer: Der Kontext ist eine Liste "stichwort=kategorie". Die erste Zeile,
 * deren Stichwort im Text vorkommt, gewinnt, sonst 'sonstiges'. Ein besserer Prompt = mehr passende Zeilen.
 */
const fakeEinstufer = (ausfallNach = Infinity): Einstufer => {
  let aufrufe = 0;
  return async ({ text }) => {
    if (++aufrufe > ausfallNach) throw new Error('Modellserver nicht erreichbar');
    const [kontext, fall] = text.includes('\n\n') ? text.split('\n\n') : ['', text];
    for (const zeile of kontext!.split('\n')) {
      const [wort, kat] = zeile.split('=');
      if (wort && kat && fall!.toLowerCase().includes(wort)) return kat;
    }
    return 'sonstiges';
  };
};

async function demo(): Promise<void> {
  // Feste UUIDs, erstes Byte von SHA-256 der ID (als Text) nachgerechnet:
  //   …0004 → 0x00 = 0, 0 % 4 = 0 → pruefung;   …0006 → 0xa8 = 168, 168 % 4 = 0 → pruefung
  //   …0001 → 0x11 = 17, 17 % 4 = 1 → beispiel; …0002 → 0xe7 = 231, 231 % 4 = 3 → beispiel
  const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  assert.equal(satzFuerId(uuid(4), 4), 'pruefung');
  assert.equal(satzFuerId(uuid(6), 4), 'pruefung');
  assert.equal(satzFuerId(uuid(1), 4), 'beispiel');
  assert.equal(satzFuerId(uuid(2), 4), 'beispiel');
  assert.equal(satzFuerId(uuid(4), null), 'beispiel'); // ohne Wert kein Prüfset
  assert.equal(satzFuerId(uuid(1), 17), 'pruefung'); // 17 % 17 = 0: anderes N, anderer Satz
  for (let i = 0; i < 50; i++) { const id = randomUUID(); assert.equal(satzFuerId(id, 4), satzFuerId(id, 4)); }
  const anteil = Array.from({ length: 4000 }, () => satzFuerId(randomUUID(), 4)).filter(s => s === 'pruefung').length / 4000;
  assert.ok(anteil > 0.2 && anteil < 0.3, `Anteil Prüfset ${anteil} statt ≈ 0,25`);

  const admin = new pg.Client();
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS demo_prompt CASCADE; CREATE SCHEMA demo_prompt');
  await admin.query('SET search_path = demo_prompt');
  await admin.query(await readFile(fileURLToPath(new URL('./prompt-kandidat-gegen-pruefset-befoerdern.sql', import.meta.url)), 'utf8'));
  const pool = new pg.Pool({ options: '-c search_path=demo_prompt' });
  try {
    const KAT = ['rechnung', 'termin', 'mahnung', 'sonstiges'];
    const PRUEF_JEDER = 4; // Demo-Wert
    // 40 Korrekturen mit festen IDs (…0100 bis …0139), damit die Demo deterministisch ist:
    // im Prüfset landen 2× rechnung, 1× termin, 2× mahnung, 4× sonstiges.
    const faelle = ['Rechnung Nr. %', 'Termin am %. Mai', 'Mahnung zu %', 'Newsletter %'];
    const kat = ['rechnung', 'termin', 'mahnung', 'sonstiges'];
    for (let i = 0; i < 40; i++) await korrigiere(pool, `mail-${i}`, faelle[i % 4]!.replace('%', String(i)), kat[i % 4]!, PRUEF_JEDER, uuid(100 + i));
    const prueflinge = (await pool.query("SELECT count(*)::int AS n FROM labels WHERE satz = 'pruefung'")).rows[0].n as number;
    assert.equal(prueflinge, 9);

    // Zweite Korrektur desselben Falls: Kategorie neu, satz und ID bleiben.
    const vorher = (await pool.query("SELECT id, satz FROM labels WHERE fall_ref = 'mail-0'")).rows[0];
    const nachher = await korrigiere(pool, 'mail-0', 'Rechnung Nr. 0', 'mahnung', PRUEF_JEDER);
    assert.deepEqual({ id: nachher.id, satz: nachher.satz }, { id: vorher.id, satz: vorher.satz });
    await korrigiere(pool, 'mail-0', 'Rechnung Nr. 0', 'rechnung', PRUEF_JEDER);

    // Trigger: satz umhängen geht nicht.
    await assert.rejects(pool.query("UPDATE labels SET satz = CASE WHEN satz = 'beispiel' THEN 'pruefung' ELSE 'beispiel' END WHERE fall_ref = 'mail-1'"),
      /ist nach dem Einfügen fest/);
    assert.ok((await beispiele(pool, 1000)).every(b => b.satz === 'beispiel'), 'Beispiele enthalten Prüfset');
    assert.equal((await beispiele(pool, 1000)).length, 40 - prueflinge);

    const status = async () => Object.fromEntries((await pool.query<{ kontext: string; status: string }>(
      'SELECT kontext, status FROM prompt_versionen')).rows.map(r => [r.kontext, r.status]));

    assert.deepEqual(await bench(pool, fakeEinstufer(), KAT), { entschieden: false, grund: 'kein_kandidat' });

    // a) Kandidat besser als die Grundlinie (keine aktive Version) → aktiv.
    await pool.query("INSERT INTO prompt_versionen (kontext, status) VALUES ('rechnung=rechnung', 'kandidat')");
    let r = await bench(pool, fakeEinstufer(), KAT);
    assert.equal(r.entschieden && r.umgeschaltet, true);
    assert.deepEqual(await status(), { 'rechnung=rechnung': 'aktiv' });

    // b) Kandidat besser als die aktive → alt abgelöst, neu aktiv.
    const v2 = 'rechnung=rechnung\ntermin=termin';
    await pool.query("INSERT INTO prompt_versionen (kontext, status) VALUES ($1, 'kandidat')", [v2]);
    r = await bench(pool, fakeEinstufer(), KAT);
    assert.ok(r.entschieden && r.umgeschaltet && r.kandidat > r.aktiv, JSON.stringify(r));
    assert.deepEqual(await status(), { 'rechnung=rechnung': 'abgeloest', [v2]: 'aktiv' });

    // c) Gleich gut (andere Formulierung, dieselben Treffer) → abgelehnt, aktiv bleibt.
    const gleich = 'termin=termin\nrechnung=rechnung';
    await pool.query("INSERT INTO prompt_versionen (kontext, status) VALUES ($1, 'kandidat')", [gleich]);
    r = await bench(pool, fakeEinstufer(), KAT);
    assert.ok(r.entschieden && !r.umgeschaltet && r.kandidat === r.aktiv, JSON.stringify(r));
    assert.equal((await status())[gleich], 'abgelehnt');
    assert.equal((await status())[v2], 'aktiv');

    // d) Schlechter (stuft Rechnungen falsch ein) → abgelehnt.
    const schlechter = 'rechnung=mahnung\ntermin=termin';
    await pool.query("INSERT INTO prompt_versionen (kontext, status) VALUES ($1, 'kandidat')", [schlechter]);
    r = await bench(pool, fakeEinstufer(), KAT);
    assert.ok(r.entschieden && !r.umgeschaltet && r.kandidat < r.aktiv, JSON.stringify(r));
    assert.equal((await status())[schlechter], 'abgelehnt');

    // e) Modellausfall mitten im Lauf → Job wirft, nichts entschieden, keine Zahlen geschrieben.
    const besser = 'rechnung=rechnung\ntermin=termin\nmahnung=mahnung';
    await pool.query("INSERT INTO prompt_versionen (kontext, status) VALUES ($1, 'kandidat')", [besser]);
    const vorAusfall = (await pool.query('SELECT id, status, treffer, geprueft_am FROM prompt_versionen ORDER BY id')).rows;
    await assert.rejects(bench(pool, fakeEinstufer(prueflinge + 1), KAT), /nicht erreichbar/);
    assert.deepEqual((await pool.query('SELECT id, status, treffer, geprueft_am FROM prompt_versionen ORDER BY id')).rows, vorAusfall);

    // Danach läuft derselbe Kandidat normal durch und gewinnt.
    r = await bench(pool, fakeEinstufer(), KAT);
    assert.ok(r.entschieden && r.umgeschaltet, JSON.stringify(r));
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM prompt_versionen WHERE status = 'aktiv'")).rows[0].n, 1);

    console.log(`demo ok: ${prueflinge} von 40 Labels im Prüfset, letzter Lauf ${JSON.stringify(r)}`);
  } finally {
    await pool.end();
    await admin.query('DROP SCHEMA IF EXISTS demo_prompt CASCADE');
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}

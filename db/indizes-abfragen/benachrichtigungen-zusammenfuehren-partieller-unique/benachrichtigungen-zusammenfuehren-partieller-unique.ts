/*
 * Benachrichtigungen serverseitig zusammenführen: Quellen-Tabelle, Upsert, Zähler aus der DB, Aufräum-Job
 *
 * Wozu:      Andere Teile der Anwendung senden Events ("chat.nachricht_gesendet", "support.antwort", ...).
 *            Ein Hörer macht daraus Benachrichtigungen für die Glocke. Zehn Nachrichten derselben
 *            Unterhaltung sollen eine ungelesene Zeile mit anzahl 10 ergeben, und ein doppelt zugestelltes
 *            Event darf nichts doppelt zählen. Die Datenbank erzwingt das (partieller Unique-Index, siehe
 *            .sql); der Code hier entscheidet nur, WER benachrichtigt wird und WORUM es geht.
 * Ablauf:    1. QUELLEN: je Event-Name eine Funktion Event-Daten → { person, bezug, daten }. Ein neues Event
 *               ist eine neue Zeile in dieser Tabelle, sonst ändert sich nichts.
 *            2. melden(): ein INSERT … ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL DO UPDATE
 *               (anzahl + 1, aktualisiert = now()) und der Ungelesen-Zähler, beides in einer Transaktion.
 *               Kein SELECT vorher: zwei Worker gleichzeitig ergeben trotzdem eine Zeile.
 *            3. alsGelesen(): gelesen = now(); das nächste Event zum selben Bezug legt eine neue Zeile an.
 *            4. alteLoeschen(): Aufräum-Job über aktualisiert (im Original täglich per Cron).
 *            Erst NACH dem Commit an den Browser melden (SSE/WebSocket), sonst lädt er eine Zeile, die es
 *            noch nicht gibt. Die Zustellung selbst ist nicht Teil dieses Snippets.
 * Herkunft:  Saos' eigener Code, myWebLib: module/benachrichtigungen/src/index.ts (QUELLEN, hoerer mit
 *            Upsert, ungelesen, Job alte-loeschen) und sql/001.sql. Vereinfacht: ohne Kernel, zod und
 *            Echtzeit; dazu anzahl und Ereignis-IDs gegen doppeltes Zählen (im Original nicht vorhanden).
 *            Browser-Gegenstück: frontend/state/benachrichtigungen-zusammenfuehren.
 * Braucht:   PostgreSQL 13+ mit dem Schema aus benachrichtigungen-zusammenfuehren-partieller-unique.sql,
 *            npm-Paket pg 8, Node 22.18+ (führt .ts direkt aus)
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=localhost PGDATABASE=ref_benachr node benachrichtigungen-zusammenfuehren-partieller-unique.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_benachr_ts; ein Import löscht nichts.
 * Geprüft:   ja, am 2026-12-17 mit SNIPPET_DEMO=1 node … (Node 26.15, pg 8.23.1, PostgreSQL 17.12 im Wegwerf-Container):
 *            ok; tsc 7.0.2 --noEmit --strict ohne Fehler; Import ohne SNIPPET_DEMO startet keine Demo
 */
import assert from 'node:assert/strict' // nur für die Demo am Dateiende
import { fileURLToPath } from 'node:url'
import pg from 'pg'

/** Wer wird benachrichtigt, worum geht es, was braucht die Glocke für Text und Link. */
export interface Ziel {
  person: string
  bezug: string
  daten: Record<string, unknown>
}

/**
 * Event-Name → Empfänger und Bezug. Der Bezug entscheidet, was zusammengeführt wird: bei Chat die
 * Unterhaltung (viele Nachrichten = eine Zeile), bei Support das Ticket. Im Original prüft je Quelle
 * ein zod-Schema die Event-Daten, bevor `an` sie liest; hier reicht der Typ.
 */
export const QUELLEN = {
  'support.antwort': (d: { ticketId: string; userId: string }): Ziel =>
    ({ person: d.userId, bezug: d.ticketId, daten: { ticketId: d.ticketId } }),
  'chat.nachricht_gesendet': (d: { unterhaltungId: string; absenderId: string; empfaengerId: string }): Ziel =>
    ({ person: d.empfaengerId, bezug: d.unterhaltungId, daten: { unterhaltungId: d.unterhaltungId, absenderId: d.absenderId } }),
  'board.antwort': (d: { beitragId: string; antwortId: string; an: string }): Ziel =>
    ({ person: d.an, bezug: d.beitragId, daten: { beitragId: d.beitragId } }),
} as const
export type Quelle = keyof typeof QUELLEN
type EventDaten<Q extends Quelle> = Parameters<(typeof QUELLEN)[Q]>[0]

export interface Benachrichtigung {
  id: string
  typ: string
  bezug: string
  daten: Record<string, unknown>
  anzahl: number
  erstellt: Date
  aktualisiert: Date
  gelesen: Date | null
}

const SPALTEN = 'id, typ, bezug, daten, anzahl, erstellt, aktualisiert, gelesen'

// Das WHERE hinter ON CONFLICT muss genau zum Prädikat des partiellen Index passen.
// Das WHERE hinter DO UPDATE verhindert doppeltes Zählen: war die Ereignis-ID schon drin, wird
// nichts geändert und RETURNING liefert keine Zeile.
const MELDEN = `
  INSERT INTO benachrichtigungen (person, typ, bezug, daten, ereignisse)
  VALUES ($1, $2, $3, $4::jsonb, ARRAY[$5::text])
  ON CONFLICT (person, typ, bezug) WHERE gelesen IS NULL
  DO UPDATE SET anzahl       = benachrichtigungen.anzahl + 1,
                daten        = EXCLUDED.daten,
                aktualisiert = now(),
                ereignisse   = (benachrichtigungen.ereignisse || EXCLUDED.ereignisse)[greatest(1, cardinality(benachrichtigungen.ereignisse) - 48):]
  WHERE NOT (benachrichtigungen.ereignisse @> EXCLUDED.ereignisse)
  RETURNING ${SPALTEN}`

async function ungelesen(c: pg.PoolClient, person: string): Promise<number> {
  const r = await c.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM benachrichtigungen WHERE person = $1 AND gelesen IS NULL', [person])
  return r.rows[0]!.n
}

async function inTx<T>(pool: pg.Pool, f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const ergebnis = await f(c)
    await c.query('COMMIT')
    return ergebnis
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/**
 * Hörer für ein Event. `ereignisId` ist die ID, mit der der Event-Bus das Event zustellt (bei
 * "mindestens einmal" kommt dieselbe ID eventuell zweimal). `benachrichtigung` ist null, wenn das
 * Ereignis schon gezählt war; `ungelesen` stimmt in jedem Fall.
 */
export async function melden<Q extends Quelle>(
  pool: pg.Pool, typ: Q, ereignisId: string, eventDaten: EventDaten<Q>,
): Promise<{ person: string; benachrichtigung: Benachrichtigung | null; ungelesen: number }> {
  const { person, bezug, daten } = (QUELLEN[typ] as (d: EventDaten<Q>) => Ziel)(eventDaten)
  return inTx(pool, async (c) => {
    const r = await c.query<Benachrichtigung>(MELDEN, [person, typ, bezug, JSON.stringify(daten), ereignisId])
    return { person, benachrichtigung: r.rows[0] ?? null, ungelesen: await ungelesen(c, person) }
  })
  // Erst der Aufrufer, nach dem Commit: an die offenen Tabs der Person melden (nicht Teil des Snippets).
}

/** Ohne ids: alle eigenen. Die Bedingung person = $1 sorgt dafür, dass fremde IDs nichts ändern. */
export async function alsGelesen(pool: pg.Pool, person: string, ids?: string[]): Promise<{ gelesen: number; ungelesen: number }> {
  return inTx(pool, async (c) => {
    const u = await c.query(
      'UPDATE benachrichtigungen SET gelesen = now() WHERE person = $1 AND gelesen IS NULL AND ($2::uuid[] IS NULL OR id = ANY ($2))',
      [person, ids ?? null])
    return { gelesen: u.rowCount ?? 0, ungelesen: await ungelesen(c, person) }
  })
}

/** Liste für die Glocke, neueste zuerst (Index benachrichtigungen_person). */
export async function liste(pool: pg.Pool, person: string, nurUngelesen = false): Promise<Benachrichtigung[]> {
  const r = await pool.query<Benachrichtigung>(
    `SELECT ${SPALTEN} FROM benachrichtigungen WHERE person = $1 AND ($2 = false OR gelesen IS NULL)
     ORDER BY aktualisiert DESC LIMIT 100`, [person, nurUngelesen])
  return r.rows
}

/**
 * Aufräum-Job (im Original täglich per Cron). Über aktualisiert, nicht erstellt: eine alte, aber
 * gerade hochgezählte Zeile bleibt. Die Aufbewahrungsfrist legt der Betreiber fest (Datenschutz),
 * deshalb ist sie ein Parameter; im Original stehen 90 Tage.
 */
export async function alteLoeschen(pool: pg.Pool, aufbewahrungTage: number): Promise<number> {
  const r = await pool.query(
    'DELETE FROM benachrichtigungen WHERE aktualisiert < now() - make_interval(days => $1)', [aufbewahrungTage])
  return r.rowCount ?? 0
}

// ---- Demo ------------------------------------------------------------------------------------
// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1. Arbeitet im eigenen Schema demo_benachr_ts
// (search_path) und löscht es am Ende wieder; die Tabellen der echten Anwendung trifft sie nie.
async function demo(): Promise<void> {
  const admin = new pg.Pool()
  await admin.query('CREATE SCHEMA demo_benachr_ts')
  const pool = new pg.Pool({ options: '-c search_path=demo_benachr_ts' })
  try {
    const { readFile } = await import('node:fs/promises')
    const schema = await readFile(new URL('./benachrichtigungen-zusammenfuehren-partieller-unique.sql', import.meta.url), 'utf8')
    await pool.query(schema)

    const anna = '00000000-0000-4000-8000-0000000000a1'
    const ben = '00000000-0000-4000-8000-0000000000b2'
    const unterhaltung = '00000000-0000-4000-8000-00000000c001'
    const nachricht = { unterhaltungId: unterhaltung, absenderId: ben, empfaengerId: anna }

    // Drei Nachrichten derselben Unterhaltung, davon eine doppelt zugestellt, gleichzeitig verarbeitet.
    await Promise.all(['e1', 'e2', 'e3', 'e2'].map((id) => melden(pool, 'chat.nachricht_gesendet', id, nachricht)))
    let zeilen = await liste(pool, anna)
    assert.equal(zeilen.length, 1)
    assert.equal(zeilen[0]!.anzahl, 3)

    const doppelt = await melden(pool, 'chat.nachricht_gesendet', 'e3', nachricht)
    assert.equal(doppelt.benachrichtigung, null)
    assert.equal(doppelt.ungelesen, 1)

    // Andere Quelle, andere Zeile; der Zähler kommt aus der DB.
    const s = await melden(pool, 'support.antwort', 's1', { ticketId: '00000000-0000-4000-8000-00000000d001', userId: anna })
    assert.equal(s.ungelesen, 2)

    // Fremde IDs ändern nichts.
    assert.equal((await alsGelesen(pool, ben, zeilen.map((z) => z.id))).gelesen, 0)
    // Gelesen, dann neue Nachricht: neue Zeile mit anzahl 1, die alte bleibt als gelesen.
    assert.deepEqual(await alsGelesen(pool, anna, [zeilen[0]!.id]), { gelesen: 1, ungelesen: 1 })
    const neu = await melden(pool, 'chat.nachricht_gesendet', 'e4', nachricht)
    assert.equal(neu.benachrichtigung?.anzahl, 1)
    assert.notEqual(neu.benachrichtigung?.id, zeilen[0]!.id)
    zeilen = await liste(pool, anna)
    assert.equal(zeilen.length, 3)
    assert.equal((await liste(pool, anna, true)).length, 2)

    // Aufräumen: die gelesene Zeile künstlich altern lassen.
    await pool.query("UPDATE benachrichtigungen SET aktualisiert = now() - interval '200 days' WHERE gelesen IS NOT NULL")
    assert.equal(await alteLoeschen(pool, 90), 1)
    assert.equal((await liste(pool, anna)).length, 2)
    console.log('ok')
  } finally {
    await admin.query('DROP SCHEMA demo_benachr_ts CASCADE')
    await pool.end()
    await admin.end()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo()
}

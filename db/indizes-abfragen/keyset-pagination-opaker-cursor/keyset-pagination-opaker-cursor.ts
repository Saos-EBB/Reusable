/*
 * Seitenweise Listen mit Keyset-Cursor (opak, base64url) statt OFFSET
 * Wozu:      Wachsende Listen (Chat, Benachrichtigungen, Suche) dürfen nie komplett in einer Antwort
 *            landen: mehrere MB JSON blockieren den Event-Loop. Die API liefert feste Seiten als
 *            { data, nextCursor }; der Client schickt nextCursor für die nächste Seite zurück.
 * Ablauf:    1. Sortierung (created_at DESC, id DESC); die id macht sie eindeutig.
 *            2. Seite holen mit LIMIT n+1. Gibt es die Zusatzzeile, existiert eine weitere Seite.
 *            3. nextCursor = base64url(JSON [zeitstempel, id]) der letzten GELIEFERTEN Zeile.
 *            4. Folgeanfrage: Cursor dekodieren und prüfen (sonst 400), dann
 *               WHERE (created_at, id) < ($t, $id).
 * Herkunft:  YourBrand: backend/src/modules/core/chat/chat.service.ts (encode/decodeMessageCursor),
 *            profile/profile.service.ts, notifications/notifications.service.ts; Begründung in
 *            backend/docs/architecture.md (Antworten von 2-3 MB blockierten den Event-Loop)
 * Braucht:   PostgreSQL 16, npm-Paket pg 8
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_keyset node keyset-pagination-opaker-cursor.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_keyset; ein Import löscht nichts.
 * Geprüft:   ja, am 2026-11-15 mit node keyset-pagination-opaker-cursor.ts (PostgreSQL 16, pg 8) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const PAGE_SIZE = 50;

/** Im Web-Framework wird daraus ein 400 Bad Request (im Original: BadRequestException). */
export class InvalidCursorError extends Error {}

// "Opak" heißt: für den Client ist der Cursor nur eine Zeichenkette zum Zurückschicken. So lässt
// sich der Inhalt später ändern (weiterer Sortierschlüssel), ohne die API zu brechen.
// base64url statt base64: ohne + / =, passt unkodiert in eine Query-String.
export function encodeCursor(t: string, id: string): string {
  return Buffer.from(JSON.stringify([t, id])).toString('base64url');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function decodeCursor(cursor: string): { t: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (Array.isArray(parsed) && parsed.length === 2) {
      const [t, id] = parsed;
      // Der Cursor kommt vom Client, ist also Nutzereingabe. Typen UND Format prüfen: sonst wirft
      // erst der Cast in PostgreSQL und aus dem Tippfehler wird ein 500. (Das Original prüfte nur
      // die Typen.)
      if (typeof t === 'string' && typeof id === 'string' && UUID.test(id) && !Number.isNaN(Date.parse(t))) {
        return { t, id };
      }
    }
  } catch {
    /* fällt unten durch */
  }
  throw new InvalidCursorError('Ungültiger Cursor');
}

interface Message {
  id: string;
  body: string;
}

export async function listMessages(
  pool: pg.Pool,
  roomId: number,
  cursor?: string,
  pageSize = PAGE_SIZE,
): Promise<{ data: Message[]; nextCursor: string | null }> {
  const params: unknown[] = [roomId, pageSize + 1];
  let after = '';
  if (cursor) {
    const c = decodeCursor(cursor);
    params.push(c.t, c.id);
    after = `AND (created_at, id) < ($3::timestamptz, $4::uuid)`;
  }
  const { rows } = await pool.query<Message & { cursor_ts: string }>(
    // created_at::text: PostgreSQL speichert Mikrosekunden, ein JS-Date nur Millisekunden. Ginge der
    // Zeitstempel als Date durch den Treiber, wäre der Cursor abgerundet und die nächste Seite
    // würde Zeilen derselben Millisekunde doppelt liefern. Als Text bleibt er exakt.
    `SELECT id, body, created_at::text AS cursor_ts FROM messages
      WHERE room_id = $1 ${after}
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    params,
  );
  const page = rows.slice(0, pageSize);
  const last = page.at(-1);
  // Die Zusatzzeile (n+1) wird nicht ausgeliefert; sie spart nur die COUNT-Abfrage.
  const nextCursor = rows.length > pageSize && last ? encodeCursor(last.cursor_ts, last.id) : null;
  return { data: page.map(({ id, body }) => ({ id, body })), nextCursor };
}

// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import der Funktionen passiert nichts.
// Die Demo arbeitet in einem eigenen Schema demo_keyset (search_path), ihre TRUNCATE-Befehle treffen
// also nie die Tabellen der echten Anwendung; am Ende wird das Schema wieder gelöscht.
async function demo(): Promise<void> {
  const admin = new pg.Pool();
  await admin.query('CREATE SCHEMA IF NOT EXISTS demo_keyset');
  const pool = new pg.Pool({ options: '-c search_path=demo_keyset' }); // PGHOST/PGDATABASE/PGUSER aus der Umgebung
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room_id integer NOT NULL,
        body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      -- Filter + Sortierung + Cursor in einem Index
      CREATE INDEX IF NOT EXISTS idx_messages_room_feed ON messages (room_id, created_at DESC, id DESC);
      TRUNCATE messages;
      -- 230 Nachrichten; je 10 mit identischem Zeitstempel, im Abstand von Mikrosekunden
      INSERT INTO messages (room_id, body, created_at)
      SELECT 1, 'msg ' || g, timestamptz '2026-01-01' + (g / 10) * interval '1 microsecond'
      FROM generate_series(1, 230) g;
    `);

    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await listMessages(pool, 1, cursor);
      for (const m of page.data) {
        assert.ok(!seen.has(m.id), 'keine Zeile doppelt');
        seen.add(m.id);
      }
      pages++;
      // Während des Blätterns kommt Neues dazu: Keyset-Seiten verschieben sich dadurch nicht.
      await pool.query(`INSERT INTO messages (room_id, body) VALUES (1, 'neu')`);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(seen.size, 230);
    assert.equal(pages, 5); // 4 volle Seiten à 50 und eine mit 30

    // Kaputte Cursor ergeben einen klaren Eingabefehler, keinen Datenbankfehler.
    for (const bad of ['', 'kein-base64!', encodeCursor('gestern', 'x'), Buffer.from('[1,2]').toString('base64url')]) {
      assert.throws(() => decodeCursor(bad), InvalidCursorError);
    }
    const roundTrip = decodeCursor(encodeCursor('2026-01-01 00:00:00.000012+00', '00000000-0000-4000-8000-000000000001'));
    assert.equal(roundTrip.t, '2026-01-01 00:00:00.000012+00');
    console.log('ok');
  } finally {
    await pool.query('DROP SCHEMA demo_keyset CASCADE');
    await pool.end();
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}

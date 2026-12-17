/*
 * Lese-Kopie fremder Moduldaten per Event statt Fremdschlüssel oder Port: die Hörer eines Moduls
 * Wozu:      Ein Modul (Brett, Chat, Matching) braucht Anzeigename und Bild aus "profil" und muss wissen, wen
 *            "moderation" gesperrt hat. Es importiert dafür nichts aus diesen Modulen, ruft keinen Port auf und
 *            setzt keinen Fremdschlüssel in deren Schema. Es hört auf deren Events und hält eine eigene Kopie.
 *            Lesen ist dann ein lokaler JOIN; fällt das Profil-Modul aus, läuft das Brett weiter.
 * Ablauf:    1. Jedes lesende Modul hat eigene Tabellen personen und sperren (lese-kopie-per-event-statt-
 *               fremdschluessel.sql) in seinem Schema.
 *            2. spiegelHoerer() liefert die Hörer: profil.geaendert -> Upsert (bei 'privat' Zeile löschen),
 *               moderation.gesperrt -> Upsert mit bis, moderation.entsperrt -> Delete,
 *               konto.geloescht -> eigene Daten und alle Kopien in einer Transaktion löschen.
 *            3. Alle Hörer sind idempotent (Upsert oder Delete): eine doppelte Zustellung ändert nichts.
 *            4. Lesen: LEFT JOIN auf die Kopie (fehlt sie, zeigt das Modul "Unbekannt"), Sperre per GESPERRT,
 *               das bis selbst prüft (läuft eine Sperre ab, kommt kein Event).
 * Herkunft:  Saos' eigener Code, myWebLib: module/chat/src/index.ts und module/chat/sql/001.sql (personen,
 *            sperren, bilder; Hörer unter events.hoert), module/board/src/index.ts (autoren, Hörer
 *            profil.geaendert, AKTIV_GESPERRT), module/matching/src/index.ts (kandidaten, GESPERRT_SQL),
 *            module/profil/src/index.ts (sendet profil.geaendert); Idee aus Saos' S4-Skelett (Vorlage "kiez").
 *            Abweichung: dort bleibt ein 'privat'-Profil in der Kopie und jede Abfrage filtert
 *            sichtbarkeit <> 'privat'; hier wird die Kopie gelöscht (weniger Personendaten, siehe .md).
 *            Im Original prüft zod die Payloads und ein Postgres-Outbox-Verteiler (pg-boss) stellt zu; hier
 *            reicht eine kleine Prüfung und ein In-Memory-Bus.
 * Braucht:   Node 22.6+ (Typ-Stripping; ab 23.6 ohne Flag), PostgreSQL 13+, npm-Paket pg 8
 * Starten:   Test daneben: lese-kopie-per-event-statt-fremdschluessel.test.ts (dort Starten)
 * Geprüft:   ja, am 2026-12-17 über den Test daneben (siehe dessen Kopf)
 */
import pg from 'pg';

// ===================== Events (Typ-Tabelle wie im Snippet typisierter-event-bus-zwischen-modulen) =====================
export type Sichtbarkeit = 'oeffentlich' | 'angemeldet' | 'privat';
export type Events = {
  'profil.geaendert': { id: string; anzeigename: string; bildMedienId: string | null; sichtbarkeit: Sichtbarkeit };
  'moderation.gesperrt': { id: string; bis: string | null }; // bis als ISO-Zeit mit Offset, null = unbefristet
  'moderation.entsperrt': { id: string };
  'konto.geloescht': { id: string };
};
export type Hoerer = { [K in keyof Events]?: (daten: Events[K]) => Promise<void> };

/**
 * Nur für Demo und Test: stellt synchron an alle Hörer zu, auf Wunsch mehrfach (mal: 2), wie es eine Zustellung
 * "mindestens einmal" tun kann. Ein echter Bus schreibt in eine Outbox in der Transaktion des Senders und stellt
 * je Hörer über eine Queue zu (Snippet queue-und-cron-in-postgres-pg-boss); hier geht es nur um die Hörer.
 */
export class InMemoryBus {
  readonly #hoerer: Array<{ modul: string; h: Hoerer }> = [];

  hoeren(modul: string, h: Hoerer): void {
    this.#hoerer.push({ modul, h });
  }

  async senden<K extends keyof Events>(name: K, daten: Events[K], { mal = 1 } = {}): Promise<void> {
    for (let i = 0; i < mal; i++) {
      for (const { h } of this.#hoerer) await h[name]?.(daten);
    }
  }
}

// ===================== Prüfen: Daten aus einem fremden Modul sind Eingaben =====================
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(v: unknown): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw new TypeError(`keine uuid: ${String(v)}`);
  return v;
}

// ===================== Hörer eines Moduls =====================
/** Aktive Sperre: unbefristet oder bis in der Zukunft. Steht in jeder Abfrage, die Gesperrte ausschließt. */
export const GESPERRT = (spalte: string) =>
  `EXISTS (SELECT 1 FROM sperren s WHERE s.user_id = ${spalte} AND (s.bis IS NULL OR s.bis > now()))`;

/**
 * Hörer für ein Modul. pool zeigt auf das Schema dieses Moduls (eigene DB-Rolle, search_path); jedes Modul ruft
 * das mit seinem eigenen Pool auf und hält damit seine eigene Kopie.
 */
export function spiegelHoerer(pool: pg.Pool): Hoerer {
  return {
    'profil.geaendert': async (p) => {
      if (p.sichtbarkeit === 'privat') {
        // Privat: dieses Modul darf die Person nicht mehr zeigen, also braucht es auch ihren Namen nicht mehr.
        await pool.query('DELETE FROM personen WHERE user_id = $1', [id(p.id)]);
        return;
      }
      if (p.sichtbarkeit !== 'oeffentlich' && p.sichtbarkeit !== 'angemeldet') throw new TypeError('sichtbarkeit');
      // Upsert: zweimal zugestellt ergibt denselben Zustand. Immer alle Felder überschreiben, nie "nur geänderte".
      await pool.query(
        `INSERT INTO personen (user_id, anzeigename, bild_medien_id, sichtbarkeit) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE SET anzeigename = EXCLUDED.anzeigename, bild_medien_id = EXCLUDED.bild_medien_id,
           sichtbarkeit = EXCLUDED.sichtbarkeit, kopiert = now()`,
        [id(p.id), String(p.anzeigename), p.bildMedienId === null ? null : id(p.bildMedienId), p.sichtbarkeit],
      );
    },
    'moderation.gesperrt': async (s) => {
      const bis = s.bis === null ? null : new Date(s.bis);
      if (bis !== null && Number.isNaN(bis.getTime())) throw new TypeError('bis');
      await pool.query(
        'INSERT INTO sperren (user_id, bis) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET bis = EXCLUDED.bis',
        [id(s.id), bis],
      );
    },
    'moderation.entsperrt': async (s) => {
      await pool.query('DELETE FROM sperren WHERE user_id = $1', [id(s.id)]);
    },
    'konto.geloescht': async (k) => {
      const uid = id(k.id);
      // Eigene Daten und alle Kopien zusammen: entweder ist die Person in diesem Modul ganz weg oder gar nicht
      // (dann stellt die Queue erneut zu). Delete auf nichts ist kein Fehler, also auch das idempotent.
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('DELETE FROM beitraege WHERE user_id = $1', [uid]);
        await c.query('DELETE FROM personen WHERE user_id = $1', [uid]);
        await c.query('DELETE FROM sperren WHERE user_id = $1', [uid]);
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK');
        throw err;
      } finally {
        c.release();
      }
    },
  };
}

// ===================== Lesen: nur lokale Tabellen =====================
export async function istGesperrt(pool: pg.Pool, userId: string): Promise<boolean> {
  const { rows } = await pool.query<{ g: boolean }>(`SELECT ${GESPERRT('$1::uuid')} AS g`, [id(userId)]);
  return rows[0]!.g;
}

/** Nur Nicht-Gesperrte dürfen schreiben; das Modul fragt dafür nicht bei moderation nach. */
export async function beitragSchreiben(pool: pg.Pool, userId: string, text: string): Promise<void> {
  const { rowCount } = await pool.query(
    `INSERT INTO beitraege (user_id, text) SELECT $1::uuid, $2 WHERE NOT ${GESPERRT('$1::uuid')}`,
    [id(userId), text],
  );
  if (rowCount !== 1) throw new Error('gesperrt');
}

/** LEFT JOIN: fehlt die Kopie (privat, noch nicht zugestellt), steht autor auf null und die Oberfläche zeigt "Unbekannt". */
export async function beitraegeMitAutor(pool: pg.Pool): Promise<Array<{ text: string; autor: string | null }>> {
  const { rows } = await pool.query<{ text: string; autor: string | null }>(
    `SELECT b.text, p.anzeigename AS autor FROM beitraege b LEFT JOIN personen p ON p.user_id = b.user_id
      ORDER BY b.erstellt, b.id`,
  );
  return rows;
}

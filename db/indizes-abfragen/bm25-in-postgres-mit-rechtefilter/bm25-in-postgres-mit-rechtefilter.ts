/*
 * BM25 direkt in Postgres: Terme-Tabelle, Rechte-Filter vor dem Ranking, Trigramm-Rückfall, Neuaufbau per Startzeit-Sweep
 * Wozu:      Volltextsuche über die Inhalte mehrerer Module (Seiten, Aushänge, Produkte) ohne Elasticsearch,
 *            ohne Vektor-DB und ohne zweiten Datenbestand: der Index liegt in derselben Postgres-Datenbank, die
 *            Rangfolge ist BM25 in einer SQL-Abfrage. Wer etwas nicht sehen darf, findet es auch nicht, und
 *            ein Tippfehler ("kafeemaschine") findet trotzdem etwas.
 * Ablauf:    1. indexiere(): Eintrag upserten, Wortstämme mit Häufigkeit (Titel doppelt) und gewichtete Länge
 *               dazu, alte Terme vorher weg. Eine Transaktion des Aufrufers.
 *            2. suche(): CTE "sichtbar" filtert ZUERST nach Rechten (öffentlich / Recht des Nutzers / eigener
 *               privater Eintrag); BM25 läuft nur über diese Zeilen. N, avgdl und df kommen aus dem ganzen Index.
 *            3. Kandidaten: Term-Treffer ODER Teilwort (ILIKE, %, _ und \ escapt) ODER ähnliches Wort
 *               (q <% such_text, pg_trgm). Reihenfolge: BM25, dann word_similarity, dann neuester zuerst.
 *            4. abgleichen(): Hörer auf "Quelle X hat sich geändert". Das Event ist nur der Auslöser; der Hörer
 *               fragt die Quelle nach dem aktuellen Stand und schreibt oder entfernt. Reihenfolge und doppelte
 *               Zustellung der Events sind damit egal.
 *            5. neuaufbau(): Startzeit per clock_timestamp() aus der DB merken, jede Quelle seitenweise per
 *               Cursor lesen und je Seite in einer Transaktion upserten, erst danach die Einträge der Quelle
 *               mit aktualisiert < Start löschen. Bricht das Lesen ab, wird nichts gelöscht.
 * Herkunft:  myWebLib (Saos' eigener Code) @ba2e9a5: module/suche/src/index.ts (indexiere, entferne,
 *            abgleichen, neuaufbau, Such-SQL der Route GET /api/suche), module/suche/src/tokens.ts,
 *            module/suche/sql/001.sql + 002.sql, module/suche/AGENTS.md
 * Braucht:   PostgreSQL mit pg_trgm (geprüft mit 16), npm-Paket pg 8, Node ab 22.18 (führt .ts direkt aus)
 * Starten:   Schema: bm25-in-postgres-mit-rechtefilter.sql. Prüfung: bm25-in-postgres-mit-rechtefilter.test.ts
 *            npm i pg && SNIPPET_DEMO=1 PGHOST=127.0.0.1 PGPORT=55413 PGUSER=postgres PGPASSWORD=… PGDATABASE=postgres \
 *              node --test bm25-in-postgres-mit-rechtefilter.test.ts
 *            Der Test läuft nur mit SNIPPET_DEMO=1, im Schema demo_bm25, und löscht das Schema am Ende wieder.
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (Node 26.15, pg 8.23.1, PostgreSQL 16.16 in postgres:16-alpine)
 *            und tsc 7.0 --noEmit --strict --module nodenext --allowImportingTsExtensions (beide .ts). Mutationen
 *            (Besitzer-Bedingung weg, Löschen vor dem Lesen, ohne aktualisiert < Start, ohne LIKE-Escape) lassen
 *            je einen Test scheitern. Ohne SNIPPET_DEMO=1: alle 8 Tests übersprungen.
 *
 * Verwandt:  Wörter bilden (Umlaute, camelCase, Stoppwörter de+en, Stemming): llm/suche-rag/bm25-suche-deutsch-englisch
 *            (myWebLib hat tokens.ts daraus abgeleitet). Hier steht absichtlich nur eine einfache Tokenfunktion.
 *            Trigramm-Index und ILIKE-Escape: db/indizes-abfragen/partielle-indizes-und-trigram-suche
 *            Embeddings (hybride Suche) gehören in ein eigenes Snippet, hier bewusst nicht gebaut.
 *
 * Fallstricke:
 * - Rechte-Filter vor dem Ranking, nicht danach: wer erst die Top 20 holt und dann filtert, bekommt leere
 *   Seiten, sobald viele unsichtbare Einträge besser passen; und LIMIT/OFFSET verraten, dass es sie gibt.
 * - Privat heißt "besitzer gesetzt": dann reicht das Recht allein nicht (zweite Bedingung in "sichtbar"),
 *   sonst fände jeder mit board.lesen auch die privaten Entwürfe anderer.
 * - N, avgdl, df zählen den ganzen Index (billiger, eine Statistik für alle). Es fließt kein Inhalt ab, aber
 *   die Reihenfolge zweier sichtbarer Treffer hängt minimal an unsichtbaren Einträgen. Wer das nicht will,
 *   rechnet stat und df über "sichtbar" (teurer, je Nutzer andere Zahlen).
 * - ILIKE mit Nutzertext: %, _ und \ escapen, sonst findet "%" alles. Der Trigramm-Index hilft erst ab 3 Zeichen.
 * - <% nutzt pg_trgm.word_similarity_threshold (Standard 0.6). Das ist ein technischer Wert; ändern per
 *   SET pg_trgm.word_similarity_threshold, nicht im Code verstecken.
 * - Neuaufbau: Start und aktualisiert kommen beide von der Uhr der DATENBANK (clock_timestamp/now), nie von der
 *   App-Uhr; sonst löscht eine nachgehende App-Uhr frisch Geschriebenes. clock_timestamp() statt now(), weil now()
 *   der Start der Transaktion ist. Start als Text weiterreichen: ein JS-Date kennt nur Millisekunden.
 * - Neuaufbau: das Löschen erst NACH dem vollständigen Lesen. Löschen vorab ("TRUNCATE, dann füllen") macht die
 *   Suche während des Laufs leer und bei einem Abbruch dauerhaft lückenhaft.
 * - Einträge der Quelle sind fremde Daten: vor dem Schreiben prüfen (Pfad relativ, Sichtbarkeit gültig);
 *   ungültige überspringen, im Log nur Modul und Anzahl, keinen Inhalt.
 */
import type pg from 'pg';

export const K1 = 1.4; // BM25-Standardwerte (Literatur, Lucene/Elasticsearch: 1.2 und 0.75), technische Werte
export const B = 0.75;

export interface Eintrag {
  modul: string;
  refId: string;
  titel: string;
  text: string;
  pfad: string;
  sichtbarkeit: string; // 'oeffentlich' oder ein Recht '<modul>.<aktion>'
  besitzer: string | null; // uuid; gesetzt = privat
}
export type QuellEintrag = Omit<Eintrag, 'modul'>;

/** Port einer Quelle (wie der Port `suchindex` in myWebLib): mit id 0 oder 1 Eintrag, ohne id alle, seitenweise. */
export type Quelle = (ein: { id?: string; nach?: string }) => Promise<{ eintraege: unknown[]; weiter: string | null }>;

export interface Nutzer {
  id: string | null; // null = Gast
  rechte: string[];
}

export interface Treffer {
  modul: string;
  id: string;
  titel: string;
  pfad: string;
}

// ---- Wörter -----------------------------------------------------------------------------------------------
// Absichtlich einfach (klein, Umlaute falten, Stoppwörter, Wörter ab 2 Zeichen). Für deutsch/englische Texte mit
// Stemming und camelCase die Regeln aus llm/suche-rag/bm25-suche-deutsch-englisch übernehmen. Wichtig ist nur:
// Index und Anfrage benutzen DIESELBE Funktion, sonst treffen sich die Wörter nie.
const STOPP = new Set('der die das und oder ein eine einen mit von zu im in ist fuer the a an and or of to is for'.split(' '));
const FALTUNG: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

export function tokens(text: string): string[] {
  const klein = text.toLowerCase().replace(/[äöüß]/g, (z) => FALTUNG[z]!);
  return (klein.match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1 && !STOPP.has(w));
}

/** Häufigkeit je Wort, Titel zählt doppelt; laenge = gewichtete Wortzahl (für die Längennormierung). */
export function gewichte(titel: string, text: string): { terme: Map<string, number>; laenge: number } {
  const terme = new Map<string, number>();
  let laenge = 0;
  for (const [s, g] of [[titel, 2], [text, 1]] as const) {
    for (const t of tokens(s)) {
      terme.set(t, (terme.get(t) ?? 0) + g);
      laenge += g;
    }
  }
  return { terme, laenge };
}

// ---- Schreiben --------------------------------------------------------------------------------------------
/** Legt einen Eintrag samt Termen an oder ersetzt ihn (idempotent). Läuft in der Transaktion des Aufrufers. */
export async function indexiere(c: pg.ClientBase, e: Eintrag): Promise<void> {
  const { terme, laenge } = gewichte(e.titel, e.text);
  await c.query(
    `INSERT INTO eintraege (modul, ref_id, titel, text, pfad, sichtbarkeit, besitzer, laenge)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (modul, ref_id) DO UPDATE SET titel = EXCLUDED.titel, text = EXCLUDED.text, pfad = EXCLUDED.pfad,
       sichtbarkeit = EXCLUDED.sichtbarkeit, besitzer = EXCLUDED.besitzer, laenge = EXCLUDED.laenge, aktualisiert = now()`,
    [e.modul, e.refId, e.titel, e.text, e.pfad, e.sichtbarkeit, e.besitzer, laenge],
  );
  // Ersetzen statt Mergen: Wörter, die nicht mehr im Text stehen, dürfen nicht mehr treffen.
  await c.query('DELETE FROM terme WHERE modul = $1 AND ref_id = $2', [e.modul, e.refId]);
  if (terme.size) {
    // Ein INSERT für alle Terme (unnest), nicht eine Abfrage je Wort.
    await c.query(
      `INSERT INTO terme (modul, ref_id, term, anzahl)
       SELECT $1, $2, t, a FROM unnest($3::text[], $4::int[]) AS u(t, a) WHERE length(t) <= 100`,
      [e.modul, e.refId, [...terme.keys()], [...terme.values()]],
    );
  }
}

/** Entfernt den Eintrag; die Terme gehen per ON DELETE CASCADE mit. */
export async function entferne(c: pg.ClientBase, modul: string, refId: string): Promise<void> {
  await c.query('DELETE FROM eintraege WHERE modul = $1 AND ref_id = $2', [modul, refId]);
}

export async function tx<T>(pool: pg.Pool, f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await f(c);
    await c.query('COMMIT');
    return r;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}

const MODUL = /^[a-z][a-z0-9-]{1,30}$/;
const RECHT = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Einträge einer Quelle sind fremde Daten: nur gültige durchlassen (im Projekt: zod-Schema). */
export function gueltig(modul: string, roh: unknown[], log: (m: string, d: object) => void = () => {}): Eintrag[] {
  const ok: Eintrag[] = [];
  for (const r of roh) {
    const e = r as Partial<QuellEintrag> | null;
    if (
      e && typeof e.refId === 'string' && e.refId.length >= 1 && e.refId.length <= 200 &&
      typeof e.titel === 'string' && e.titel.length <= 500 &&
      (e.text === undefined || (typeof e.text === 'string' && e.text.length <= 100_000)) &&
      typeof e.pfad === 'string' && /^\/[^/]/.test(e.pfad) &&
      typeof e.sichtbarkeit === 'string' && (e.sichtbarkeit === 'oeffentlich' || RECHT.test(e.sichtbarkeit)) &&
      (e.besitzer == null || (typeof e.besitzer === 'string' && UUID.test(e.besitzer)))
    ) {
      ok.push({ modul, refId: e.refId, titel: e.titel, text: e.text ?? '', pfad: e.pfad, sichtbarkeit: e.sichtbarkeit, besitzer: e.besitzer ?? null });
    }
  }
  // Nur Modul und Anzahl ins Log: der Inhalt kann personenbezogen sein.
  if (ok.length < roh.length) log('ungültige Einträge der Quelle übersprungen', { modul, verworfen: roh.length - ok.length });
  return ok;
}

// ---- Event-Hörer und Neuaufbau ----------------------------------------------------------------------------
/** Hörer auf "<modul>: id hat sich geändert". Liest den aktuellen Stand nach; das Event trägt keine Daten. */
export async function abgleichen(pool: pg.Pool, modul: string, quelle: Quelle, id: string): Promise<void> {
  const r = await quelle({ id });
  const eintraege = gueltig(modul, r.eintraege).filter((e) => e.refId === id);
  await tx(pool, async (c) => {
    if (eintraege.length === 0) await entferne(c, modul, id); // gelöscht oder nicht mehr sichtbar
    for (const e of eintraege) await indexiere(c, e);
  });
}

/**
 * Baut den Index aus den Quellen neu auf, ohne ihn zwischendurch zu leeren. Im Projekt als Job mit
 * Singleton-Policy (nie zwei gleichzeitig), ausgelöst per Admin-Route; kein Cron (der Zeitpunkt wäre ein Saos-Wert).
 */
export async function neuaufbau(pool: pg.Pool, quellen: Map<string, Quelle>): Promise<void> {
  for (const modul of quellen.keys()) if (!MODUL.test(modul)) throw new Error(`ungültiger Modulname: ${modul}`);
  // Uhr der Datenbank, als Text (Mikrosekunden bleiben erhalten).
  const start = (await pool.query<{ t: string }>('SELECT clock_timestamp()::text AS t')).rows[0]!.t;
  for (const [modul, quelle] of quellen) {
    let nach: string | undefined;
    do {
      const r = await quelle(nach === undefined ? {} : { nach });
      const seite = gueltig(modul, r.eintraege);
      // Eine Transaktion je Seite: kurze Sperren, und was geschrieben ist, bleibt bei einem späteren Abbruch.
      await tx(pool, async (c) => { for (const e of seite) await indexiere(c, e); });
      nach = r.weiter ?? undefined;
    } while (nach !== undefined);
    // Erst nach dem vollständigen Lesen. Wirft die Quelle vorher, kommt diese Zeile nie: nichts wird gelöscht.
    // Was während des Laufs per abgleichen() geschrieben wurde, ist jünger als start und bleibt.
    await pool.query('DELETE FROM eintraege WHERE modul = $1 AND aktualisiert < $2::timestamptz', [modul, start]);
  }
  // Module, die keine Quelle (mehr) sind: ihre Einträge weg.
  await pool.query('DELETE FROM eintraege WHERE modul <> ALL($1::text[])', [[...quellen.keys()]]);
}

// ---- Suchen -----------------------------------------------------------------------------------------------
/** LIKE-Muster aus Nutzertext: %, _ und \ sind Zeichen, keine Platzhalter. */
export const likeMuster = (s: string) => `%${s.replace(/[\\%_]/g, (z) => '\\' + z)}%`;

export async function suche(db: pg.Pool | pg.ClientBase, eingabe: string, nutzer: Nutzer, limit = 20): Promise<Treffer[]> {
  const q = eingabe.trim().toLowerCase();
  // Grenzen wie in der Route (q 2 bis 100 Zeichen, limit 1 bis 50): kurze Muster sind teuer und treffen alles.
  if (q.length < 2 || q.length > 100) throw new RangeError('q: 2 bis 100 Zeichen');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new RangeError('limit: 1 bis 50');
  const qt = [...new Set(tokens(q))]; // leer bei nur Stoppwörtern: dann bleiben ILIKE und Ähnlichkeit
  const { rows } = await db.query<{ modul: string; ref_id: string; titel: string; pfad: string }>(
    `WITH sichtbar AS (
       -- 1) Rechte zuerst. Öffentlich; mit Recht; oder eigener Eintrag. Zweite Zeile: privat (besitzer gesetzt)
       --    und nicht öffentlich sieht nur der Besitzer, auch wer das Recht hat.
       SELECT * FROM eintraege
        WHERE (sichtbarkeit = 'oeffentlich' OR sichtbarkeit = ANY($2::text[]) OR (besitzer IS NOT NULL AND besitzer = $3::uuid))
          AND (sichtbarkeit = 'oeffentlich' OR besitzer IS NULL OR besitzer = $3::uuid)
     ), stat AS (
       -- 2) N und mittlere Länge über den ganzen Index; GREATEST, damit ein Index aus lauter laenge 0 nicht durch 0 teilt
       SELECT count(*)::float8 AS n, GREATEST(avg(laenge), 1)::float8 AS avgdl FROM eintraege
     ), df AS (
       SELECT term, count(*)::float8 AS df FROM terme WHERE term = ANY($6::text[]) GROUP BY term
     ), bm AS (
       -- 3) BM25: Summe über die Anfrage-Terme von idf * tf-Sättigung mit Längennormierung.
       --    idf = ln(1 + (N - df + 0.5) / (df + 0.5)) bleibt positiv, auch für Wörter in fast allen Einträgen.
       SELECT t.modul, t.ref_id,
              sum(ln(1 + (stat.n - df.df + 0.5) / (df.df + 0.5)) * (t.anzahl * ($7::float8 + 1))
                  / (t.anzahl + $7::float8 * (1 - $8::float8 + $8::float8 * e.laenge / stat.avgdl))) AS bm25
         FROM terme t
         JOIN df ON df.term = t.term
         JOIN sichtbar e ON e.modul = t.modul AND e.ref_id = t.ref_id
         CROSS JOIN stat
        WHERE t.term = ANY($6::text[])
        GROUP BY t.modul, t.ref_id
     )
     -- 4) Kandidaten: Term-Treffer, Teilwort, oder ähnliches Wort (Tippfehler). Alles nur aus "sichtbar".
     SELECT e.modul, e.ref_id, e.titel, e.pfad
       FROM sichtbar e LEFT JOIN bm ON bm.modul = e.modul AND bm.ref_id = e.ref_id
      WHERE bm.bm25 IS NOT NULL OR e.such_text ILIKE $4 OR $1 <% e.such_text
      ORDER BY COALESCE(bm.bm25, 0) DESC, word_similarity($1, e.such_text) DESC, e.aktualisiert DESC
      LIMIT $5`,
    [q, nutzer.rechte, nutzer.id, likeMuster(q), limit, qt, K1, B],
  );
  return rows.map((r) => ({ modul: r.modul, id: r.ref_id, titel: r.titel, pfad: r.pfad }));
}

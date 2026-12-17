/*
 * Sichtbarkeitsstufen (öffentlich/angemeldet/privat) mit Ablauf und Sperre als ein SQL-Prädikat; 404 ohne Existenz-Orakel
 * Wozu:      Einträge (Aushänge, Beiträge, Profile) haben eine Stufe: 'oeffentlich' sehen alle, 'angemeldet' nur
 *            Angemeldete, 'privat' nur der Autor. Dazu laufen sie ab und gesperrte Autoren sollen verschwinden.
 *            Prüft man das an mehreren Stellen getrennt (Liste filtert im SQL, Detail prüft in JS, Antworten
 *            nochmal anders), laufen die Regeln auseinander: ein abgelaufener Eintrag fehlt in der Liste, ist
 *            per Direktlink aber noch da. Und antwortet das Detail auf "gibt es, darfst du nicht" mit 403, auf
 *            "gibt es nicht" mit 404 und auf eine kaputte ID mit 400/500, kann jeder durch Abtasten von IDs
 *            herausfinden, welche privaten Einträge existieren (Existenz-Orakel).
 * Ablauf:    1. EIN WHERE-Fragment `sichtbar()` für Liste UND Detail, Betrachter als Parameter (NULL = Gast):
 *               abgelaufen ist für alle weg (auch für den Autor), Gäste sehen nur 'oeffentlich', Angemeldete
 *               dazu 'angemeldet', der Autor seine eigenen in jeder Stufe; Einträge aktiv gesperrter Autoren
 *               sieht nur der Autor selbst (er merkt die Sperre nicht an verschwundenen Einträgen).
 *            2. Detail: ID zuerst gegen eine UUID-Regex prüfen. Kaputt → dieselbe 404 wie "nicht gefunden",
 *               ohne DB-Aufruf (sonst wirft Postgres 22P02 und die Antwort wird 400 oder 500).
 *            3. Detail-Abfrage = `WHERE e.id = $2 AND <sichtbar>`. Unsichtbar und unbekannt liefern beide 0
 *               Zeilen, also dieselbe 404 mit festem Text. Kein 403 für "gibt es, aber nicht für dich".
 *            4. Den Autor nach SEINER Profilstufe zeigen, unabhängig von der Stufe des Eintrags: autor() gibt
 *               Name und Bild nur frei, wenn der Betrachter das Profil sehen dürfte. Gäste bekommen nie die
 *               Autor-ID (sonst ließen sich Einträge einer Person über Gäste-Abrufe zusammenführen).
 * Herkunft:  myWebLib (Saos' eigener Code, Idee aus seinem S4-Skelett Kiez): module/board/src/index.ts
 *            (SICHTBAR, AKTIV_GESPERRT, autor(), sichtbar(), idPruefen), module/profil/src/index.ts
 *            (GET /api/profil/:id, darfSehen, SICHTBARKEIT), module/chat/AGENTS.md ("ungültige ID, fremde und
 *            unbekannte Unterhaltung sehen gleich aus = 404"). Im Board kennt ein Beitrag nur zwei Stufen,
 *            'privat' ist hier aus der Profilstufe übernommen.
 * Braucht:   Node 22.18+ (Typen werden beim Start entfernt), PostgreSQL 13+ (gen_random_uuid), npm-Paket pg 8
 *            nur für den Test. Tabellen: sichtbarkeit-stufen-ohne-existenz-orakel.sql
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=127.0.0.1 PGPORT=55414 PGUSER=postgres PGPASSWORD=wegwerf \
 *              node --test sichtbarkeit-stufen-ohne-existenz-orakel.test.ts
 *            Ohne SNIPPET_DEMO=1 laufen nur die reinen Tests von autor() und idPruefen(). Mit SNIPPET_DEMO=1
 *            arbeitet der Test nur im Schema demo_sichtbarkeit und löscht es am Ende; nur gegen eine Wegwerf-DB.
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (Node 26.15, PostgreSQL 17.12 im Wegwerf-Container
 *            postgres:17-alpine, pg 8.x): 12 Tests grün, darunter die Matrix Betrachter (Gast/angemeldet/Autor) ×
 *            Stufe × abgelaufen × gesperrt (36 Zellen, Liste und Detail), 404-Gleichheit und autor()-Matrix.
 *            Gegenprobe: ohne Sperr-, Ablauf- bzw. Gast-Bedingung im Prädikat schlagen 2, 2 bzw. 1 Test fehl.
 *            Dazu tsc 5.9 --noEmit --strict.
 *
 * Grenzen:
 * - Die Laufzeit unterscheidet sich: kaputte ID antwortet ohne DB-Aufruf schneller. Das verrät nichts, denn
 *   eine kaputte ID kann es nie geben. Unsichtbar und unbekannt laufen durch dieselbe Abfrage.
 * - Unteraufzählungen (Antworten unter einem Eintrag) brauchen dieselbe Sperr-Bedingung für IHRE Autoren,
 *   sonst tauchen Gesperrte dort wieder auf (im Original: Antworten mit `x.user_id = $1 OR NOT AKTIV_GESPERRT`).
 * - Schreibrouten (antworten, melden) holen den Eintrag ebenfalls über detailZeile(): wer ihn nicht sehen darf,
 *   bekommt auch dort 404 und kein 403.
 * - Zählt man Einträge (z. B. "12 Aushänge von Anna"), gehört das Prädikat auch in den count(*).
 * - Verwandt: db/postgis-suche/suche-ohne-privatsphaere-orakel (Filter verraten versteckte Felder),
 *   backend/auth/passwort-reset-ohne-konto-enumeration (gleiche Antwort, ob Konto existiert oder nicht).
 * - Nicht gebaut: Moderation (Sperren setzen, Einträge entfernen), Frontend.
 */

export const STUFEN = ['oeffentlich', 'angemeldet', 'privat'] as const;
export type Stufe = (typeof STUFEN)[number];
/** Konto-ID des Betrachters oder null für Gäste. */
export type Betrachter = string | null;

/** Schmale DB-Schnittstelle: passt auf pg.Pool und pg.PoolClient. */
export interface Db {
  query(text: string, values: unknown[]): Promise<{ rows: any[] }>;
}

// ---- 1) Das Prädikat -------------------------------------------------------------------------------------
// Alias und Platzhalter sind feste Werte aus dem Code, nie Nutzereingabe.
const aktivGesperrt = (userSpalte: string) =>
  `EXISTS (SELECT 1 FROM sperren s WHERE s.user_id = ${userSpalte} AND (s.bis IS NULL OR s.bis > now()))`;

/**
 * WHERE-Fragment: ist Eintrag `e` für den Betrachter `b` sichtbar? `b` ist ein uuid-Platzhalter, NULL = Gast.
 * `e.user_id = NULL` ergibt NULL (nicht true), darum sieht ein Gast nie "eigene" Einträge.
 */
export const sichtbar = (e = 'e', b = '$1') => `${e}.laeuft_ab > now()
  AND (${e}.sichtbarkeit = 'oeffentlich'
       OR (${e}.sichtbarkeit = 'angemeldet' AND ${b}::uuid IS NOT NULL)
       OR ${e}.user_id = ${b}::uuid)
  AND (${e}.user_id = ${b}::uuid OR NOT ${aktivGesperrt(`${e}.user_id`)})`;

const EINTRAG = `SELECT e.id, e.user_id, e.titel, e.sichtbarkeit, e.laeuft_ab, e.erstellt,
    a.anzeigename, a.bild_id, a.sichtbarkeit AS a_sicht
  FROM eintraege e LEFT JOIN autoren a ON a.user_id = e.user_id`;

// ---- 2) Autor nach seiner Profilstufe ---------------------------------------------------------------------
export interface Autorzeile { user_id: string; anzeigename: string | null; bild_id: string | null; a_sicht: Stufe | null }

/** Name und Bild nur, wenn der Betrachter das Profil sehen dürfte. Gäste bekommen nie die ID. */
export function autor(z: Autorzeile, betrachter: Betrachter) {
  const offen = (betrachter !== null && z.user_id === betrachter)
    || z.a_sicht === 'oeffentlich'
    || (betrachter !== null && z.a_sicht === 'angemeldet');
  return {
    ...(betrachter === null ? {} : { id: z.user_id }),
    anzeigename: offen ? z.anzeigename : null,
    bildId: offen ? z.bild_id : null,
  };
}

interface EintragZeile extends Autorzeile { id: string; titel: string; sichtbarkeit: Stufe; laeuft_ab: Date; erstellt: Date }

const aussen = (z: EintragZeile, betrachter: Betrachter) => ({
  id: z.id, titel: z.titel, sichtbarkeit: z.sichtbarkeit, laeuftAb: z.laeuft_ab, erstellt: z.erstellt,
  autor: autor(z, betrachter), mein: betrachter !== null && z.user_id === betrachter,
});

// ---- 3) Eine 404 für alles ----------------------------------------------------------------------------
/** Immer derselbe Text, egal warum: kaputt, unbekannt, privat, abgelaufen, Autor gesperrt. */
export class NichtGefunden extends Error {
  readonly status = 404;
  constructor() { super('nicht_gefunden'); }
}
export const NICHT_GEFUNDEN = { fehler: 'nicht_gefunden', text: 'Nicht gefunden' } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Kaputte ID ist "nicht gefunden", nicht 400: sonst unterscheidet die Antwort zwischen Formfehler und Treffer. */
export function idPruefen(s: string | undefined): string {
  if (s === undefined || !UUID.test(s)) throw new NichtGefunden();
  return s.toLowerCase();
}

// ---- 4) Liste und Detail mit demselben Prädikat ----------------------------------------------------------
export async function liste(db: Db, betrachter: Betrachter, limit = 50) {
  const { rows } = await db.query(
    `${EINTRAG} WHERE ${sichtbar('e', '$1')} ORDER BY e.erstellt DESC, e.id DESC LIMIT $2`, [betrachter, limit]);
  return (rows as EintragZeile[]).map((z) => aussen(z, betrachter));
}

/** Rohzeile für Detail- und Schreibrouten (antworten, melden): unsichtbar = NichtGefunden. */
export async function detailZeile(db: Db, rohId: string | undefined, betrachter: Betrachter): Promise<EintragZeile> {
  const id = idPruefen(rohId);
  const { rows } = await db.query(`${EINTRAG} WHERE e.id = $2 AND ${sichtbar('e', '$1')}`, [betrachter, id]);
  if (!rows[0]) throw new NichtGefunden();
  return rows[0] as EintragZeile;
}

/** HTTP-Sicht ohne Framework: GET /eintraege/:id → { status, body }. */
export async function detailAntwort(db: Db, rohId: string | undefined, betrachter: Betrachter) {
  try {
    return { status: 200, body: aussen(await detailZeile(db, rohId, betrachter), betrachter) as unknown };
  } catch (f) {
    if (f instanceof NichtGefunden) return { status: 404, body: NICHT_GEFUNDEN as unknown };
    throw f; // echte Fehler (DB weg) bleiben 500/503 und werden geloggt
  }
}

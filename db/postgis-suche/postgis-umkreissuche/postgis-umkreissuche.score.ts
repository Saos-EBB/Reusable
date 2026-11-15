/*
 * Umkreissuche mit PostGIS, Variante: mit Entfernungs- und Interessen-Score in einer Query
 * Wozu:      Die Anwendungsseite zum Kartenstapel "Wer passt zu mir?": erst nachsehen, ob der Betrachter einen
 *            Standort hat, dann die passende Abfrage wählen. Die Abfrage selbst mit allen Begründungen steht in
 *            postgis-umkreissuche.score.sql; hier ist sie nur so weit wiederholt, dass die Datei allein läuft.
 * Ablauf:    1. Standort und Suchradius des Betrachters lesen (eine kleine Abfrage).
 *            2. Kein Standort: Abfrage ohne Distanzteil, Score nur aus Interessen.
 *            3. Sonst: eine Abfrage mit CTEs (Kandidaten im Radius, Interessen-Score, Nähe-Bonus), ORDER BY, LIMIT.
 *            4. Alles hinter EINER Funktion: der Rest der Anwendung kennt nur rankCandidates().
 * Herkunft:  YourBrand: backend/src/modules/core/matching/matching.service.ts (rankCandidates, rankCandidatesWithoutLocation),
 *            ADR backend/docs/adr/0001-matching-engine-isolated-module.md (Algorithmus nur in einem Service, damit austauschbar)
 * Braucht:   PostgreSQL mit PostGIS 3, Node 22, npm-Paket pg 8 (+ @types/pg, @types/node für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node postgis-umkreissuche.score.ts
 * Geprüft:   nein, kein PostGIS in der Prüfumgebung. Am 2026-11-15 mit tsc --noEmit --strict geprüft und ersatzweise
 *            auf PostgreSQL 16 mit Platzhalter-Funktionen gleichen Namens (über earthdistance) ausgeführt: Demo lief durch.
 */
import assert from 'node:assert/strict';
import { Pool } from 'pg';

const pool = new Pool();   // Verbindung über PG*-Umgebungsvariablen

type Candidate = { user_id: number; nickname: string; distance_km: number | null; match_score: number };

// Beide Abfragen teilen sich diese Bausteine, damit "wer ist ausgeschlossen" und "wie zählen Interessen"
// nicht auseinanderlaufen. Feste Textbausteine, keine Benutzereingaben: Werte gehen nur über $1..$3.
const NOT_SWIPED = `NOT EXISTS (SELECT 1 FROM swipes s WHERE s.swiper_id = $1 AND s.swiped_id = p.user_id
                                   AND (s.action = 'like' OR s.swiped_at > now() - interval '30 days'))`;   // Likes immer, Skips 30 Tage
const INTEREST_SCORES = `SELECT ui.user_id, sum(CASE WHEN ui.is_green = mi.is_green THEN 2 ELSE -1 END)::int AS interest_score
                           FROM user_interests ui JOIN user_interests mi USING (interest_id)
                          WHERE mi.user_id = $1 GROUP BY ui.user_id`;

async function rankCandidates(viewerId: number, limit = 20): Promise<Candidate[]> {
    const { rows: [viewer] } = await pool.query<{ has_location: boolean; search_radius_km: number }>(
        'SELECT location IS NOT NULL AS has_location, search_radius_km FROM profiles WHERE user_id = $1', [viewerId]);
    if (!viewer) return [];

    // Ohne eigenen Standort wäre ST_DWithin(NULL, ...) NULL und alle verorteten Profile fielen heraus.
    if (!viewer.has_location) {
        const { rows } = await pool.query<Candidate>(
            `SELECT p.user_id, p.nickname, NULL::int AS distance_km, COALESCE(s.interest_score, 0)::float8 AS match_score
               FROM profiles p LEFT JOIN (${INTEREST_SCORES}) s USING (user_id)
              WHERE p.user_id <> $1 AND p.is_published AND ${NOT_SWIPED}
              ORDER BY match_score DESC, p.user_id LIMIT $2`, [viewerId, limit]);
        return rows;
    }

    const { rows } = await pool.query<Candidate>(
        `WITH candidates AS (
             SELECT p.user_id, p.nickname, round(ST_Distance(v.location, p.location) / 1000)::int AS distance_km
               FROM profiles p CROSS JOIN (SELECT location FROM profiles WHERE user_id = $1) v
              WHERE p.user_id <> $1 AND p.is_published
                AND (p.location IS NULL OR ST_DWithin(v.location, p.location, $2))   -- Filter per ST_DWithin (Index), nicht ST_Distance < x
                AND ${NOT_SWIPED})
         SELECT c.user_id, c.nickname, c.distance_km,
                -- ::float8, weil pg numeric als String liefert ("9.5"); float8 kommt als number an.
                (COALESCE(s.interest_score, 0) + COALESCE(GREATEST(0, 10 - c.distance_km / 10.0), 0))::float8 AS match_score
           FROM candidates c LEFT JOIN (${INTEREST_SCORES}) s USING (user_id)
          ORDER BY match_score DESC, c.user_id
          LIMIT $3`, [viewerId, viewer.search_radius_km * 1000, limit]);
    return rows;
}

// ---------------------------------------------------------------- Demo
async function main() {
    const at = (lng: number, lat: number) => `ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography`;   // Länge zuerst
    await pool.query(`
        CREATE EXTENSION IF NOT EXISTS postgis;
        DROP TABLE IF EXISTS swipes, user_interests, profiles;
        CREATE TABLE profiles (user_id int PRIMARY KEY, nickname text NOT NULL, is_published boolean NOT NULL DEFAULT true,
                               search_radius_km int NOT NULL DEFAULT 50, location geography(Point, 4326));
        CREATE INDEX profiles_location_gist ON profiles USING GIST (location);
        CREATE TABLE user_interests (user_id int NOT NULL, interest_id int NOT NULL, is_green boolean NOT NULL, PRIMARY KEY (user_id, interest_id));
        CREATE TABLE swipes (swiper_id int NOT NULL, swiped_id int NOT NULL, action text NOT NULL,
                             swiped_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (swiper_id, swiped_id));
        INSERT INTO profiles (user_id, nickname, search_radius_km, location) VALUES
            (1, 'viewer', 120, ${at(14.2858, 48.3069)}), (2, 'near', 50, ${at(14.0289, 48.1575)}),
            (3, 'soulmate', 50, ${at(13.055, 47.8095)}), (4, 'far', 50, ${at(16.3738, 48.2082)}),
            (5, 'nowhere', 50, NULL), (6, 'liked', 50, ${at(14.0289, 48.1575)}),
            (7, 'old_skip', 50, ${at(14.2858, 48.3069)}), (8, 'new_skip', 50, ${at(14.2858, 48.3069)});
        INSERT INTO profiles (user_id, nickname, is_published, location) VALUES (9, 'draft', false, ${at(14.2858, 48.3069)});
        INSERT INTO user_interests VALUES (1, 10, true), (1, 11, true), (1, 12, false), (2, 10, true),
            (3, 10, true), (3, 11, true), (3, 12, false), (5, 10, false);
        INSERT INTO swipes VALUES (1, 6, 'like', now() - interval '90 days'), (1, 7, 'skip', now() - interval '40 days'),
            (1, 8, 'skip', now() - interval '5 days');
    `);

    const deck = await rankCandidates(1);
    // Nicht dabei: far (außerhalb 120 km), liked, new_skip (Skip erst 5 Tage her), draft (unveröffentlicht).
    assert.deepEqual(deck.map((c) => c.nickname), ['old_skip', 'near', 'soulmate', 'nowhere']);
    assert.equal(deck[0]!.match_score, 10);                              // 0 km, keine gemeinsamen Interessen
    assert.ok(deck[1]!.match_score > 9 && deck[1]!.match_score < 10);    // +2 Interessen, ~25 km
    assert.equal(deck[2]!.match_score, 6);                               // drei Übereinstimmungen, zu weit für Bonus
    assert.deepEqual([deck[3]!.distance_km, deck[3]!.match_score], [null, -1]);
    assert.equal((await rankCandidates(1, 2)).length, 2);

    // Betrachter ohne Standort: niemand fällt wegen der Entfernung weg, Score nur aus Interessen.
    const noPlace = await rankCandidates(5);
    assert.equal(noPlace.length, 7);
    assert.deepEqual(noPlace.slice(-3).map((c) => c.match_score), [-1, -1, -1]);   // viewer, near, soulmate mögen, was 5 ablehnt
    assert.deepEqual(await rankCandidates(999), []);
    console.log('postgis-umkreissuche (score): alle Prüfungen bestanden');
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());

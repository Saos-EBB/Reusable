/*
 * Umkreissuche mit PostGIS (ST_DWithin auf geography), Variante: reine Umkreissuche
 * Wozu:      Die Anwendungsseite zur Umkreissuche: Standort aus lat/lng speichern, Profile im Radius suchen,
 *            Städte fürs Autocomplete vorschlagen und alte Profile aus dem Stadtnamen nachträglich verorten.
 *            Die SQL-Seite mit allen Begründungen steht in postgis-umkreissuche.umkreis.sql.
 * Ablauf:    1. saveLocation: Bereich prüfen, dann ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography.
 *            2. searchNearby: ST_DWithin mit Radius in Metern, Entfernung in km zurückgeben (nie den Punkt selbst).
 *            3. searchCities: ILIKE mit escapter Eingabe, größte Stadt zuerst.
 *            4. backfillLocations: ein UPDATE ... FROM für alle Profile ohne Punkt.
 * Herkunft:  xxx (eigenes Projekt (privat)/backend): src/modules/core/profile/profile.service.ts, src/modules/core/cities/city.service.ts,
 *            src/database/seeds/backfill-profile-locations.ts
 * Braucht:   PostgreSQL mit PostGIS 3, Node 22, npm-Paket pg 8 (+ @types/pg, @types/node für tsc).
 * Starten:   npm i pg && createdb ref_demo && PGDATABASE=ref_demo node postgis-umkreissuche.umkreis.ts
 * Geprüft:   ja, am 2026-11-25 gegen echtes PostGIS 3.4 (Image postgis/postgis:16-3.4-alpine, PostgreSQL 16, pg 8):
 *            node postgis-umkreissuche.umkreis.ts, alle Prüfungen bestanden; tsc --noEmit --strict am 2026-11-15.
 */
import assert from 'node:assert/strict';
import { Pool } from 'pg';

const pool = new Pool();   // Verbindung über PG*-Umgebungsvariablen

// Als SQL-Baustein an einer Stelle: die Reihenfolge (lng, lat) soll man nur einmal richtig machen müssen.
// ST_MakePoint(x, y) erwartet LÄNGE zuerst; vertauscht gibt es keinen Fehler, nur einen Punkt woanders.
const pointSql = (lngParam: string, latParam: string) => `ST_SetSRID(ST_MakePoint(${lngParam}, ${latParam}), 4326)::geography`;

async function saveLocation(userId: number, lat: number, lng: number): Promise<void> {
    // Der Bereich fängt die häufigste Verwechslung nur teilweise ab (in Mitteleuropa sind beide Werte < 90),
    // schützt aber vor Unsinn aus dem Client. Entscheidend bleibt pointSql.
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw new RangeError('lat/lng out of range');
    await pool.query(`UPDATE profiles SET location = ${pointSql('$2', '$3')} WHERE user_id = $1`, [userId, lng, lat]);
}

type NearbyProfile = { user_id: number; nickname: string; distance_km: number };

async function searchNearby(viewerId: number, lat: number, lng: number, radiusKm = 50): Promise<NearbyProfile[]> {
    // location steht NICHT in der SELECT-Liste: der genaue Punkt verlässt die Datenbank nie,
    // der Client bekommt nur eine gerundete Entfernung.
    const { rows } = await pool.query<NearbyProfile>(
        `SELECT p.user_id, p.nickname, round(ST_Distance(p.location, ${pointSql('$2', '$3')}) / 1000)::int AS distance_km
           FROM profiles p
          WHERE p.user_id <> $1
            AND ST_DWithin(p.location, ${pointSql('$2', '$3')}, $4)   -- indexfähig; Radius in Metern
          ORDER BY distance_km, p.user_id
          LIMIT 50`,
        [viewerId, lng, lat, radiusKm * 1000]);
    return rows;
}

async function searchCities(input: string): Promise<{ name: string; country: string; lat: number; lng: number }[]> {
    // % und _ sind in LIKE Platzhalter. Ohne Escapen findet die Eingabe "%" jede Stadt und "_" jedes Zeichen.
    const escaped = input.trim().replace(/[\\%_]/g, '\\$&');
    if (!escaped) return [];
    const { rows } = await pool.query(
        `SELECT name, country, lat, lng FROM cities WHERE name ILIKE $1 ORDER BY population DESC NULLS LAST LIMIT 10`,
        [`%${escaped}%`]);
    return rows;
}

/** Füllt Profile ohne Punkt aus dem Stadtnamen. Wiederholbar: Gesetztes bleibt unberührt. */
async function backfillLocations(): Promise<number> {
    const { rowCount } = await pool.query(
        `UPDATE profiles p SET location = ${pointSql('c.lng', 'c.lat')}
           FROM (SELECT DISTINCT ON (lower(name)) lower(name) AS key, lat, lng
                   FROM cities ORDER BY lower(name), population DESC NULLS LAST) c   -- bei Namensgleichheit die größte Stadt
          WHERE p.location IS NULL AND p.city IS NOT NULL AND lower(p.city) = c.key`);
    return rowCount ?? 0;
}

// ---------------------------------------------------------------- Demo
async function main() {
    await pool.query(`
        CREATE EXTENSION IF NOT EXISTS postgis;
        DROP TABLE IF EXISTS profiles, cities;
        CREATE TABLE cities (id serial PRIMARY KEY, name text NOT NULL, country text NOT NULL, population int,
                             lat double precision NOT NULL, lng double precision NOT NULL);
        CREATE TABLE profiles (user_id int PRIMARY KEY, nickname text NOT NULL, city text, location geography(Point, 4326));
        CREATE INDEX profiles_location_gist ON profiles USING GIST (location);
        INSERT INTO cities (name, country, population, lat, lng) VALUES
            ('Linz', 'Österreich', 210000, 48.3069, 14.2858), ('Wels', 'Österreich', 63000, 48.1575, 14.0289),
            ('Wien', 'Österreich', 1980000, 48.2082, 16.3738), ('Linz', 'Deutschland', 6000, 50.5667, 7.2833),
            ('100%_Dorf', 'Demoland', NULL, 0, 0);
        INSERT INTO profiles (user_id, nickname, city) VALUES (1, 'anna', NULL), (2, 'ben', 'wels'), (3, 'cora', 'Wien'), (4, 'dan', 'Atlantis');
    `);

    await saveLocation(1, 48.3069, 14.2858);
    await assert.rejects(saveLocation(1, 148, 14), RangeError);
    assert.equal(await backfillLocations(), 2);    // ben und cora; anna hat schon einen Punkt, dan eine unbekannte Stadt
    assert.equal(await backfillLocations(), 0);    // zweiter Lauf ändert nichts

    const near = await searchNearby(1, 48.3069, 14.2858, 50);
    assert.deepEqual(near.map((p) => p.nickname), ['ben']);
    assert.ok(near[0]!.distance_km >= 20 && near[0]!.distance_km <= 30);
    assert.deepEqual((await searchNearby(1, 48.3069, 14.2858, 200)).map((p) => p.nickname), ['ben', 'cora']);

    assert.deepEqual((await searchCities('li')).map((c) => c.country), ['Österreich', 'Deutschland']);
    assert.deepEqual((await searchCities('%')).map((c) => c.name), ['100%_Dorf']);   // wörtliches %, nicht "alles"
    assert.deepEqual(await searchCities('  '), []);
    console.log('postgis-umkreissuche (umkreis): alle Prüfungen bestanden');
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());

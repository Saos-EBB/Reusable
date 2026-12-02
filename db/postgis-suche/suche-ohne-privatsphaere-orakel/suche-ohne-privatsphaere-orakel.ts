/*
 * Profilsuche ohne Privatsphäre-Orakel: Filter nur auf freigegebene Felder, Entfernung nur in Stufen
 * Wozu:      Profile können einzelne Felder verbergen (Stadt, Alter, Geschlecht, Interessen). Blendet man sie
 *            nur in der AUSGABE aus, verrät die Suche sie trotzdem: "Alter >= 30" liefert das Profil, "Alter >= 31"
 *            nicht, also ist die Person 30. Genauso verrät eine Umkreissuche mit frei gewähltem Mittelpunkt die
 *            versteckte Stadt, und eine Entfernung auf den Meter lässt den Wohnort aus drei Abfragen errechnen.
 * Ablauf:    1. Jeder Filter auf ein Feld bekommt die Freigabe des Felds mit ins WHERE:
 *               "p.show_age = true AND alter >= $n". Wer das Feld verbirgt, fällt bei gesetztem Filter IMMER
 *               raus, egal welcher Wert gesucht wird. Damit unterscheidet keine Abfrage mehr zwischen Werten.
 *            2. Hängt ein Feld in der Ausgabe an der Freigabe eines anderen, im Filter dieselbe Freigabe nehmen.
 *            3. Die Umkreissuche hängt an der Freigabe der Stadt (sonst ist sie ein Orakel für den Ort).
 *            4. Entfernung nach außen nur als Stufe ('<5', '<10', '<25', '<50', '>50' km), nie als Zahl.
 * Herkunft:  myWebLib: skeletons/s4-community/backend/src/modules/core/profile/profile.service.ts (Suche),
 *            skeletons/s4-community/backend/src/modules/core/cities/distance-bucket.ts
 * Braucht:   Node 22 (nur für die Demo). Die WHERE-Bausteine sind PostgreSQL/PostGIS.
 * Starten:   node suche-ohne-privatsphaere-orakel.ts
 * Geprüft:   ja, am 2026-12-02 mit `node suche-ohne-privatsphaere-orakel.ts` (Node 22.23; prüft distanceBucket,
 *            den WHERE-Bau und das Orakel an einer In-Memory-Nachbildung) und tsc --noEmit --strict.
 *            Das SQL selbst nicht gegen PostGIS.
 *
 * Grenzen:
 * - Stufen allein reichen nicht, wenn der Suchende den Mittelpunkt frei verschieben darf: an den Stufengrenzen
 *   lässt sich ein Ort wieder einkreisen. Darum hängt die Umkreissuche zusätzlich an show_city, und location
 *   sollte ohnehin nur die Stadtmitte sein, nicht die Adresse.
 * - Sortieren nach einem versteckten Feld ist ebenfalls ein Orakel (Position in der Liste). Nur nach
 *   freigegebenen Feldern sortieren.
 */
import assert from 'node:assert/strict';

// ---- 1) Entfernung in Stufen ----------------------------------------------------------------------------
export type DistanceBucket = '<5' | '<10' | '<25' | '<50' | '>50';
const STEPS_KM = [5, 10, 25, 50] as const;

export function distanceBucket(km: number | null | undefined): DistanceBucket | null {
    if (km == null || Number.isNaN(km)) return null;
    const step = STEPS_KM.find((s) => km < s);
    return step ? (`<${step}` as DistanceBucket) : '>50';
}

// ---- 2) WHERE-Bausteine mit Freigabe --------------------------------------------------------------------
export type Filters = {
    city?: string;
    gender?: string;
    minAge?: number;
    maxAge?: number;
    interestIds?: number[];
    near?: { lat: number; lng: number; radiusKm: number };
};

/** Baut WHERE-Teile und Parameter. Jede Bedingung trägt ihre Freigabe in sich. */
export function buildWhere(f: Filters): { sql: string[]; params: unknown[] } {
    const sql: string[] = ['p.is_published = true'];
    const params: unknown[] = [];
    const $ = (v: unknown) => { params.push(v); return `$${params.length}`; };

    if (f.near) {
        // Mittelpunkt frei wählbar → ohne show_city wäre das ein Orakel für die versteckte Stadt.
        sql.push(`p.show_city = true AND ST_DWithin(p.location, ST_SetSRID(ST_MakePoint(${$(f.near.lng)}, ${$(f.near.lat)}), 4326)::geography, ${$(f.near.radiusKm * 1000)})`);
    } else if (f.city) {
        const escaped = f.city.replace(/[\\%_]/g, '\\$&');
        sql.push(`p.show_city = true AND p.city ILIKE ${$(`%${escaped}%`)}`);
    }
    if (f.gender) sql.push(`p.show_gender = true AND p.gender = ${$(f.gender)}`);
    if (f.minAge !== undefined) sql.push(`p.show_age = true AND date_part('year', age(p.birthdate)) >= ${$(f.minAge)}`);
    if (f.maxAge !== undefined) sql.push(`p.show_age = true AND date_part('year', age(p.birthdate)) <= ${$(f.maxAge)}`);
    if (f.interestIds?.length) {
        sql.push(`p.show_interests = true AND EXISTS (SELECT 1 FROM user_interests ui WHERE ui.user_id = p.user_id AND ui.interest_id = ANY(${$(f.interestIds)}))`);
    }
    return { sql, params };
}

/** In der SELECT-Liste: Entfernung nur roh für distanceBucket(), und nur bei freigegebener Stadt. */
export const distanceSelect = (lngParam: string, latParam: string) =>
    `CASE WHEN p.show_city THEN ST_Distance(p.location, ST_SetSRID(ST_MakePoint(${lngParam}, ${latParam}), 4326)::geography) END AS distance_m`;

// ---- Demo: das Orakel an einer In-Memory-Nachbildung ------------------------------------------------------
type Profile = { id: number; age: number; show_age: boolean };
const people: Profile[] = [
    { id: 1, age: 30, show_age: false },   // will sein Alter nicht zeigen
    { id: 2, age: 41, show_age: true },
];
// Naiv: Filter auf den Wert, Freigabe nur in der Ausgabe.
const naive = (minAge: number) => people.filter((p) => p.age >= minAge).map((p) => p.id);
// Richtig: die Freigabe steht im Filter.
const gated = (minAge: number) => people.filter((p) => p.show_age && p.age >= minAge).map((p) => p.id);

// Naiv lässt sich das Alter von Profil 1 durch Abtasten bestimmen:
const ages = [...Array(100).keys()];
const guess = ages.filter((a) => naive(a).includes(1)).at(-1);
assert.equal(guess, 30, 'naiv: versteckter Wert aus der Trefferliste zurückgerechnet');
// Mit Freigabe im Filter ist Profil 1 bei JEDEM Altersfilter draußen, es gibt nichts abzutasten.
assert.ok(ages.every((a) => !gated(a).includes(1)));
assert.deepEqual(gated(40), [2]);

// WHERE-Bau: jede Bedingung trägt ihre Freigabe, Parameter fortlaufend, LIKE-Zeichen escaped.
const w = buildWhere({ city: '50%_', minAge: 25, gender: 'f' });
assert.deepEqual(w.params, ['%50\\%\\_%', 'f', 25]);
assert.ok(w.sql.slice(1).every((s) => /^p\.show_\w+ = true AND /.test(s)), 'jede Bedingung beginnt mit der Freigabe');
const n = buildWhere({ near: { lat: 48.2, lng: 16.37, radiusKm: 25 } });
assert.match(n.sql[1]!, /^p\.show_city = true AND ST_DWithin/);
assert.deepEqual(n.params, [16.37, 48.2, 25000], 'lng zuerst, Radius in Metern');

// Stufen
assert.equal(distanceBucket(0.4), '<5');
assert.equal(distanceBucket(5), '<10', 'Grenze gehört zur nächsten Stufe');
assert.equal(distanceBucket(49.99), '<50');
assert.equal(distanceBucket(812), '>50');
assert.equal(distanceBucket(null), null);
console.log('orakel: alle Prüfungen bestanden');

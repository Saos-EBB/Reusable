/*
 * Prüfung zu bm25-in-postgres-mit-rechtefilter.ts und .sql (nur Wegwerf-DB)
 * ACHTUNG: legt das Schema demo_bm25 an, füllt es mit Beispieldaten und löscht es am Ende samt pg_trgm darin.
 *          Läuft nur mit SNIPPET_DEMO=1; sonst werden die Tests übersprungen.
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=127.0.0.1 PGPORT=55413 PGUSER=postgres PGPASSWORD=… PGDATABASE=postgres \
 *              node --test bm25-in-postgres-mit-rechtefilter.test.ts
 * Geprüft:   ja, am 2026-12-17 mit dem Aufruf oben (Node 26.15, pg 8.23.1, PostgreSQL 16.16 in postgres:16-alpine)
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import {
  abgleichen, indexiere, neuaufbau, suche, tx, type Eintrag, type Nutzer, type QuellEintrag, type Quelle,
} from './bm25-in-postgres-mit-rechtefilter.ts';

const SCHEMA = 'demo_bm25';
const skip = process.env.SNIPPET_DEMO !== '1' && 'nur mit SNIPPET_DEMO=1 (Wegwerf-DB)';

const ANNA = '00000000-0000-4000-8000-00000000000a';
const BERT = '00000000-0000-4000-8000-00000000000b';
const gast: Nutzer = { id: null, rechte: [] };
const anna: Nutzer = { id: ANNA, rechte: [] };
const bert: Nutzer = { id: BERT, rechte: ['board.lesen'] };

const fuellwoerter = Array.from({ length: 60 }, (_, i) => `wort${i}`).join(' ');
// Fünf Einträge: zwei öffentliche Treffer, einer mit Recht, einer privat, einer ohne Bezug.
const START: Eintrag[] = [
  { modul: 'inhalte', refId: '/kaffee', titel: 'Kaffeemaschine entkalken', text: 'Mit Zitronensäure statt Essig.', pfad: '/kaffee', sichtbarkeit: 'oeffentlich', besitzer: null },
  { modul: 'inhalte', refId: '/espresso', titel: 'Espresso', text: `${fuellwoerter} kaffeemaschine ${fuellwoerter}`, pfad: '/espresso', sichtbarkeit: 'oeffentlich', besitzer: null },
  { modul: 'board', refId: 'a1', titel: 'Kaffeemaschine zu verschenken', text: 'Abholung im Hof.', pfad: '/board/a1', sichtbarkeit: 'board.lesen', besitzer: null },
  { modul: 'board', refId: 'e1', titel: 'Entwurf: Kaffeemaschine gesucht', text: 'Noch nicht veröffentlicht.', pfad: '/board/e1', sichtbarkeit: 'board.lesen', besitzer: ANNA },
  { modul: 'inhalte', refId: '/tee', titel: 'Tee', text: 'Grüner Tee, 80 Grad, zwei Minuten.', pfad: '/tee', sichtbarkeit: 'oeffentlich', besitzer: null },
];

let pool: pg.Pool;
const ids = async (q: string, n: Nutzer) => (await suche(pool, q, n)).map((t) => `${t.modul}:${t.id}`);
const anzahl = async () => Number((await pool.query('SELECT count(*) FROM eintraege')).rows[0].count);

/** Quelle aus einer Liste, seitenweise (Cursor = refId des letzten Eintrags). `wirft` simuliert einen Abbruch. */
function listenQuelle(liste: () => QuellEintrag[], seite = 2, wirft?: (nach: string | undefined) => boolean): Quelle {
  return async ({ id, nach }) => {
    if (wirft?.(nach)) throw new Error('Quelle nicht erreichbar');
    const alle = [...liste()].sort((a, b) => a.refId.localeCompare(b.refId));
    if (id !== undefined) return { eintraege: alle.filter((e) => e.refId === id), weiter: null };
    const rest = nach === undefined ? alle : alle.filter((e) => e.refId > nach);
    const teil = rest.slice(0, seite);
    return { eintraege: teil, weiter: rest.length > seite ? teil.at(-1)!.refId : null };
  };
}
const ohneModul = (m: string) => START.filter((e) => e.modul === m).map(({ modul: _m, ...r }) => r);

before(async () => {
  if (skip) return;
  const admin = new pg.Client();
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`);
  await admin.end();
  pool = new pg.Pool({ options: `-c search_path=${SCHEMA}` });
  const sql = await readFile(new URL('./bm25-in-postgres-mit-rechtefilter.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  await pool.query(sql); // zweimal einspielbar
  const { rows } = await pool.query(`SELECT current_schema() AS s, extnamespace::regnamespace::text AS ext FROM pg_extension WHERE extname = 'pg_trgm'`);
  assert.deepEqual(rows[0], { s: SCHEMA, ext: SCHEMA }, 'nur im Schema demo_bm25, pg_trgm liegt dort');
  await tx(pool, async (c) => { for (const e of START) await indexiere(c, e); });
});

after(async () => {
  if (skip) return;
  await pool.query(`DROP SCHEMA ${SCHEMA} CASCADE`);
  await pool.end();
});

test('5 Einträge mit Termen und Länge im Index', { skip }, async () => {
  assert.equal(await anzahl(), 5);
  const { rows } = await pool.query(`SELECT laenge FROM eintraege WHERE ref_id = '/kaffee'`);
  assert.equal(rows[0].laenge, 2 * 2 + 3); // Titel doppelt (kaffeemaschine, entkalken), Text: zitronensaeure statt essig
});

test('Ranking: Wort im kurzen Titel vor demselben Wort einmal im langen Text; ohne Bezug kein Treffer', { skip }, async () => {
  assert.deepEqual(await ids('Kaffeemaschine', gast), ['inhalte:/kaffee', 'inhalte:/espresso']);
  assert.deepEqual(await ids('Tee', gast), ['inhalte:/tee']);
});

test('Tippfehler und Teilwort finden über Trigramme, auch ohne Term-Treffer', { skip }, async () => {
  // Kein Term "kafeemaschine" im Index: nur word_similarity (<%) trifft. Gleichstand → Reihenfolge offen.
  assert.deepEqual((await ids('kafeemaschine', gast)).sort(), ['inhalte:/espresso', 'inhalte:/kaffee']);
  assert.deepEqual(await ids('zitronens', gast), ['inhalte:/kaffee']); // Teilwort per ILIKE
  // % und _ sind Zeichen, keine Platzhalter: "%%" träfe sonst alles.
  assert.deepEqual(await ids('%%', gast), []);
  // Nur Stoppwörter: keine Terme, trotzdem kein Fehler (Rückfall auf Trigramme).
  assert.deepEqual(await ids('und die', gast), []);
});

test('Rechte vor dem Ranking: private fremde Einträge fehlen, auch mit dem Recht', { skip }, async () => {
  assert.deepEqual(await ids('Kaffeemaschine', bert), ['board:a1', 'inhalte:/kaffee', 'inhalte:/espresso']);
  assert.ok(!(await ids('Kaffeemaschine gesucht', bert)).includes('board:e1'), 'Bert hat board.lesen, aber e1 ist Annas Entwurf');
  assert.ok((await ids('Kaffeemaschine gesucht', anna)).includes('board:e1'), 'Anna sieht ihren Entwurf');
  assert.ok(!(await ids('Kaffeemaschine', anna)).includes('board:a1'), 'Anna ohne board.lesen sieht a1 nicht');
  // Auch der Tippfehler-Pfad liefert nichts Unsichtbares.
  assert.ok((await ids('kafeemaschine', bert)).includes('board:a1'));
  assert.ok(!(await ids('kafeemaschine', gast)).some((x) => x.startsWith('board:')));
  // Limit zuletzt: der Gast bekommt bei limit 1 einen sichtbaren Treffer, keine leere Seite.
  assert.deepEqual((await suche(pool, 'verschenken kaffeemaschine', gast, 1)).map((t) => t.id), ['/kaffee']);
});

test('Hörer liest den aktuellen Stand nach: geändert wird ersetzt, fehlend wird entfernt', { skip }, async () => {
  let inhalte = ohneModul('inhalte');
  inhalte = inhalte.map((e) => (e.refId === '/tee' ? { ...e, titel: 'Teezeremonie' } : e));
  const quelle = listenQuelle(() => inhalte);
  await abgleichen(pool, 'inhalte', quelle, '/tee');
  await abgleichen(pool, 'inhalte', quelle, '/tee'); // doppelt zugestellt: gleicher Stand
  assert.deepEqual(await ids('teezeremonie', gast), ['inhalte:/tee']);
  inhalte = inhalte.filter((e) => e.refId !== '/tee');
  await abgleichen(pool, 'inhalte', quelle, '/tee');
  assert.deepEqual(await ids('teezeremonie', gast), []);
  assert.equal(Number((await pool.query(`SELECT count(*) FROM terme WHERE ref_id = '/tee'`)).rows[0].count), 0, 'Terme per Cascade weg');
  await abgleichen(pool, 'inhalte', listenQuelle(() => ohneModul('inhalte')), '/tee'); // wiederherstellen
  assert.equal(await anzahl(), 5);
});

test('Abbruch mitten im Lesen löscht nichts', { skip }, async () => {
  // In der Quelle fehlt /espresso, aber die zweite Seite scheitert.
  const ohneEspresso = () => ohneModul('inhalte').filter((e) => e.refId !== '/espresso');
  const quellen = new Map<string, Quelle>([
    ['inhalte', listenQuelle(ohneEspresso, 1, (nach) => nach !== undefined)],
    ['board', listenQuelle(() => ohneModul('board'))],
  ]);
  await assert.rejects(neuaufbau(pool, quellen), /nicht erreichbar/);
  assert.equal(await anzahl(), 5);
  assert.deepEqual(await ids('espresso', gast), ['inhalte:/espresso']);
});

test('Neuaufbau entfernt den verschwundenen Eintrag und behält den Rest (mehrere Seiten)', { skip }, async () => {
  const ohneEspresso = () => ohneModul('inhalte').filter((e) => e.refId !== '/espresso');
  // Eine fremde Zeile eines Moduls, das keine Quelle (mehr) ist, und ein ungültiger Eintrag der Quelle.
  await tx(pool, (c) => indexiere(c, { modul: 'alt', refId: 'x', titel: 'Alte Kaffeemaschine', text: '', pfad: '/alt', sichtbarkeit: 'oeffentlich', besitzer: null }));
  const boardMitMuell = () => [...ohneModul('board'), { refId: 'b9', titel: 'fremd', text: '', pfad: '//evil.example', sichtbarkeit: 'oeffentlich', besitzer: null }];
  const vorher = (await pool.query(`SELECT aktualisiert::text AS t FROM eintraege WHERE ref_id = '/kaffee'`)).rows[0].t as string;
  await neuaufbau(pool, new Map<string, Quelle>([
    ['inhalte', listenQuelle(ohneEspresso, 1)], // 1 je Seite: drei Seiten
    ['board', listenQuelle(boardMitMuell)],
  ]));
  assert.deepEqual(
    (await pool.query('SELECT modul, ref_id FROM eintraege ORDER BY modul, ref_id')).rows.map((r) => `${r.modul}:${r.ref_id}`),
    ['board:a1', 'board:e1', 'inhalte:/kaffee', 'inhalte:/tee'],
  );
  const neu = (await pool.query(`SELECT aktualisiert > $1::timestamptz AS neu FROM eintraege WHERE ref_id = '/kaffee'`, [vorher])).rows[0].neu;
  assert.equal(neu, true, 'Eintrag wurde neu geschrieben');
  assert.deepEqual(await ids('kaffeemaschine', gast), ['inhalte:/kaffee']);
});

test('Eingabe: zu kurz, zu lang, Limit außerhalb → Fehler vor der Datenbank', { skip }, async () => {
  await assert.rejects(suche(pool, 'k', gast), RangeError);
  await assert.rejects(suche(pool, 'k'.repeat(101), gast), RangeError);
  await assert.rejects(suche(pool, 'kaffee', gast, 51), RangeError);
});

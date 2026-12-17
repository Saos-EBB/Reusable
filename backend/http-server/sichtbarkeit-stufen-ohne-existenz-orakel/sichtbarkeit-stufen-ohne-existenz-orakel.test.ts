/*
 * Tests zu sichtbarkeit-stufen-ohne-existenz-orakel.ts (Aufruf siehe dort unter "Starten").
 * Ohne SNIPPET_DEMO=1: nur autor() und idPruefen(). Mit SNIPPET_DEMO=1: zusätzlich gegen Postgres im Schema
 * demo_sichtbarkeit (wird angelegt und am Ende gelöscht). Nur gegen eine Wegwerf-DB laufen lassen.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import {
  autor, detailAntwort, idPruefen, liste, NICHT_GEFUNDEN, NichtGefunden, STUFEN,
  type Autorzeile, type Betrachter, type Db, type Stufe,
} from './sichtbarkeit-stufen-ohne-existenz-orakel.ts';

const A = '00000000-0000-4000-8000-00000000000a'; // Autorin, nicht gesperrt
const G = '00000000-0000-4000-8000-00000000000b'; // Autor, unbefristet gesperrt
const H = '00000000-0000-4000-8000-00000000000c'; // Autor, Sperre abgelaufen
const F = '00000000-0000-4000-8000-00000000000f'; // fremde angemeldete Person
const UNBEKANNT = '00000000-0000-4000-8000-0000000000ee';

// ---- autor(): reine Funktion, Matrix Profilstufe × Betrachter ----------------------------------------------
describe('autor()', () => {
  const zeile = (a_sicht: Stufe | null): Autorzeile => ({ user_id: A, anzeigename: 'Anna', bild_id: 'bild-a', a_sicht });
  // Erwartet: ist der Name sichtbar? [Gast, fremd angemeldet, selbst]
  const OFFEN: Record<string, [boolean, boolean, boolean]> = {
    oeffentlich: [true, true, true],
    angemeldet: [false, true, true],
    privat: [false, false, true],
    ohneProfil: [false, false, true],
  };
  for (const [stufe, erwartet] of Object.entries(OFFEN)) {
    test(`Profil ${stufe}`, () => {
      const betrachter: Betrachter[] = [null, F, A];
      betrachter.forEach((b, i) => {
        const r = autor(zeile(stufe === 'ohneProfil' ? null : (stufe as Stufe)), b);
        assert.equal(r.anzeigename, erwartet[i] ? 'Anna' : null, `${stufe} / ${b}`);
        assert.equal(r.bildId, erwartet[i] ? 'bild-a' : null);
        assert.equal('id' in r, b !== null, 'Gäste bekommen nie die Autor-ID');
      });
    });
  }
  test('auch bei öffentlichem Profil keine ID für Gäste', () => {
    assert.deepEqual(autor(zeile('oeffentlich'), null), { anzeigename: 'Anna', bildId: 'bild-a' });
  });
});

describe('idPruefen()', () => {
  test('kaputte IDs werfen NichtGefunden (nicht 400)', () => {
    for (const s of [undefined, '', 'kaputt', '1', `${A}x`, A.replaceAll('-', ''), `{${A}}`, "' OR 1=1 --"]) {
      assert.throws(() => idPruefen(s), NichtGefunden, String(s));
    }
  });
  test('Großbuchstaben werden normalisiert', () => assert.equal(idPruefen(A.toUpperCase()), A));
});

// ---- Gegen Postgres ----------------------------------------------------------------------------------------
const MIT_DB = process.env.SNIPPET_DEMO === '1';

describe('Prädikat in Postgres', { skip: MIT_DB ? false : 'nur mit SNIPPET_DEMO=1 und Wegwerf-DB' }, () => {
  let pool: import('pg').Pool;
  let db: Db;
  const ids = new Map<string, string>(); // Zellen-Schlüssel → Eintrags-ID

  before(async () => {
    const pg = (await import('pg')).default;
    const admin = new pg.Client();
    await admin.connect();
    await admin.query('DROP SCHEMA IF EXISTS demo_sichtbarkeit CASCADE');
    await admin.query('CREATE SCHEMA demo_sichtbarkeit');
    await admin.end();
    pool = new pg.Pool({ options: '-c search_path=demo_sichtbarkeit', max: 2 });
    db = pool;
    const c = await pool.connect();
    try {
      const { rows } = await c.query('SELECT current_schema() AS s');
      assert.equal(rows[0].s, 'demo_sichtbarkeit', 'Demo nur im Schema demo_sichtbarkeit');
      await c.query(readFileSync(new URL('./sichtbarkeit-stufen-ohne-existenz-orakel.sql', import.meta.url), 'utf8'));
      await c.query(`INSERT INTO autoren VALUES ($1, 'Anna', NULL, 'angemeldet'), ($2, 'Gerd', NULL, 'oeffentlich'),
                       ($3, 'Hanna', NULL, 'oeffentlich')`, [A, G, H]);
      await c.query(`INSERT INTO sperren VALUES ($1, NULL), ($2, now() - interval '1 hour')`, [G, H]);
      for (const gesperrt of [false, true]) {
        for (const stufe of STUFEN) {
          for (const abgelaufen of [false, true]) {
            const r = await c.query(
              `INSERT INTO eintraege (user_id, titel, sichtbarkeit, laeuft_ab)
               VALUES ($1, $2, $3, now() + CASE WHEN $4 THEN interval '-1 minute' ELSE interval '14 days' END) RETURNING id`,
              [gesperrt ? G : A, zelle(stufe, abgelaufen, gesperrt), stufe, abgelaufen]);
            ids.set(zelle(stufe, abgelaufen, gesperrt), r.rows[0].id);
          }
        }
      }
      const h = await c.query(`INSERT INTO eintraege (user_id, titel, sichtbarkeit, laeuft_ab)
                                 VALUES ($1, 'alte-sperre', 'oeffentlich', now() + interval '1 day') RETURNING id`, [H]);
      ids.set('alte-sperre', h.rows[0].id);
    } finally { c.release(); }
  });

  after(async () => {
    if (!pool) return;
    await pool.query('DROP SCHEMA demo_sichtbarkeit CASCADE');
    await pool.end();
  });

  function zelle(stufe: Stufe, abgelaufen: boolean, gesperrt: boolean) {
    return `${stufe}|${abgelaufen ? 'abgelaufen' : 'aktiv'}|${gesperrt ? 'gesperrt' : 'frei'}`;
  }

  // Wahrheitstabelle von Hand, nicht aus dem Prädikat abgeleitet. Alle anderen Zellen: unsichtbar.
  const SICHTBAR: Record<'gast' | 'angemeldet' | 'autor', string[]> = {
    gast: ['oeffentlich|aktiv|frei'],
    angemeldet: ['oeffentlich|aktiv|frei', 'angemeldet|aktiv|frei'],
    autor: ['oeffentlich|aktiv|frei', 'angemeldet|aktiv|frei', 'privat|aktiv|frei',
      'oeffentlich|aktiv|gesperrt', 'angemeldet|aktiv|gesperrt', 'privat|aktiv|gesperrt'],
  };

  test('Matrix Betrachter × Stufe × abgelaufen × gesperrt: Liste und Detail stimmen überein', async () => {
    const listen = new Map<Betrachter, Set<string>>();
    for (const b of [null, F, A, G]) listen.set(b, new Set((await liste(db, b)).map((e) => e.titel)));
    let zellen = 0;
    for (const rolle of ['gast', 'angemeldet', 'autor'] as const) {
      for (const gesperrt of [false, true]) {
        const b: Betrachter = rolle === 'gast' ? null : rolle === 'angemeldet' ? F : gesperrt ? G : A;
        for (const stufe of STUFEN) {
          for (const abgelaufen of [false, true]) {
            const k = zelle(stufe, abgelaufen, gesperrt);
            const soll = SICHTBAR[rolle].includes(k);
            assert.equal(listen.get(b)!.has(k), soll, `Liste ${rolle} ${k}`);
            const d = await detailAntwort(db, ids.get(k), b);
            assert.equal(d.status, soll ? 200 : 404, `Detail ${rolle} ${k}`);
            zellen++;
          }
        }
      }
    }
    assert.equal(zellen, 36);
    // Anna ist für Gerds Einträge nur "angemeldet": dieselbe Sicht wie F (Gerd ist gesperrt → nichts).
    assert.deepEqual([...listen.get(A)!].filter((t) => t.endsWith('|gesperrt')), []);
  });

  test('abgelaufene Sperre zählt nicht', async () => {
    assert.equal((await detailAntwort(db, ids.get('alte-sperre'), null)).status, 200);
    assert.ok((await liste(db, null)).some((e) => e.titel === 'alte-sperre'));
  });

  test('privat, unbekannt, kaputt, abgelaufen, gesperrt: dieselbe 404 Byte für Byte', async () => {
    const faelle: Record<string, string | undefined> = {
      privat: ids.get('privat|aktiv|frei'),
      unbekannt: UNBEKANNT,
      kaputt: 'kaputt',
      leer: undefined,
      abgelaufen: ids.get('oeffentlich|abgelaufen|frei'),
      gesperrt: ids.get('oeffentlich|aktiv|gesperrt'),
    };
    for (const b of [null, F]) {
      for (const [name, id] of Object.entries(faelle)) {
        const r = await detailAntwort(db, id, b);
        assert.equal(r.status, 404, `${name} / ${b}`);
        assert.equal(JSON.stringify(r.body), JSON.stringify(NICHT_GEFUNDEN), `${name} / ${b}`);
      }
    }
  });

  test('Gegenprobe: ohne idPruefen wirft Postgres 22P02, die Antwort wäre 400/500 statt 404', async () => {
    await assert.rejects(pool.query('SELECT 1 FROM eintraege WHERE id = $1', ['kaputt']), { code: '22P02' });
  });

  test('Gast sieht keine Autor-ID, Angemeldete schon; Name je Profilstufe', async () => {
    const k = ids.get('oeffentlich|aktiv|frei');
    const gast = await detailAntwort(db, k, null) as { body: { autor: Record<string, unknown> } };
    assert.deepEqual(gast.body.autor, { anzeigename: null, bildId: null }, 'Annas Profil ist "angemeldet"');
    const fremd = await detailAntwort(db, k, F) as { body: { autor: Record<string, unknown>; mein: boolean } };
    assert.deepEqual(fremd.body.autor, { id: A, anzeigename: 'Anna', bildId: null });
    assert.equal(fremd.body.mein, false);
    for (const e of await liste(db, null)) assert.ok(!('id' in e.autor), 'keine Autor-ID in der Gästeliste');
  });
});

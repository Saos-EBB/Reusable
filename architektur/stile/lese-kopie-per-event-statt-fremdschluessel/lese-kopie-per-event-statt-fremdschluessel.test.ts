/*
 * Test zu lese-kopie-per-event-statt-fremdschluessel.ts: zwei Module mit je eigener Kopie, ein In-Memory-Bus
 * Wozu:      Zeigt mit echtem Postgres, dass die Hörer idempotent sind, die Sperre ihr bis selbst auswertet,
 *            'privat' die Kopie löscht und konto.geloescht in jedem Modul alles zu der Person entfernt.
 * Ablauf:    1. Schemas demo_lk_board und demo_lk_chat anlegen, in beide dieselbe .sql einspielen.
 *            2. Je Modul ein Pool mit eigenem search_path; beide melden spiegelHoerer() am Bus an.
 *            3. Fälle unten; am Ende beide Schemas wieder löschen.
 * Herkunft:  wie lese-kopie-per-event-statt-fremdschluessel.ts (Saos' myWebLib, module/chat, board, matching, profil)
 * Braucht:   Node 22.6+ (Typ-Stripping), npm-Paket pg 8, eine Wegwerf-Datenbank (PostgreSQL 13+)
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=127.0.0.1 PGPORT=55411 PGUSER=postgres PGPASSWORD=wegwerf \
 *              node --test lese-kopie-per-event-statt-fremdschluessel.test.ts
 *            Läuft nur mit SNIPPET_DEMO=1 (sonst übersprungen) und nur in den Schemas demo_lk_*; legt sie an und löscht sie.
 * Geprüft:   ja, am 2026-12-17 mit Node 26.15 (node --test), pg 8.23.1, PostgreSQL 16.16 im Wegwerf-Container
 *            postgres:16-alpine: 6 Tests grün; ohne SNIPPET_DEMO=1 übersprungen. Gegenprobe: ohne "bis > now()"
 *            3 rot, ohne das Löschen bei 'privat' 1 rot (CHECK greift). tsc 7.0.2 --noEmit --strict --module
 *            nodenext --allowImportingTsExtensions --erasableSyntaxOnly (package.json "type": "module") ohne Fehler
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import {
  beitraegeMitAutor, beitragSchreiben, InMemoryBus, istGesperrt, spiegelHoerer,
} from './lese-kopie-per-event-statt-fremdschluessel.ts';

const AN = process.env.SNIPPET_DEMO === '1';
const SCHEMAS = ['demo_lk_board', 'demo_lk_chat'] as const;
const SQL = readFileSync(new URL('./lese-kopie-per-event-statt-fremdschluessel.sql', import.meta.url), 'utf8');

const BEA = '00000000-0000-4000-8000-00000000000b';
const TOM = '00000000-0000-4000-8000-00000000000c';
const BILD = '00000000-0000-4000-8000-0000000000f1';

describe('Lese-Kopie per Event', { skip: AN ? false : 'nur mit SNIPPET_DEMO=1 gegen eine Wegwerf-DB' }, () => {
  const admin = new pg.Pool(); // PGHOST/PGPORT/PGUSER/PGPASSWORD aus der Umgebung
  const pools = {} as Record<(typeof SCHEMAS)[number], pg.Pool>;
  const bus = new InMemoryBus();
  const board = () => pools.demo_lk_board;
  const chat = () => pools.demo_lk_chat;
  const zaehlen = async (p: pg.Pool, tabelle: string) =>
    Number((await p.query(`SELECT count(*) AS n FROM ${tabelle}`)).rows[0].n);

  before(async () => {
    for (const s of SCHEMAS) {
      if (!s.startsWith('demo_')) throw new Error('nur Schemas demo_*');
      await admin.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
      await admin.query(`CREATE SCHEMA ${s}`);
      pools[s] = new pg.Pool({ options: `-c search_path=${s}` });
      await pools[s].query(SQL);
      bus.hoeren(s, spiegelHoerer(pools[s]));
    }
  });

  after(async () => {
    for (const s of SCHEMAS) {
      await pools[s]?.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
    }
    await admin.end();
  });

  test('kein Fremdschlüssel aus den Modul-Schemas heraus', async () => {
    const { rows } = await admin.query(
      `SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE c.contype = 'f' AND n.nspname = ANY ($1)`, [SCHEMAS]);
    assert.equal(rows[0].n, 0);
  });

  test('profil.geaendert zweimal zugestellt: dieselbe Kopie in beiden Modulen', async () => {
    const ev = { id: BEA, anzeigename: 'Bea', bildMedienId: BILD, sichtbarkeit: 'oeffentlich' } as const;
    await bus.senden('profil.geaendert', ev, { mal: 2 });
    for (const p of [board(), chat()]) {
      const { rows } = await p.query('SELECT anzeigename, bild_medien_id, sichtbarkeit FROM personen');
      assert.deepEqual(rows, [{ anzeigename: 'Bea', bild_medien_id: BILD, sichtbarkeit: 'oeffentlich' }]);
    }
    // Änderung überschreibt alle Felder (auch Bild -> null), wieder doppelt.
    await bus.senden('profil.geaendert', { ...ev, anzeigename: 'Bea B.', bildMedienId: null, sichtbarkeit: 'angemeldet' }, { mal: 2 });
    const { rows } = await chat().query('SELECT anzeigename, bild_medien_id, sichtbarkeit FROM personen');
    assert.deepEqual(rows, [{ anzeigename: 'Bea B.', bild_medien_id: null, sichtbarkeit: 'angemeldet' }]);
  });

  test('Sperre: bis NULL und Zukunft aktiv, Vergangenheit nicht; entsperrt doppelt ist harmlos', async () => {
    const tag = 24 * 3600 * 1000;
    await bus.senden('moderation.gesperrt', { id: TOM, bis: null }, { mal: 2 });
    assert.equal(await istGesperrt(board(), TOM), true, 'bis NULL = unbefristet');
    await assert.rejects(beitragSchreiben(board(), TOM, 'hallo'), /gesperrt/);

    await bus.senden('moderation.gesperrt', { id: TOM, bis: new Date(Date.now() + tag).toISOString() });
    assert.equal(await istGesperrt(chat(), TOM), true, 'bis morgen');

    // Abgelaufen: kein Event nötig, die Abfrage wertet bis selbst aus. Die Zeile bleibt stehen.
    await bus.senden('moderation.gesperrt', { id: TOM, bis: new Date(Date.now() - tag).toISOString() });
    assert.equal(await istGesperrt(board(), TOM), false, 'bis gestern');
    assert.equal(await zaehlen(board(), 'sperren'), 1);
    await beitragSchreiben(board(), TOM, 'wieder da');

    await bus.senden('moderation.gesperrt', { id: TOM, bis: null });
    await bus.senden('moderation.entsperrt', { id: TOM }, { mal: 2 });
    assert.equal(await istGesperrt(board(), TOM), false);
    assert.equal(await zaehlen(chat(), 'sperren'), 0);
  });

  test("'privat' löscht die Kopie, der Beitrag bleibt mit Autor 'unbekannt'", async () => {
    await beitragSchreiben(board(), BEA, 'Fahrrad zu verschenken');
    let liste = await beitraegeMitAutor(board());
    assert.equal(liste.find((b) => b.text === 'Fahrrad zu verschenken')?.autor, 'Bea B.');

    await bus.senden('profil.geaendert', { id: BEA, anzeigename: 'Bea B.', bildMedienId: null, sichtbarkeit: 'privat' }, { mal: 2 });
    assert.equal(await zaehlen(board(), 'personen'), 0);
    assert.equal(await zaehlen(chat(), 'personen'), 0);
    liste = await beitraegeMitAutor(board());
    assert.equal(liste.find((b) => b.text === 'Fahrrad zu verschenken')?.autor, null);

    // Wieder öffentlich: das nächste profil.geaendert füllt die Kopie neu.
    await bus.senden('profil.geaendert', { id: BEA, anzeigename: 'Bea', bildMedienId: null, sichtbarkeit: 'oeffentlich' });
    assert.equal(await zaehlen(chat(), 'personen'), 1);
  });

  test('konto.geloescht leert in jedem Modul eigene Daten und alle Kopien, zweimal zugestellt ohne Fehler', async () => {
    await bus.senden('profil.geaendert', { id: TOM, anzeigename: 'Tom', bildMedienId: null, sichtbarkeit: 'angemeldet' });
    await bus.senden('moderation.gesperrt', { id: BEA, bis: null });
    await beitragSchreiben(chat(), TOM, 'bleibt');

    await bus.senden('konto.geloescht', { id: BEA }, { mal: 2 });
    for (const p of [board(), chat()]) {
      for (const t of ['personen', 'sperren', 'beitraege']) {
        const { rows } = await p.query(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [BEA]);
        assert.equal(rows[0].n, 0, `${t} enthält noch Bea`);
      }
    }
    // Andere Personen bleiben unberührt.
    assert.equal(await zaehlen(board(), 'personen'), 1);
    assert.deepEqual((await beitraegeMitAutor(chat())).map((b) => b.autor), ['Tom']);
  });

  test('ungültige Payload wird abgewiesen, nichts geschrieben', async () => {
    await assert.rejects(bus.senden('moderation.gesperrt', { id: 'kein-uuid', bis: null }), /keine uuid/);
    await assert.rejects(bus.senden('moderation.gesperrt', { id: TOM, bis: 'morgen' }), /bis/);
    assert.equal(await zaehlen(board(), 'sperren'), 0);
  });
});

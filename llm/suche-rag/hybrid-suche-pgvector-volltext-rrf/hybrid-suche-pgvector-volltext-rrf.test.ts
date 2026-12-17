/*
 * Prüfungen zu hybrid-suche-pgvector-volltext-rrf.ts (node --test)
 * Ohne SNIPPET_DEMO=1 laufen nur die reinen Funktionen (teile, rrf), ohne Datenbank.
 * Mit SNIPPET_DEMO=1 und PG*-Umgebung: Schema demo_hybrid anlegen, die .sql darin einspielen (Dimension 4 statt
 * 1024, feste Fake-Embeddings statt Modell), prüfen, Schema wieder löschen. Nur gegen eine Wegwerf-Datenbank,
 * in der die Extension vector schon angelegt ist (.superuser.sql).
 * Geprüft:   ja, am 2026-12-17, siehe Kopf der .ts
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import {
  embeddingsNachziehen, legeDokumentAn, rrf, suche, teile, VEKTOR_SQL, type EmbedFn,
} from './hybrid-suche-pgvector-volltext-rrf.ts';

describe('teile (ohne Datenbank)', () => {
  const text = [
    'Erster Absatz mit ein paar Wörtern darin.',
    'Zweiter Absatz, etwas länger als der erste und mit Komma.',
    'Dritter Absatz.\r\n\r\nVierter Absatz nach Windows-Zeilenende.',
    'Ein sehr langer Absatz ' + 'wort '.repeat(30) + 'Ende.',
  ].join('\n\n');

  test('Überlappung kommt vom Ende des vorigen Chunks und beginnt an einer Wortgrenze', () => {
    const groesse = 60;
    const ueberlappung = 20;
    const ohne = teile(text, groesse, 0);
    const mit = teile(text, groesse, ueberlappung);
    assert.equal(mit.length, ohne.length);
    assert.ok(ohne.length >= 4);
    assert.equal(mit[0], ohne[0]);
    for (let i = 1; i < mit.length; i++) {
      const vorher = ohne[i - 1]!;
      assert.ok(mit[i]!.endsWith(ohne[i]!), `Chunk ${i} endet mit seinem eigenen Inhalt`);
      const kopf = mit[i]!.slice(0, mit[i]!.length - ohne[i]!.length).replace(/\n\n$/, '');
      assert.ok(kopf.length > 0 && kopf.length <= ueberlappung, `Überlappung ${i}: "${kopf}"`);
      assert.ok(vorher.endsWith(kopf), `Überlappung ${i} ist das Ende von Chunk ${i - 1}`);
      const davor = vorher[vorher.length - kopf.length - 1];
      assert.ok(davor === undefined || /\s/.test(davor), `Überlappung ${i} beginnt nicht mitten im Wort`);
      assert.ok(mit[i]!.length <= groesse + ueberlappung + 2);
    }
    // Ohne Überlappung geht kein Wort verloren und keins kommt doppelt
    assert.deepEqual(ohne.join(' ').split(/\s+/), text.split(/\s+/));
    assert.ok(ohne.every((c) => c.length <= groesse));
  });

  test('Absatz ohne Leerzeichen wird hart geteilt, Überlappung >= Größe wird abgelehnt', () => {
    assert.deepEqual(teile('x'.repeat(25), 10, 0), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
    // Vorheriger Chunk ist ein einziges Wort: keine Wortgrenze, also keine Überlappung
    assert.deepEqual(teile('x'.repeat(25), 10, 4), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
    assert.throws(() => teile('a', 10, 10), RangeError);
  });
});

describe('rrf (ohne Datenbank)', () => {
  const t = (id: string) => ({ id });
  test('Treffer in beiden Listen schlägt Platz 1 in nur einer Liste', () => {
    // C ist in beiden Listen Zweiter: 2/62 > 1/61
    const ergebnis = rrf([[t('A'), t('C')], [t('B'), t('C')]], 10).map((x) => x.id);
    assert.deepEqual(ergebnis, ['C', 'A', 'B']);
  });
  test('Gleichstand: erste Liste zuerst; anzahl schneidet ab; leere Listen', () => {
    assert.deepEqual(rrf([[t('A')], [t('B')]], 10).map((x) => x.id), ['A', 'B']);
    assert.deepEqual(rrf([[t('A'), t('B'), t('C')], []], 2).map((x) => x.id), ['A', 'B']);
    assert.deepEqual(rrf([[], []], 5), []);
  });
});

const MIT_DB = process.env.SNIPPET_DEMO === '1';
const SCHEMA = 'demo_hybrid';
const DIM = 4;

describe('Suche in Postgres (SNIPPET_DEMO=1)', { skip: MIT_DB ? false : 'nur mit SNIPPET_DEMO=1 und Wegwerf-DB' }, () => {
  const BEN = '00000000-0000-4000-8000-00000000000b';
  const ANNA = '00000000-0000-4000-8000-00000000000a';
  const FRAGE = 'Wie hoch ist die Kaution im Mietvertrag?';
  const Q = [1, 0, 0, 0];
  // Feste Fake-Embeddings: Text -> Vektor. Annas private Chunks liegen alle näher an der Frage als Bens Chunk C.
  const FEST: Record<string, number[]> = {
    'Übergabeprotokoll der Wohnung mit Zählerständen.': [1, 0, 0, 0], // A: Vektor Platz 1, kein Fragewort
    'Der Mietvertrag liegt im Ordner.': [0.9, 0.3, 0, 0], // C: Vektor Platz 2, ein Fragewort
    'Kaution: drei Monatsmieten laut Mietvertrag.': [0, 1, 0, 0], // B: Vektor zu fern, zwei Fragewörter
    'Hausordnung: Ruhezeiten ab 22 Uhr.': [0, 0, 1, 0], // P: Annas freigegebenes Dokument
  };
  let aufrufe = 0;
  const embed: EmbedFn = async (texte) => {
    aufrufe++;
    return texte.map((s) => {
      const g = /^Geheim (\d+):/.exec(s);
      if (g) return [1, 0, 0, 0.001 * (Number(g[1]) + 1)];
      const v = FEST[s];
      if (!v) throw new Error(`kein Fake-Embedding für: ${s}`);
      return v;
    });
  };

  const admin = new pg.Pool();
  // search_path: Tabellen in demo_hybrid, Typ und Operator <=> von pgvector in public.
  // enable_seqscan/enable_sort=off: bei 200 Zeilen sortiert der Planer sonst lieber exakt (Seq Scan oder Index auf
  // dokument_id + Sort), und der HNSW-Fall mit Filter wäre ungeprüft. Ab einigen tausend Chunks wählt er HNSW von selbst.
  const pool = new pg.Pool({ options: `-c search_path=${SCHEMA},public -c enable_seqscan=off -c enable_sort=off` });
  const ids: Record<string, string> = {};
  const chunkId = async (dok: string) =>
    (await pool.query<{ id: string }>('SELECT id FROM chunk WHERE dokument_id = $1 ORDER BY nr LIMIT 1', [ids[dok]])).rows[0]!.id;

  before(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    const sql = (await readFile(new URL('./hybrid-suche-pgvector-volltext-rrf.sql', import.meta.url), 'utf8'))
      .replace('public.vector(1024)', `public.vector(${DIM})`);
    await pool.query(sql);

    for (const [k, titel, besitzer, freigabe, text] of [
      ['A', 'Übergabe', BEN, false, 'Übergabeprotokoll der Wohnung mit Zählerständen.'],
      ['C', 'Ablage', BEN, false, 'Der Mietvertrag liegt im Ordner.'],
      ['B', 'Kaution', BEN, false, 'Kaution: drei Monatsmieten laut Mietvertrag.'],
      ['P', 'Hausordnung', ANNA, true, 'Hausordnung: Ruhezeiten ab 22 Uhr.'],
    ] as const) {
      ids[k] = await legeDokumentAn(pool, { titel, besitzer, freigabe, text });
      assert.equal(await embeddingsNachziehen(pool, ids[k]!, embed, { dimension: DIM }), 'fertig');
    }
    // Annas privates Dokument: 200 Absätze, jeder ein eigener Chunk (groesse 50, ohne Überlappung),
    // alle mit beiden Fragewörtern und näher an der Frage als C
    const geheim = Array.from({ length: 200 }, (_, i) => `Geheim ${i}: Kaution und Mietvertrag von Anna.`).join('\n\n');
    ids.G = await legeDokumentAn(pool, { titel: 'Privat', besitzer: ANNA, text: geheim }, { groesse: 50, ueberlappung: 0 });
    aufrufe = 0;
    assert.equal(await embeddingsNachziehen(pool, ids.G, embed, { dimension: DIM, batch: 16 }), 'fertig');
    assert.equal(aufrufe, 13, '200 Chunks in Batches zu 16');
    // Bens Entwurf ohne Embeddings: Status bleibt neu, darf nicht gefunden werden
    ids.N = await legeDokumentAn(pool, { titel: 'Entwurf', besitzer: BEN, text: 'Mietvertrag Entwurf Kaution' });
    await pool.query(`ANALYZE dokument; ANALYZE chunk`);
  });

  after(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
    await admin.end();
  });

  test('Batches: kein Chunk ohne Embedding mehr; falsche Dimension -> fehler', async () => {
    const offen = await pool.query('SELECT 1 FROM chunk WHERE dokument_id = $1 AND embedding IS NULL', [ids.G]);
    assert.equal(offen.rowCount, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM chunk WHERE dokument_id = $1', [ids.G])).rows[0].n, 200);
    const kaputt = await legeDokumentAn(pool, { titel: 'Kaputt', besitzer: BEN, text: 'Übergabeprotokoll der Wohnung mit Zählerständen.' });
    assert.equal(await embeddingsNachziehen(pool, kaputt, async (t) => t.map(() => [1, 0, 0]), { dimension: DIM }), 'fehler');
    assert.equal((await pool.query('SELECT status FROM dokument WHERE id = $1', [kaputt])).rows[0].status, 'fehler');
  });

  test('Ben: RRF-Reihenfolge C, A, B; Annas privates Dokument und der Entwurf tauchen nie auf', async () => {
    const treffer = await suche(pool, { id: BEN, alle: false }, FRAGE, Q, { topK: 8 });
    const erwartet = [await chunkId('C'), await chunkId('A'), await chunkId('B')];
    assert.deepEqual(treffer.map((t) => t.id), erwartet);
    assert.ok(treffer.every((t) => t.dokument_id !== ids.G && t.dokument_id !== ids.N));
  });

  test('Ohne iterative_scan verdrängen fremde Chunks den sichtbaren Vektortreffer C', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const plan = (await c.query(`EXPLAIN ${VEKTOR_SQL}`, [BEN, false, '[1,0,0,0]', 0.5, 8])).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, /chunk_embedding/, 'Abfrage nutzt den HNSW-Index');
      await c.query('SET LOCAL hnsw.iterative_scan = off');
      const ohne = (await c.query(VEKTOR_SQL, [BEN, false, '[1,0,0,0]', 0.5, 8])).rows.map((r) => r.id);
      await c.query('SET LOCAL hnsw.iterative_scan = relaxed_order');
      const mit = (await c.query(VEKTOR_SQL, [BEN, false, '[1,0,0,0]', 0.5, 8])).rows.map((r) => r.id);
      await c.query('COMMIT');
      assert.deepEqual(mit, [await chunkId('A'), await chunkId('C')]);
      assert.ok(!ohne.includes(await chunkId('C')), `ohne iterative_scan: ${ohne.length} Treffer`);
    } finally {
      c.release();
    }
  });

  test('Freigegebenes fremdes Dokument ist sichtbar; Recht "alle" sieht auch Privates', async () => {
    const hausordnung = await suche(pool, { id: BEN, alle: false }, 'Wann sind Ruhezeiten?', [0, 0, 1, 0]);
    assert.deepEqual(hausordnung.map((t) => t.dokument_id), [ids.P]);
    const anna = await suche(pool, { id: ANNA, alle: false }, FRAGE, Q, { topK: 8 });
    assert.ok(anna.length === 8 && anna.every((t) => t.dokument_id === ids.G));
    const alle = await suche(pool, { id: BEN, alle: true }, FRAGE, Q, { topK: 8 });
    assert.ok(alle.some((t) => t.dokument_id === ids.G));
    assert.ok(alle.every((t) => t.dokument_id !== ids.N), 'Status neu bleibt auch für "alle" unsichtbar');
  });

  test('Volltext verknüpft per ODER: ein einziges passendes Wort reicht', async () => {
    // Vektor weit weg von allem, also zählt nur der Volltext. "Ordner" steht nur in C, "Zebra" nirgends.
    const t = await suche(pool, { id: BEN, alle: false }, 'Zebra im Ordner', [0, 0, 0, 1]);
    assert.deepEqual(t.map((x) => x.titel), ['Ablage']);
  });
});

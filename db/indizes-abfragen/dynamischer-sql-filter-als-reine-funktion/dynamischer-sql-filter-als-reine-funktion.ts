/*
 * Listen-Filter als reine Funktion bauen (WHERE, Parameter, ORDER BY)
 * Wozu:      Eine Liste mit optionalen Filtern (Suche, Kategorie, Preis, Sortierung) braucht dynamisches
 *            SQL. Baut man es in einer reinen Funktion, die nur Text und Parameter liefert, lässt sich
 *            die Filterlogik ohne Datenbank testen, und es gibt genau eine Stelle, an der
 *            Nutzereingaben ins SQL kommen: als Parameter, nie als Text.
 * Ablauf:    1. buildProductFilter(query) sammelt Bedingungen; jeder Wert wandert in params, im SQL
 *               steht nur $1, $2, ... (Nummer = params.length nach dem push).
 *            2. Die Sortierung kommt aus einer festen Tabelle (Whitelist), mit id als letztem Schlüssel.
 *            3. listProducts() holt Treffer, Gesamtzahl und Facetten parallel. Facetten werden über
 *               ALLE aktiven Artikel gerechnet, nicht über die gefilterten.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop.service.ts (buildProductFilter, listProducts),
 *            shop-orders-admin.service.ts (listOrders, Zählung pro Status)
 * Braucht:   für die reine Funktion nichts; für die Liste PostgreSQL 16 und npm-Paket pg 8
 * Starten:   SNIPPET_DEMO=1 node dynamischer-sql-filter-als-reine-funktion.ts       (nur die reine Funktion)
 *            npm i pg && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_filter node dynamischer-sql-filter-als-reine-funktion.ts
 *            Ohne SNIPPET_DEMO=1 (oder beim Import) läuft nichts; die Datenbank-Demo arbeitet im Schema demo_filter.
 * Geprüft:   ja, am 2026-11-15 mit node dynamischer-sql-filter-als-reine-funktion.ts, ohne und mit PGDATABASE
 *            (PostgreSQL 16, pg 8), und tsc --noEmit --strict; am 2026-11-22 ohne PGDATABASE und mit tsc.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

type Sort = 'price_asc' | 'price_desc' | 'newest';

export interface ListQuery {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: Sort;
  page?: number;
  limit?: number;
}

// ORDER BY lässt sich nicht parametrisieren ($1 wäre dort ein konstanter Wert, keine Spalte).
// Deshalb nie Nutzereingabe einsetzen, sondern in einer festen Tabelle nachschlagen. `p.id` am
// Ende macht die Reihenfolge eindeutig: ohne Tiebreaker können Zeilen mit gleichem Preis
// zwischen zwei Seiten springen oder doppelt erscheinen.
const ORDER_BY: Record<Sort, string> = {
  price_asc: 'p.price_cents ASC, p.id',
  price_desc: 'p.price_cents DESC, p.id',
  newest: 'p.created_at DESC, p.id',
};

/** In LIKE/ILIKE sind % und _ Platzhalter und \ das Escape-Zeichen. In der Eingabe sind sie Text. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}

export function buildProductFilter(query: ListQuery): { where: string; params: unknown[]; orderBy: string } {
  const conditions = ['p.active']; // feste Bedingungen ohne Parameter
  const params: unknown[] = [];
  // Platzhalternummer aus params.length ableiten statt von Hand zählen: Bedingungen lassen sich
  // dann beliebig ergänzen oder weglassen, ohne dass Nummern verrutschen.
  const add = (sql: (n: string) => string, value: unknown) => {
    params.push(value);
    conditions.push(sql(`$${params.length}`));
  };
  const q = query.q?.trim();
  if (q) add((n) => `p.title ILIKE ${n}`, `%${escapeLike(q)}%`);
  if (query.category) add((n) => `p.category = ${n}`, query.category);
  // !== undefined statt truthy: 0 ist ein gültiger Preis.
  if (query.minPrice !== undefined) add((n) => `p.price_cents >= ${n}`, query.minPrice);
  if (query.maxPrice !== undefined) add((n) => `p.price_cents <= ${n}`, query.maxPrice);
  // Unbekannter sort-Wert (z. B. direkt aus der URL): auf den Standard fallen, nicht undefined ins SQL.
  // Object.hasOwn statt `ORDER_BY[sort] ?? …`: sonst liefert sort=constructor oder toString eine geerbte
  // Funktion, deren Quelltext dann im ORDER BY steht.
  const sort = query.sort ?? 'newest';
  const orderBy = Object.hasOwn(ORDER_BY, sort) ? ORDER_BY[sort] : ORDER_BY.newest;
  return { where: conditions.join(' AND '), params, orderBy };
}

/** Minimaler Ausschnitt eines DB-Clients (pg.Pool passt). */
interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/** Ganze Zahl in [min, max]; NaN, Brüche und fehlende Werte ergeben den Standard bzw. werden gekürzt. */
export function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.trunc(value as number) : fallback;
  return Math.min(Math.max(n, min), max);
}

export async function listProducts(db: Db, query: ListQuery) {
  const { where, params, orderBy } = buildProductFilter(query);
  // limit=0 oder -5 aus der URL: LIMIT -5 ist ein SQL-Fehler, 0 eine leere Seite. Darum mindestens 1.
  const limit = clampInt(query.limit, 24, 1, 100);
  const page = clampInt(query.page, 1, 1, 10_000); // Obergrenze: OFFSET 10^9 zwingt die DB, alles zu lesen
  const [items, count, categories] = await Promise.all([
    db.query(
      `SELECT p.id, p.title, p.category, p.price_cents FROM products p
        WHERE ${where} ORDER BY ${orderBy}
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    ),
    // count(*) ist bigint; der pg-Treiber liefert bigint als String ("3"). ::int macht eine Zahl daraus.
    db.query(`SELECT count(*)::int AS total FROM products p WHERE ${where}`, params),
    // Facetten ohne die Filter des Nutzers: sonst verschwinden die anderen Kategorien, sobald eine
    // gewählt ist, und man kann nicht mehr wechseln.
    db.query(`SELECT category, count(*)::int AS count FROM products WHERE active GROUP BY category ORDER BY category`),
  ]);
  return { items: items.rows, total: count.rows[0].total as number, page, limit, facets: { categories: categories.rows } };
}

/** Zählung pro Status in einer Abfrage statt einer Abfrage je Status. */
export async function countByCategory(db: Db): Promise<Record<string, number>> {
  const { rows } = await db.query(`SELECT category, count(*)::int AS n FROM products GROUP BY category`);
  return Object.fromEntries(rows.map((r: { category: string; n: number }) => [r.category, r.n]));
}

// ---- Demo ------------------------------------------------------------------------------------
// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import (listProducts, buildProductFilter)
// führt nichts aus, auch wenn PGDATABASE gesetzt ist. Die Datenbank-Demo nutzt ein eigenes Schema.
async function demo(): Promise<void> {
  // ---- Demo 1: die reine Funktion, ohne Datenbank ----------------------------------------------
  assert.deepEqual(buildProductFilter({}), { where: 'p.active', params: [], orderBy: 'p.created_at DESC, p.id' });

  const f = buildProductFilter({ q: ' 50%_off ', category: 'hats', minPrice: 0, sort: 'price_asc' });
  assert.equal(f.where, 'p.active AND p.title ILIKE $1 AND p.category = $2 AND p.price_cents >= $3');
  assert.deepEqual(f.params, ['%50\\%\\_off%', 'hats', 0]);
  assert.equal(f.orderBy, 'p.price_cents ASC, p.id');

  // Böse Eingaben landen nur in params, nie im SQL-Text.
  const evil = buildProductFilter({ q: "'; DROP TABLE products; --", sort: 'id; DROP TABLE x' as Sort });
  assert.ok(!evil.where.includes('DROP') && !evil.orderBy.includes('DROP'));
  for (const inherited of ['constructor', 'toString', '__proto__']) {
    assert.equal(buildProductFilter({ sort: inherited as Sort }).orderBy, 'p.created_at DESC, p.id');
  }
  assert.deepEqual([clampInt(0, 24, 1, 100), clampInt(-5, 24, 1, 100), clampInt(NaN, 24, 1, 100), clampInt(2.7, 24, 1, 100), clampInt(999, 24, 1, 100)], [1, 1, 24, 2, 100]);

  // ---- Demo 2: gegen PostgreSQL, wenn eine Datenbank angegeben ist -----------------------------
  if (process.env.PGDATABASE) {
    const { default: pg } = await import('pg');
    // Eigenes Schema: TRUNCATE und CREATE treffen nie die echte Tabelle products der Anwendung.
    const admin = new pg.Pool();
    await admin.query('CREATE SCHEMA IF NOT EXISTS demo_filter');
    const pool = new pg.Pool({ options: '-c search_path=demo_filter' });
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS products (
          id serial PRIMARY KEY, title text NOT NULL, category text NOT NULL,
          price_cents integer NOT NULL, active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        TRUNCATE products RESTART IDENTITY;
        INSERT INTO products (title, category, price_cents, active) VALUES
          ('Wollmütze rot', 'hats', 2500, true), ('Wollmütze blau', 'hats', 2500, true),
          ('Schal 100% Wolle', 'scarves', 4000, true), ('Schal 100 Prozent', 'scarves', 3000, true),
          ('Altes Modell', 'hats', 1000, false);
      `);
      const hats = await listProducts(pool, { category: 'hats', sort: 'price_asc', limit: 1, page: 2 });
      assert.equal(hats.total, 2); // Zahl, nicht "2"
      assert.equal(hats.items[0].title, 'Wollmütze blau'); // gleicher Preis: id entscheidet, Seite 2 ist stabil
      assert.deepEqual(hats.facets.categories, [
        { category: 'hats', count: 2 },
        { category: 'scarves', count: 2 }, // bleibt sichtbar, obwohl nach hats gefiltert ist
      ]);
      // "%" in der Suche ist Text: findet nur den Titel mit Prozentzeichen.
      assert.deepEqual((await listProducts(pool, { q: '100%' })).items.map((i) => i.title), ['Schal 100% Wolle']);
      assert.deepEqual(await countByCategory(pool), { hats: 3, scarves: 2 });
      console.log('ok (mit Datenbank)');
    } finally {
      await pool.query('DROP SCHEMA demo_filter CASCADE');
      await pool.end();
      await admin.end();
    }
  } else {
    console.log('ok (nur reine Funktion; PGDATABASE setzen für den Datenbankteil)');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}

/*
 * Fortlaufende Nummern ohne Lücken (Zählertabelle statt Sequenz), Anwendungsseite
 * Wozu:      Rechnungsnummern pro Jahr lückenlos vergeben, auch wenn mehrere Worker gleichzeitig
 *            Rechnungen ausstellen oder das Ausstellen mittendrin scheitert.
 * Ablauf:    1. Alles Langsame (PDF rendern) VOR der Transaktion erledigen.
 *            2. BEGIN, Zähler des Jahres per Upsert hochzählen (sperrt die Zählerzeile bis COMMIT).
 *            3. Rechnung mit der formatierten Nummer speichern, COMMIT.
 *            4. Bei Fehler ROLLBACK: der Zähler springt mit zurück, die Nummer wird neu vergeben.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.processor.ts (nextNumber, berlinYear),
 *            backend/src/modules/core/shop/shop-invoice.ts (invoiceNumber); YourBrand: gleiche Pfade
 * Braucht:   PostgreSQL 16, npm-Paket pg 8
 * Starten:   npm i pg && SNIPPET_DEMO=1 PGHOST=/var/run/postgresql PGDATABASE=ref_numbers node lueckenlose-nummern-zaehlertabelle.ts
 *            Die Demo läuft nur bei direktem Aufruf mit SNIPPET_DEMO=1 und im Schema demo_numbers; ein Import löscht nichts.
 * Geprüft:   ja, am 2026-11-15 mit node lueckenlose-nummern-zaehlertabelle.ts (PostgreSQL 16, pg 8) und tsc --noEmit --strict
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

type InvoiceKind = 'invoice' | 'credit_note';

/** RE-2026-000042 / ST-2026-000043: Rechnungen und Stornos teilen sich den Zähler. */
export function invoiceNumber(kind: InvoiceKind, year: number, no: number): string {
  return `${kind === 'invoice' ? 'RE' : 'ST'}-${year}-${String(no).padStart(6, '0')}`;
}

/** Geschäftsjahr in der Zeitzone des Verkäufers. getUTCFullYear() wäre an Silvester abends falsch. */
export function berlinYear(d: Date): number {
  return Number(d.toLocaleString('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric' }));
}

/** Muss auf dem Client der laufenden Transaktion aufgerufen werden, nie auf dem Pool. */
async function nextNumber(client: pg.PoolClient, at: Date): Promise<number> {
  const { rows } = await client.query<{ last_no: number }>(
    `INSERT INTO invoice_counters (year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = invoice_counters.last_no + 1
     RETURNING last_no`,
    [berlinYear(at)],
  );
  return rows[0].last_no;
}

export async function issueInvoice(
  pool: pg.Pool,
  kind: InvoiceKind,
  amountCents: number,
  at: Date,
  failAfterNumber = false, // nur für die Demo: Fehler nach der Nummernvergabe
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const number = invoiceNumber(kind, berlinYear(at), await nextNumber(client, at));
    if (failAfterNumber) throw new Error('Speichern gescheitert');
    await client.query(`INSERT INTO invoices (kind, invoice_number, amount_cents, issued_at) VALUES ($1, $2, $3, $4)`, [
      kind,
      number,
      amountCents,
      at,
    ]);
    await client.query('COMMIT');
    return number;
  } catch (err) {
    await client.query('ROLLBACK'); // gibt auch die Zählerzeile wieder frei
    throw err;
  } finally {
    client.release();
  }
}

// Läuft nur bei direktem Aufruf UND SNIPPET_DEMO=1; ein Import der Funktionen passiert nichts.
// Die Demo arbeitet in einem eigenen Schema demo_numbers (search_path), ihre TRUNCATE-Befehle treffen
// also nie die Tabellen der echten Anwendung; am Ende wird das Schema wieder gelöscht.
async function demo(): Promise<void> {
  const admin = new pg.Pool();
  await admin.query('CREATE SCHEMA IF NOT EXISTS demo_numbers');
  const pool = new pg.Pool({ options: '-c search_path=demo_numbers' }); // PGHOST/PGDATABASE/PGUSER aus der Umgebung
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS invoice_counters (year integer PRIMARY KEY, last_no integer NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS invoices (
        id bigserial PRIMARY KEY,
        kind text NOT NULL,
        invoice_number text NOT NULL UNIQUE,  -- zweite Sicherung neben dem Zähler
        amount_cents integer NOT NULL,
        issued_at timestamptz NOT NULL
      );
      TRUNCATE invoice_counters, invoices;
    `);
    const at = new Date('2026-06-01T10:00:00Z');

    // 20 parallele Aussteller, jeder dritte scheitert nach der Nummernvergabe.
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => issueInvoice(pool, i % 2 ? 'credit_note' : 'invoice', 100, at, i % 3 === 0)),
    );
    const issued = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    assert.equal(issued.length, 13);

    // Trotz der 7 Abbrüche sind die Nummern 1..13 lückenlos vergeben.
    const seqNos = issued.map((n) => Number(n.split('-')[2])).sort((a, b) => a - b);
    assert.deepEqual(seqNos, Array.from({ length: 13 }, (_, i) => i + 1));

    assert.equal(invoiceNumber('invoice', 2026, 42), 'RE-2026-000042');
    assert.equal(berlinYear(new Date('2026-12-31T23:30:00Z')), 2027); // in Berlin ist schon Neujahr
    console.log('ok', issued.slice(0, 3).join(' '));
  } finally {
    await pool.query('DROP SCHEMA demo_numbers CASCADE');
    await pool.end();
    await admin.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.SNIPPET_DEMO === '1') {
  await demo();
}

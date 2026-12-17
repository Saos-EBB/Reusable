/*
 * Tests zu laufzeit-einstellungen-whitelist-abweichung.ts
 * Starten:   npm i zod && node --test laufzeit-einstellungen-whitelist-abweichung.test.ts
 *            Postgres zusätzlich (nur Wegwerf-DB, legt Schema demo_einstellungen_ts an und löscht es):
 *            npm i zod pg && STF_TEST_PG=postgres://… node --test laufzeit-einstellungen-whitelist-abweichung.test.ts
 */
import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { Einstellungen, PgSpeicher, SpeicherImRam, type Speicher, type PgPool } from './laufzeit-einstellungen-whitelist-abweichung.ts'

// Basis-Config eines Moduls; titel und proSeite sind freigegeben, zahlungsAnbieter nicht.
const schema = z.object({
  titel: z.string().trim().min(1).default('Shop'),
  proSeite: z.number().int().min(1).max(100).default(20),
  zahlungsAnbieter: z.enum(['fake', 'stripe']).default('fake'),
}).strict()
const laufzeit = ['titel', 'proSeite'] as const
const roh = { titel: 'Laden', zahlungsAnbieter: 'stripe' }
const BASIS = { titel: 'Laden', proSeite: 20, zahlungsAnbieter: 'stripe' }

function aufbau(speicher: Speicher, o: { schema?: z.ZodType; jetzt?: () => number } = {}) {
  const logs: string[] = []
  const e = new Einstellungen({ speicher, jetzt: o.jetzt, log: (_s, n) => { logs.push(n) } })
  e.anmelden('shop', { schema: o.schema ?? schema, laufzeit, roh })
  return { e, logs }
}

describe('Laufzeit-Einstellungen (In-Memory-Speicher)', () => {
  const nutzer = randomUUID()

  test('ohne Abweichung: lesen() = geparste Basis; Whitelist mit unbekanntem Feld wirft beim Start', async () => {
    const { e } = aufbau(new SpeicherImRam())
    assert.deepEqual(await e.lesen('shop'), BASIS)
    assert.throws(() => new Einstellungen({ speicher: new SpeicherImRam() }).anmelden('x', { schema, laufzeit: ['gibtsnicht'], roh: {} }), /steht nicht im Schema/)
    assert.throws(() => new Einstellungen({ speicher: new SpeicherImRam() }).anmelden('x', { schema: z.string(), laufzeit: [], roh: {} }), /z.object/)
  })

  test('Feld außerhalb der Whitelist → 400, nichts gespeichert', async () => {
    const s = new SpeicherImRam()
    const { e } = aufbau(s)
    for (const werte of [{ zahlungsAnbieter: 'fake' }, { titel: 'Neu', zahlungsAnbieter: 'fake' }, JSON.parse('{"__proto__": 1}'), { constructor: 1 }, {}]) {
      const r = await e.handle('PUT', '/einstellungen/shop', { werte }, nutzer)
      assert.equal(r?.status, 400, JSON.stringify(werte))
    }
    const r = await e.handle('PUT', '/einstellungen/shop', { werte: { zahlungsAnbieter: 'fake' } }, nutzer)
    assert.deepEqual((r?.body as any).details, { erlaubt: ['titel', 'proSeite'] })
    assert.equal((await e.handle('PUT', '/einstellungen/gibtsnicht', { werte: { titel: 'x' } }, nutzer))?.status, 404)
    assert.equal((await e.handle('DELETE', '/einstellungen/shop/zahlungsAnbieter', undefined, nutzer))?.status, 400)
    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { titel: 'x' }, extra: 1 }, nutzer))?.status, 400)
    assert.equal(s.zeilen.size, 0)
    assert.equal(s.audit.length, 0)
  })

  test('ungültiger Wert → 400 mit Pfad; gültiger wird geparst gespeichert, Basis bleibt', async () => {
    const s = new SpeicherImRam()
    const { e } = aufbau(s)
    const r = await e.handle('PUT', '/einstellungen/shop', { werte: { proSeite: 500 } }, nutzer)
    assert.equal(r?.status, 400)
    assert.equal((r?.body as any).details[0].pfad, 'proSeite')
    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { titel: '   ' } }, nutzer))?.status, 400, 'nach trim leer')

    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { titel: '  Neuer Laden ', proSeite: 50 }, grund: 'Weihnachten' }, nutzer))?.status, 204)
    assert.deepEqual(await e.lesen('shop'), { titel: 'Neuer Laden', proSeite: 50, zahlungsAnbieter: 'stripe' }, 'sofort sichtbar im eigenen Prozess')
    assert.deepEqual(s.zeilen.get('shop'), { titel: 'Neuer Laden', proSeite: 50 }, 'nur die Abweichung, getrimmt')
    assert.deepEqual(roh, { titel: 'Laden', zahlungsAnbieter: 'stripe' }, 'Basis unverändert')
    assert.deepEqual(s.audit.map((a) => [a.nutzer, a.grund, a.details]), [
      [nutzer, 'Weihnachten', { titel: { alt: null, neu: 'Neuer Laden' }, proSeite: { alt: null, neu: 50 } }],
    ])
  })

  test('DELETE setzt ein Feld zurück auf die Basis, mit Audit alt → null', async () => {
    const s = new SpeicherImRam()
    const { e } = aufbau(s)
    await e.setzen('shop', { titel: 'X', proSeite: 7 }, nutzer)
    assert.equal((await e.handle('DELETE', '/einstellungen/shop/proSeite', undefined, nutzer))?.status, 204)
    assert.deepEqual(await e.lesen('shop'), { ...BASIS, titel: 'X' })
    assert.deepEqual(s.zeilen.get('shop'), { titel: 'X' })
    assert.deepEqual(s.audit.at(-1)?.details, { proSeite: { alt: 7, neu: null } })
  })

  test('Schema nach Update strenger → Warnung, die Basis gilt; gesperrtes Feld wird ignoriert', async () => {
    const s = new SpeicherImRam()
    await aufbau(s, { schema: schema.extend({ proSeite: z.number().int().min(1).max(500).default(20) }) }).e.setzen('shop', { proSeite: 300 }, nutzer)
    assert.deepEqual(s.zeilen.get('shop'), { proSeite: 300 })

    const { e, logs } = aufbau(s) // neuer Start mit max(100)
    assert.deepEqual(await e.lesen('shop'), BASIS)
    assert.ok(logs.some((l) => /passen nicht mehr/.test(l)))

    // Feld fällt aus der Whitelist: Zeile bleibt liegen, wirkt aber nicht.
    s.zeilen.set('shop', { zahlungsAnbieter: 'fake' })
    assert.deepEqual(await aufbau(s).e.lesen('shop'), BASIS)
  })

  test('zweiter Prozess sieht die Änderung erst nach 30 s', async () => {
    const s = new SpeicherImRam()
    let t = 1_000_000
    const a = aufbau(s, { jetzt: () => t }).e
    const b = aufbau(s, { jetzt: () => t }).e
    assert.equal((await b.lesen('shop')).proSeite, 20) // b cacht
    await a.setzen('shop', { proSeite: 42 }, nutzer)
    assert.equal((await a.lesen('shop')).proSeite, 42)
    t += 29_999
    assert.equal((await b.lesen('shop')).proSeite, 20)
    t += 1
    assert.equal((await b.lesen('shop')).proSeite, 42)
  })

  test('Lesen, das vor dem Schreiben startet, füllt den Cache nicht mit dem alten Stand', async () => {
    const s = new SpeicherImRam()
    let bremse = true
    let freigeben!: () => void
    const e = new Einstellungen({
      speicher: {
        alle: async () => { const w = await s.alle(); if (bremse) await new Promise<void>((r) => { freigeben = r }); return w },
        aendern: (x) => s.aendern(x),
      },
      log: () => {},
    })
    e.anmelden('shop', { schema, laufzeit, roh })
    const altLesen = e.lesen('shop')
    await new Promise((r) => setImmediate(r))
    bremse = false
    await e.setzen('shop', { proSeite: 9 }, nutzer)
    freigeben()
    assert.equal((await altLesen).proSeite, 20, 'der alte Aufruf bekommt den alten Stand')
    assert.equal((await e.lesen('shop')).proSeite, 9, 'danach gilt der neue Stand')
  })

  test('Audit scheitert → Änderung ist nicht gespeichert', async () => {
    const s = new SpeicherImRam()
    const { e } = aufbau(s)
    s.auditScheitert = true
    await assert.rejects(e.setzen('shop', { proSeite: 5 }, nutzer), /Audit/)
    assert.equal(s.zeilen.size, 0)
    assert.equal((await e.lesen('shop')).proSeite, 20)
  })

  test('GET: nur Whitelist-Felder mit Wert, Herkunft und JSON-Schema fürs Formular', async () => {
    const { e } = aufbau(new SpeicherImRam())
    await e.setzen('shop', { titel: 'Neu' }, nutzer)
    const r = await e.handle('GET', '/einstellungen', undefined, nutzer)
    const felder = (r?.body as any).module[0].felder
    assert.deepEqual(felder.map((f: any) => [f.feld, f.wert, f.ueberschrieben]), [['titel', 'Neu', true], ['proSeite', 20, false]])
    assert.deepEqual(felder[1].schema, { type: 'integer', minimum: 1, maximum: 100, default: 20 })
    assert.equal(felder[0].schema.minLength, 1)
  })
})

// ---------------------------------------------------------------- dieselben Kernfälle gegen Postgres
const PG = process.env.STF_TEST_PG
describe('Laufzeit-Einstellungen (Postgres)', { skip: !PG && 'STF_TEST_PG fehlt' }, () => {
  const SCHEMA = 'demo_einstellungen_ts'
  let admin: any
  let pool: any
  const nutzer = randomUUID()

  before(async () => {
    const { default: pg } = await import('pg')
    admin = new pg.Pool({ connectionString: PG, max: 1 })
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await admin.query(`CREATE SCHEMA ${SCHEMA}`)
    await admin.query(`SET search_path = ${SCHEMA}`)
    await admin.query(await readFile(new URL('./laufzeit-einstellungen-whitelist-abweichung.sql', import.meta.url), 'utf8'))
    pool = new pg.Pool({ connectionString: PG, options: `-c search_path=${SCHEMA}` })
  })
  after(async () => {
    await pool?.end()
    await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await admin?.end()
  })

  test('setzen, lesen, zurücksetzen, Audit mit Akteur aus der Transaktion', async () => {
    const { e } = aufbau(new PgSpeicher(pool))
    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { proSeite: 500 } }, nutzer))?.status, 400)
    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { zahlungsAnbieter: 'fake' } }, nutzer))?.status, 400)
    assert.equal((await e.handle('PUT', '/einstellungen/shop', { werte: { titel: ' Neu ', proSeite: 50 }, grund: 'Test' }, nutzer))?.status, 204)
    assert.deepEqual(await e.lesen('shop'), { titel: 'Neu', proSeite: 50, zahlungsAnbieter: 'stripe' })
    assert.deepEqual((await pool.query('SELECT feld, wert, geaendert_von FROM einstellungen ORDER BY feld')).rows,
      [{ feld: 'proSeite', wert: 50, geaendert_von: nutzer }, { feld: 'titel', wert: 'Neu', geaendert_von: nutzer }])
    assert.equal((await e.handle('DELETE', '/einstellungen/shop/proSeite', undefined, nutzer))?.status, 204)
    assert.equal((await e.lesen('shop')).proSeite, 20)
    const audit = (await pool.query('SELECT akteur, ziel, grund, details FROM audit ORDER BY id')).rows
    assert.deepEqual(audit, [
      { akteur: nutzer, ziel: 'shop', grund: 'Test', details: { titel: { alt: null, neu: 'Neu' }, proSeite: { alt: null, neu: 50 } } },
      { akteur: nutzer, ziel: 'shop', grund: null, details: { proSeite: { alt: 50, neu: null } } },
    ])
  })

  test('Audit scheitert → ROLLBACK, Einstellung nicht gespeichert', async () => {
    // Pool-Hülle, deren Audit-Aufruf wirft (wie eine fehlende Berechtigung auf audit_log).
    const kaputt: PgPool = {
      query: (sql, w) => pool.query(sql, w),
      connect: async () => {
        const c = await pool.connect()
        return { release: () => c.release(), query: (sql: string, w?: unknown[]) => (sql.includes('audit_log') ? Promise.reject(new Error('Audit nicht schreibbar')) : c.query(sql, w)) }
      },
    }
    const { e } = aufbau(new PgSpeicher(kaputt))
    await assert.rejects(e.setzen('shop', { proSeite: 77 }, nutzer), /Audit/)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM einstellungen WHERE feld = 'proSeite'")).rows[0].n, 0)
  })

  test('gespeicherter Wert passt nicht mehr → Basis und Warnung', async () => {
    await pool.query(`INSERT INTO einstellungen (modul, feld, wert) VALUES ('shop', 'proSeite', '"kaputt"')`)
    const { e, logs } = aufbau(new PgSpeicher(pool))
    assert.deepEqual(await e.lesen('shop'), BASIS)
    assert.ok(logs.some((l) => /passen nicht mehr/.test(l)))
  })
})

/*
 * Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen
 *
 * Wozu:      Eine Konfigdatei enthält eine Liste gleichartiger Einträge (hier: Suchanfragen pro Portal), die
 *            ein Mensch pflegt. Ein Tippfehler in einem von zwanzig Einträgen soll weder still verschluckt
 *            werden (`if (!keyword) continue`) noch den ganzen Lauf kosten. Jeder Adapter beschreibt seine
 *            Felder als Daten; daraus entstehen Prüfung, Warnung und das Formular der Einstellungsseite.
 * Ablauf:    1. Schema pro Adapter: Liste von Feldern (`key`, `required`, optional Hinweis zum Format).
 *            2. checkQuery(schema, query) liefert Probleme als Daten: `missing` oder `unknown`.
 *            3. describeProblem macht daraus Text; erst hier, damit Aufrufer auch auf die Art reagieren können.
 *            4. usableQueries filtert beim LAUF: fehlerhafte Einträge fallen mit Warnung heraus, der Rest läuft.
 *            5. validateSources prüft beim SPEICHERN streng: irgendein Problem → nichts wird geschrieben.
 *               Der Server prüft auch dann, wenn das Formular im Browser schon geprüft hat.
 * Herkunft:  eigenes Projekt (privat): lib/query-schema.ts, lib/config-store.ts (validateSources)
 * Braucht:   nichts (Node 22)
 * Starten:   node query-schema-pruefung-an-der-grenze.ts
 * Geprüft:   ja, am 2026-11-15 mit node query-schema-pruefung-an-der-grenze.ts (Node 22.23)
 */
import assert from 'node:assert/strict'

export type QueryField = { key: string; required?: boolean; format?: string }
export type Query = Record<string, string>
export type Adapter = { name: string; querySchema: QueryField[] }

// Probleme als Union-Typ statt als fertige Sätze: Tests vergleichen Daten, die Oberfläche kann ein
// fehlendes Feld rot markieren, und der Text lässt sich ändern, ohne dass etwas bricht.
export type QueryProblem =
  | { kind: 'missing'; key: string }
  | { kind: 'unknown'; key: string; expected: string[] }

/** Leeres Ergebnis = in Ordnung. */
export function checkQuery(schema: QueryField[], query: Query): QueryProblem[] {
  const known = schema.map((f) => f.key)
  const problems: QueryProblem[] = []
  for (const field of schema) {
    // Nur Leerzeichen zählt als fehlend: Sonst geht eine leere Suche an das Portal.
    if (field.required && !query[field.key]?.trim()) problems.push({ kind: 'missing', key: field.key })
  }
  for (const key of Object.keys(query)) {
    // Unbekannte Schlüssel sind fast immer Tippfehler ("locaton"). Still ignoriert würde die Anfrage
    // ohne Ortsfilter laufen und niemand wüsste, warum die Treffer nicht passen.
    if (!known.includes(key)) problems.push({ kind: 'unknown', key, expected: known })
  }
  return problems
}

export function describeProblem(p: QueryProblem): string {
  return p.kind === 'missing'
    ? `Pflichtfeld "${p.key}" fehlt`
    : `unbekannter Schlüssel "${p.key}", erwartet: ${p.expected.join(', ')}`
}

/**
 * Beim Lauf: nachsichtig. `warn` ist ein Parameter, damit Tests die Meldungen einsammeln können,
 * ohne console.warn zu überschreiben.
 */
export function usableQueries(adapter: Adapter, queries: Query[], warn: (msg: string) => void = console.warn): Query[] {
  return queries.filter((query, i) => {
    const problems = checkQuery(adapter.querySchema, query)
    if (problems.length === 0) return true
    warn(`[${adapter.name}] Anfrage ${i + 1} übersprungen: ${problems.map(describeProblem).join('; ')}`)
    return false
  })
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Beim Speichern: streng, und gegen `unknown`. Was aus dem Netz kommt, hat noch keinen Typ; erst die
 * Form prüfen (Objekt? Liste? alles Text?), dann das Schema. Die Registry ist die Wahrheit: Die Datei
 * konfiguriert nur Adapter, die es im Code gibt.
 */
export function validateSources(registry: Record<string, Adapter>, data: unknown): string[] {
  if (!isObject(data)) return ['Erwartet wird ein Objekt mit Portalnamen als Schlüssel.']
  const errors: string[] = []
  for (const [name, cfg] of Object.entries(data)) {
    const adapter = Object.hasOwn(registry, name) ? registry[name] : undefined
    if (!adapter) { errors.push(`"${name}" ist kein bekanntes Portal, bekannt sind: ${Object.keys(registry).join(', ')}`); continue }
    if (!isObject(cfg) || !Array.isArray(cfg.queries)) { errors.push(`"${name}": queries muss eine Liste sein.`); continue }
    cfg.queries.forEach((q: unknown, i: number) => {
      if (!isObject(q) || Object.values(q).some((v) => typeof v !== 'string')) {
        errors.push(`"${name}" Anfrage ${i + 1}: alle Werte müssen Text sein.`)
        return
      }
      for (const p of checkQuery(adapter.querySchema, q as Query)) errors.push(`"${name}" Anfrage ${i + 1}: ${describeProblem(p)}`)
    })
  }
  return errors
}

// ---------------------------------------------------------------- Demo
const jobs: Adapter = {
  name: 'jobs',
  querySchema: [{ key: 'keyword', required: true }, { key: 'location', format: 'Stadt oder PLZ' }],
}

assert.deepEqual(checkQuery(jobs.querySchema, { keyword: 'python', location: 'Wien' }), [])
assert.deepEqual(checkQuery(jobs.querySchema, { keyword: '   ', locaton: 'Wien' }), [
  { kind: 'missing', key: 'keyword' },
  { kind: 'unknown', key: 'locaton', expected: ['keyword', 'location'] },
])

const warnings: string[] = []
const usable = usableQueries(jobs, [{ keyword: 'python' }, { location: 'Graz' }, { keyword: 'java', location: 'Linz' }], (m) => warnings.push(m))
assert.deepEqual(usable, [{ keyword: 'python' }, { keyword: 'java', location: 'Linz' }]) // zwei von drei laufen
assert.deepEqual(warnings, ['[jobs] Anfrage 2 übersprungen: Pflichtfeld "keyword" fehlt'])

const registry = { jobs }
assert.deepEqual(validateSources(registry, { jobs: { queries: [{ keyword: 'python' }] } }), [])
assert.deepEqual(validateSources(registry, { jobs: { queries: [{ keyword: 7 }, { keyword: 'x', page: '2' }] }, constructor: {}, other: {} }), [
  '"jobs" Anfrage 1: alle Werte müssen Text sein.',
  '"jobs" Anfrage 2: unbekannter Schlüssel "page", erwartet: keyword, location',
  '"constructor" ist kein bekanntes Portal, bekannt sind: jobs',
  '"other" ist kein bekanntes Portal, bekannt sind: jobs',
])
assert.equal(validateSources(registry, ['jobs']).length, 1)
console.log('ok: Probleme als Daten, Lauf überspringt, Speichern lehnt ab')

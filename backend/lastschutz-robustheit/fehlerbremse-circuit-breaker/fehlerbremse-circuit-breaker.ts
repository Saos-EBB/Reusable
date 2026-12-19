/*
 * Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern
 *
 * Wozu:      Ein Lauf ruft für hunderte Einträge denselben fremden Dienst auf. Sperrt der Dienst oder ist er
 *            weg, säße jeder weitere Aufruf seinen Timeout ab (300 × 30 s). Die Bremse merkt sich Fehler in
 *            Folge und lässt ab dem Limit alle weiteren Aufrufe sofort scheitern, ohne den Dienst zu berühren.
 * Ablauf:    1. withFailureBrake(fn, max) gibt eine Funktion mit derselben Signatur zurück.
 *            2. Vor jedem Aufruf: Zähler >= max → sofort BrakeOpenError werfen.
 *            3. Erfolg setzt den Zähler auf 0, ein Fehler erhöht ihn und wird unverändert weitergeworfen.
 * Grenzen:   Bewusst minimal, kein voller Circuit Breaker: kein Half-Open, kein Zurücksetzen über Zeit.
 *            Die Bremse gilt für einen Lauf; neuer Lauf = neue Instanz = zurückgesetzt. Für einen Dienst,
 *            der dauerhaft läuft, braucht es zusätzlich eine Abkühlzeit.
 * Herkunft:  eigenes Projekt (privat): lib/find-email.ts (mitFehlerBremse)
 * Braucht:   nichts (Node 22)
 * Starten:   node fehlerbremse-circuit-breaker.ts
 * Geprüft:   ja, am 2026-11-15 mit node fehlerbremse-circuit-breaker.ts (Node 22.23)
 */
import assert from 'node:assert/strict'

/** Eigener Fehlertyp: Der Aufrufer kann "Bremse zu" von einem echten Fehlschlag unterscheiden. */
export class BrakeOpenError extends Error {
  constructor(max: number) {
    super(`Aufrufe ausgesetzt nach ${max} Fehlschlägen in Folge`)
    this.name = 'BrakeOpenError'
  }
}

export function withFailureBrake<A extends unknown[], R>(fn: (...args: A) => Promise<R>, max = 3): (...args: A) => Promise<R> {
  let failures = 0 // lebt in der Closure: ein Zähler pro umwickelter Funktion
  return async (...args) => {
    if (failures >= max) throw new BrakeOpenError(max)
    try {
      const result = await fn(...args)
      failures = 0 // "in Folge": ein einzelner Erfolg beweist, dass der Dienst lebt
      return result
    } catch (err) {
      failures++
      throw err
    }
  }
}

/*
 * Fallstrick beim Aufrufer: `fn` muss "gescheitert" (throw) und "nichts gefunden" (z. B. null) sauber
 * trennen. Fängt fn seine Fehler selbst und gibt null zurück, zählt die Bremse nie hoch. Und fängt der
 * Aufrufer den Fehler und speichert "nichts gefunden", steht das dauerhaft falsch in den Daten und der
 * Eintrag wird nie wieder versucht. Bei Fehler also: Ergebnis offen lassen.
 */

// ---------------------------------------------------------------- Demo
async function demo() {
  let calls = 0
  let serviceDown = false
  const lookup = async (company: string): Promise<string | null> => {
    calls++
    if (serviceDown) throw new Error('Timeout')
    return company === 'Unbekannt GmbH' ? null : `kontakt@${company.toLowerCase()}.example.com`
  }
  const guarded = withFailureBrake(lookup, 3)

  assert.equal(await guarded('Acme'), 'kontakt@acme.example.com')
  assert.equal(await guarded('Unbekannt GmbH'), null) // "nichts gefunden" ist kein Fehler

  serviceDown = true
  await assert.rejects(guarded('A'), /Timeout/)
  await assert.rejects(guarded('B'), /Timeout/)
  serviceDown = false
  assert.ok(await guarded('C')) // Erfolg dazwischen: Zähler wieder 0
  serviceDown = true
  for (const name of ['D', 'E', 'F']) await assert.rejects(guarded(name), /Timeout/)

  const before = calls
  await assert.rejects(guarded('G'), BrakeOpenError) // sofort, ohne Aufruf
  serviceDown = false
  await assert.rejects(guarded('H'), BrakeOpenError) // bleibt zu, auch wenn der Dienst wieder da wäre
  assert.equal(calls, before)

  // So sieht die Schleife im Lauf aus: Fehler → Eintrag bleibt offen, nicht "keine Adresse".
  const results = new Map<string, string | null>()
  const fresh = withFailureBrake(lookup, 3) // neuer Lauf, neue Bremse
  for (const company of ['Acme', 'Unbekannt GmbH']) {
    try { results.set(company, await fresh(company)) } catch { /* offen lassen, nächster Lauf versucht es wieder */ }
  }
  assert.deepEqual([...results], [['Acme', 'kontakt@acme.example.com'], ['Unbekannt GmbH', null]])
  console.log('ok: nach 3 Fehlern in Folge wird nicht mehr aufgerufen')
}

demo().catch((e) => { console.error(e); process.exit(1) })

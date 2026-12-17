/*
 * Laufzeit-Einstellungen: Owner überschreibt nur freigegebene Felder, gespeichert wird nur die Abweichung,
 * das Ergebnis läuft wieder durchs zod-Schema
 *
 * Wozu:      Die Config eines Moduls kommt aus einer Datei (tenant.json o. Ä.) und wird beim Start geprüft. Ein paar
 *            Felder (Seitentitel, Treffer pro Seite, Schwellen) soll die Inhaberin ohne Deploy ändern können, andere
 *            (Zahlungsanbieter, Schlüssel, Pfade) nie. Die Datei bleibt die Basis; in der DB steht nur, was davon
 *            abweicht. Zurücksetzen heißt: Zeile löschen.
 * Ablauf:    1. anmelden(): je Modul das zod-Schema (z.object), die freigegebenen Felder (Whitelist) und die Roh-Config
 *               aus der Datei. Die Basis wird sofort geparst; Whitelist-Felder, die das Schema nicht kennt, werfen.
 *            2. lesen(): Basis-Roh + gespeicherte Abweichungen (nur Felder der Whitelist) → erneut safeParse. Passt
 *               das nicht mehr (Schema nach einem Update strenger), Warnung ins Log und die Basis gilt; der Start läuft.
 *            3. PUT: Felder außerhalb der Whitelist → 400 mit der Liste der erlaubten. Roh + bisherige Abweichungen +
 *               neue Werte durchs Schema; ungültig → 400 mit Pfad je Fehler. Gespeichert wird der GEPARSTE Wert
 *               (Trim, Defaults wie beim Start), nur für die geänderten Felder.
 *            4. DELETE /:modul/:feld setzt ein Feld zurück (nur Whitelist-Felder, sonst 400).
 *            5. Speichern und Audit-Zeile (alt/neu je Feld, Grund) in EINER Transaktion: scheitert das Audit, ist
 *               auch die Änderung weg.
 *            6. Prozess-Cache mit 30-s-Frist: andere Prozesse (zweite Instanz, Worker) sehen eine Änderung spätestens
 *               nach 30 s, der schreibende Prozess sofort. Ein Lesen, das vor dem Schreiben gestartet ist, füllt den
 *               Cache danach nicht mehr mit dem alten Stand (Generationszähler).
 *            7. GET liefert je Feld: wirksamer Wert, ob überschrieben, JSON-Schema (z.toJSONSchema) fürs Formular.
 * Herkunft:  myWebLib (Saos' eigener Code): packages/kernel/src/einstellungen.ts, packages/kernel/src/einstellungen.test.ts,
 *            packages/kernel/db/kernel/005.sql, 004.sql. Hier ohne Kernel-Router/Manifest, Speicher als Schnittstelle,
 *            dazu der Generationszähler im Cache. zod (MIT), pg (MIT, nur für PgSpeicher).
 * Braucht:   Node 22.18+ (führt .ts direkt aus), zod 4 (z.toJSONSchema gibt es ab zod 4.0; unter zod 3 stattdessen
 *            zod-to-json-schema, MIT). Für PgSpeicher: pg 8 und PostgreSQL mit dem Schema aus der .sql-Datei.
 * Starten:   npm i zod && node --test laufzeit-einstellungen-whitelist-abweichung.test.ts
 *            mit Postgres:  npm i zod pg && STF_TEST_PG=postgres://user:pw@host/db node --test laufzeit-einstellungen-whitelist-abweichung.test.ts
 *            (legt das Schema demo_einstellungen_ts an und löscht es wieder; nur Wegwerf-DB)
 *            SQL allein: siehe Kopf der .demo.sql
 * Geprüft:   ja, am 2026-12-17 mit dem Befehl unter "Starten" (Node 26.15, zod 4.6.7): In-Memory 9/9 grün; mit
 *            STF_TEST_PG gegen Wegwerf-Postgres (postgres:17-alpine, PostgreSQL 17.12, pg 8.23.1) 12/12 grün; die
 *            .demo.sql dort ohne Fehler; tsc 5.9 --noEmit --strict grün. Gegenprobe: ohne Generationszähler wird
 *            der Cache-Test rot.
 *
 * Grenzen:
 * - Das Recht (wer darf PUT/DELETE) prüft der Aufrufer vor handle(); im Original hängt es am Recht kernel.admin.
 * - Zwei Prozesse, die gleichzeitig verschiedene Felder ändern, prüfen das Gesamtbild jeder für sich. Hängen Felder
 *   voneinander ab (z. B. min < max), kann die Kombination ungültig werden; dann greift Schritt 2 (Basis + Warnung).
 * - Kein Mandant in der Tabelle: ein Stack pro Kunde (Silo, siehe architektur/entscheidungen/silo-multitenancy-entscheidung).
 * Verwandt:  backend/konfiguration/config-schreiben-per-whitelist (ganze Dateien statt einzelner Felder),
 *            backend/konfiguration/konfigdatei-beim-start-validieren (Basis beim Start prüfen),
 *            architektur/entscheidungen/zod-schema-als-einzige-wahrheit (ein Schema für Typ, Prüfung und Formular).
 */
import { z, type ZodType } from 'zod'

export type Werte = Record<string, unknown>
export type Log = (stufe: 'warn', nachricht: string, daten: Werte) => void

/** Eine Änderung, die der Speicher atomar mit ihrer Audit-Zeile schreibt. */
export interface Aenderung {
  modul: string
  nutzer: string
  setzen: Werte
  entfernen: string[]
  /** je Feld { alt, neu } (null = Basis aus der Datei) */
  details: Record<string, { alt: unknown; neu: unknown }>
  grund: string | null
}

export interface Speicher {
  /** Alle gespeicherten Abweichungen: modul → { feld: wert } */
  alle(): Promise<Map<string, Werte>>
  /** Setzen, Entfernen und Audit in einer Transaktion. */
  aendern(a: Aenderung): Promise<void>
}

export class EinstellungsFehler extends Error {
  readonly status: 400 | 404
  readonly details: unknown
  constructor(status: 400 | 404, nachricht: string, details?: unknown) {
    super(nachricht)
    this.status = status
    this.details = details
  }
}

interface Eintrag {
  schema: ZodType
  felder: readonly string[]
  roh: Werte
  basis: Werte
}

export class Einstellungen {
  readonly #module = new Map<string, Eintrag>()
  readonly #speicher: Speicher
  readonly #log: Log
  readonly #jetzt: () => number
  readonly #cacheMs: number
  #cache: { zeit: number; werte: Map<string, Werte> } | undefined
  #laeuft: Promise<Map<string, Werte>> | undefined
  #generation = 0

  constructor(o: { speicher: Speicher; log?: Log; jetzt?: () => number; cacheMs?: number }) {
    this.#speicher = o.speicher
    this.#log = o.log ?? ((s, n, d) => console.warn(s, n, d))
    this.#jetzt = o.jetzt ?? Date.now
    // Andere Prozesse sehen eine Änderung spätestens nach so vielen ms.
    this.#cacheMs = o.cacheMs ?? 30_000
  }

  /** Beim Start je Modul. Wirft, wenn die Basis ungültig ist oder die Whitelist Felder nennt, die es nicht gibt. */
  anmelden(modul: string, o: { schema: ZodType; laufzeit: readonly string[]; roh: Werte }): void {
    const s = o.schema
    if (!(s instanceof z.ZodObject)) throw new Error(`${modul}: Laufzeit-Felder brauchen ein z.object-Schema`)
    const unbekannt = o.laufzeit.filter((f) => !Object.hasOwn(s.shape, f))
    if (unbekannt.length) throw new Error(`${modul}: Feld ${unbekannt.join(', ')} steht nicht im Schema`)
    const basis = o.schema.parse(o.roh) as Werte // Fehler hier = Datei falsch, Start bricht ab (gewollt)
    this.#module.set(modul, { schema: o.schema, felder: o.laufzeit, roh: o.roh, basis })
  }

  async #abweichungen(): Promise<Map<string, Werte>> {
    if (this.#cache && this.#jetzt() - this.#cache.zeit < this.#cacheMs) return this.#cache.werte
    if (!this.#laeuft) {
      const gen = this.#generation
      this.#laeuft = this.#speicher.alle()
        .then((werte) => {
          // Hat dieser Prozess inzwischen geschrieben, ist das Ergebnis alt: zurückgeben, aber nicht cachen.
          if (gen === this.#generation) this.#cache = { zeit: this.#jetzt(), werte }
          return werte
        })
        .finally(() => { if (gen === this.#generation) this.#laeuft = undefined })
    }
    return this.#laeuft
  }

  #eintrag(modul: string): Eintrag {
    const e = this.#module.get(modul)
    if (!e) throw new EinstellungsFehler(404, `Modul '${modul}' hat keine Laufzeit-Einstellungen`)
    return e
  }

  /** Nur Felder der Whitelist; eine Zeile für ein inzwischen gesperrtes Feld wird ignoriert. */
  #nurErlaubte(e: Eintrag, w: Werte | undefined): Werte {
    const raus: Werte = {}
    for (const f of e.felder) if (w && Object.hasOwn(w, f)) raus[f] = w[f]
    return raus
  }

  /** Wirksame Config: Basis + Abweichungen, durchs Schema. Passt es nicht, gilt die Basis. */
  async lesen(modul: string): Promise<Werte> {
    const e = this.#eintrag(modul)
    const ab = this.#nurErlaubte(e, (await this.#abweichungen()).get(modul))
    if (Object.keys(ab).length === 0) return e.basis
    const r = e.schema.safeParse({ ...e.roh, ...ab })
    if (r.success) return r.data as Werte
    this.#log('warn', 'Laufzeit-Einstellungen passen nicht mehr zum Schema, die Basis gilt', {
      modul, fehler: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
    return e.basis
  }

  async liste() {
    const ab = await this.#abweichungen()
    const module = []
    for (const [modul, e] of this.#module) {
      const wirksam = await this.lesen(modul)
      const gesetzt = this.#nurErlaubte(e, ab.get(modul))
      const form = jsonSchemaFelder(e.schema)
      module.push({
        modul,
        felder: e.felder.map((feld) => ({ feld, wert: wirksam[feld] ?? null, ueberschrieben: Object.hasOwn(gesetzt, feld), schema: form[feld] ?? {} })),
      })
    }
    return { module }
  }

  async setzen(modul: string, werte: Werte, nutzer: string, grund?: string): Promise<void> {
    const e = this.#eintrag(modul)
    const fremd = Object.keys(werte).filter((k) => !e.felder.includes(k))
    if (fremd.length) throw new EinstellungsFehler(400, `Nicht zur Laufzeit änderbar: ${fremd.join(', ')}`, { erlaubt: e.felder })
    if (Object.keys(werte).length === 0) throw new EinstellungsFehler(400, 'Keine Werte')
    // Frisch aus dem Speicher, nicht aus dem Cache: geprüft wird gegen den aktuellen Stand.
    const bisher = this.#nurErlaubte(e, (await this.#speicher.alle()).get(modul))
    const r = e.schema.safeParse({ ...e.roh, ...bisher, ...werte })
    if (!r.success) {
      throw new EinstellungsFehler(400, 'Werte passen nicht zum Schema', r.error.issues.map((i) => ({ pfad: i.path.join('.'), nachricht: i.message })))
    }
    const geparst = r.data as Werte
    const setzen: Werte = {}
    const details: Aenderung['details'] = {}
    for (const k of Object.keys(werte)) {
      setzen[k] = geparst[k]
      details[k] = { alt: bisher[k] ?? null, neu: geparst[k] }
    }
    await this.#aendern({ modul, nutzer, setzen, entfernen: [], details, grund: grund ?? null })
  }

  async zuruecksetzen(modul: string, feld: string, nutzer: string): Promise<void> {
    const e = this.#eintrag(modul)
    if (!e.felder.includes(feld)) throw new EinstellungsFehler(400, `Nicht zur Laufzeit änderbar: ${feld}`, { erlaubt: e.felder })
    const bisher = this.#nurErlaubte(e, (await this.#speicher.alle()).get(modul))
    await this.#aendern({ modul, nutzer, setzen: {}, entfernen: [feld], details: { [feld]: { alt: bisher[feld] ?? null, neu: null } }, grund: null })
  }

  async #aendern(a: Aenderung) {
    try {
      await this.#speicher.aendern(a)
    } finally {
      // Auch bei Fehler: was im Speicher steht, ist unsicher → beim nächsten Lesen neu holen.
      this.#generation++
      this.#cache = undefined
      this.#laeuft = undefined
    }
  }

  /**
   * Die Routen ohne HTTP-Drumherum: GET /einstellungen, PUT /einstellungen/:modul { werte, grund? },
   * DELETE /einstellungen/:modul/:feld. Das Recht prüft der Aufrufer.
   */
  async handle(methode: string, pfad: string, body: unknown, nutzer: string): Promise<{ status: number; body?: unknown } | null> {
    const m = pfad.match(/^\/einstellungen(?:\/([^/]+))?(?:\/([^/]+))?$/)
    if (!m) return null
    const [modul, feld] = [m[1], m[2]].map((s) => (s === undefined ? undefined : decodeURIComponent(s)))
    try {
      if (methode === 'GET' && !modul) return { status: 200, body: await this.liste() }
      if (methode === 'PUT' && modul && !feld) {
        const b = PutBody.safeParse(body)
        if (!b.success) return { status: 400, body: { fehler: 'Body: { werte: {…}, grund?: Text }' } }
        await this.setzen(modul, b.data.werte, nutzer, b.data.grund)
        return { status: 204 }
      }
      if (methode === 'DELETE' && modul && feld) {
        await this.zuruecksetzen(modul, feld, nutzer)
        return { status: 204 }
      }
      return { status: 405, body: { fehler: 'Methode nicht erlaubt' } }
    } catch (err) {
      if (err instanceof EinstellungsFehler) return { status: err.status, body: { fehler: err.message, details: err.details } }
      throw err
    }
  }
}

const PutBody = z.object({ werte: z.record(z.string(), z.unknown()), grund: z.string().trim().max(500).optional() }).strict()

/** JSON-Schema je Feld fürs Admin-Formular. Was zod nicht abbilden kann (transform, refine-Logik), wird {}. */
export function jsonSchemaFelder(s: ZodType): Record<string, unknown> {
  try {
    const j = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown> }
    return j.properties ?? {}
  } catch {
    return {}
  }
}

// ---------------------------------------------------------------- Speicher: Postgres (Schema aus der .sql-Datei)
export const PG_SQL = {
  alle: 'SELECT modul, feld, wert FROM einstellungen',
  setzen: `INSERT INTO einstellungen (modul, feld, wert, geaendert_von) VALUES ($1, $2, $3::jsonb, $4)
           ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert, geaendert = now(), geaendert_von = excluded.geaendert_von`,
  entfernen: 'DELETE FROM einstellungen WHERE modul = $1 AND feld = $2',
  akteur: "SELECT set_config('app.user_id', $1, true)",
  audit: 'SELECT audit_log($1, $2, $3, $4::jsonb)',
} as const

/** Was PgSpeicher von pg braucht (pg.Pool erfüllt das). */
export interface PgPool {
  query<R = any>(sql: string, werte?: unknown[]): Promise<{ rows: R[] }>
  connect(): Promise<{ query(sql: string, werte?: unknown[]): Promise<unknown>; release(): void }>
}

export class PgSpeicher implements Speicher {
  readonly #pool: PgPool
  constructor(pool: PgPool) { this.#pool = pool }

  async alle() {
    const r = await this.#pool.query<{ modul: string; feld: string; wert: unknown }>(PG_SQL.alle)
    const werte = new Map<string, Werte>()
    for (const z of r.rows) werte.set(z.modul, { ...werte.get(z.modul), [z.feld]: z.wert })
    return werte
  }

  async aendern(a: Aenderung) {
    const c = await this.#pool.connect()
    try {
      await c.query('BEGIN')
      await c.query(PG_SQL.akteur, [a.nutzer])
      // JSON.stringify: pg schickt Arrays sonst als Postgres-Array statt als JSON.
      for (const [feld, wert] of Object.entries(a.setzen)) await c.query(PG_SQL.setzen, [a.modul, feld, JSON.stringify(wert), a.nutzer])
      for (const feld of a.entfernen) await c.query(PG_SQL.entfernen, [a.modul, feld])
      await c.query(PG_SQL.audit, ['einstellung_geaendert', a.modul, a.grund, JSON.stringify(a.details)])
      await c.query('COMMIT')
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      c.release()
    }
  }
}

// ---------------------------------------------------------------- Speicher: im Speicher (Tests, Demo)
export class SpeicherImRam implements Speicher {
  zeilen = new Map<string, Werte>()
  audit: (Aenderung & { zeit: number })[] = []
  /** Zum Testen: lässt das Audit scheitern. */
  auditScheitert = false

  async alle() {
    return new Map([...this.zeilen].map(([m, w]) => [m, structuredClone(w)]))
  }

  async aendern(a: Aenderung) {
    // Auf einer Kopie arbeiten und erst am Ende tauschen: wie eine Transaktion.
    const neu = new Map([...this.zeilen].map(([m, w]) => [m, { ...w }]))
    const w = neu.get(a.modul) ?? {}
    for (const [f, v] of Object.entries(a.setzen)) w[f] = structuredClone(v)
    for (const f of a.entfernen) delete w[f]
    neu.set(a.modul, w)
    if (this.auditScheitert) throw new Error('Audit nicht schreibbar')
    this.audit.push({ ...structuredClone(a), zeit: Date.now() })
    this.zeilen = neu
  }
}

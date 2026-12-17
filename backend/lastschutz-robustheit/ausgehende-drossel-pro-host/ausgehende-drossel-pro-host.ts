/*
 * Ausgehende Requests pro Host drosseln: Takt mit Stoß, Zufallsaufschlag, Parallel-Grenzen, Pause bei 429/503
 *
 * Wozu:      Ein Dienst ruft fremde Server ab (Scraper, Anreicherung, Webhooks, Link-Prüfung). Ohne Bremse
 *            feuert er so schnell, wie die eigene Schleife läuft, und wird gesperrt. Die Drossel sitzt vor
 *            fetch und hält je Host ein Tempo ein, begrenzt gleichzeitige Requests je Host und insgesamt und
 *            hält einen Host an, sobald er 429 oder 503 meldet. Das Tempo steht in einem benannten Profil
 *            (aus, sanft, normal, zügig), wählbar per Name oder Umgebungsvariable und zur Laufzeit tauschbar.
 * Ablauf:    1. Host-Schlüssel = URL.host (Name + Port). Pro Host ein Zustand: nächster freier Takt,
 *               Pause bis, Plätze.
 *            2. Request holt zuerst einen Platz des Hosts, dann seinen Takt, dann einen globalen Platz.
 *               Den globalen Platz zuletzt, damit ein Request, der noch auf seinen Takt wartet, keinem
 *               anderen Host einen Platz wegnimmt.
 *            3. Takt: Abstand 1/proSekunde, bis zu `stoss` Requests dürfen ohne Abstand starten (Eimer
 *               mit Marken, als virtuelle Uhr gerechnet). Jeder Start schiebt den nächsten Takt zusätzlich
 *               um einen Zufallsaufschlag 0..jitterMs, damit das Muster nicht im Gleichschritt läuft.
 *            4. Antwort 429/503: Host pausieren. Dauer aus Retry-After (Sekunden oder HTTP-Datum), sonst
 *               basisPauseMs × 2^Versuch, gedeckelt auf maxPauseMs. Die Pause gilt für alle Requests an
 *               diesen Host, auch die, die schon auf ihren Takt warten.
 *            5. Wiederholt wird nur GET/HEAD/OPTIONS ohne Body, höchstens maxWiederholungen-mal, und nur wenn
 *               Retry-After nicht über maxPauseMs liegt. Sonst bekommt der Aufrufer die 429/503-Antwort.
 *            6. Profil 'aus': fetch wird unverändert aufgerufen (keine Uhr, keine Zähler, kein Retry).
 *            7. DrosselSchalter.setzeProfil() legt eine neue Drossel an. Laufende Requests geben ihre Plätze
 *               bei der Drossel frei, bei der sie sie geholt haben; neue Requests nehmen die neue. Laufende
 *               Host-Pausen gehen mit (ein 429 ist eine Aussage über den Server, nicht über das Profil).
 * Grenzen:   - Nur ein Prozess. Mehrere Instanzen oder Worker drosseln je für sich (3 Instanzen = dreifaches
 *              Tempo). Eine verteilte Drossel (Redis, Postgres) ist hier bewusst nicht gebaut.
 *            - Der Platz wird frei, sobald die Kopfzeilen da sind, nicht erst nach dem Body. Lange Downloads
 *              zählen also nicht als laufend. Dafür kann kein ungelesener Body einen Platz blockieren.
 *            - Direkt nach einem Profilwechsel können alte und neue Drossel kurz zusammen mehr parallel
 *              laufen lassen, als das neue Profil erlaubt (bis die alten Requests fertig sind).
 *            - Host-Schlüssel ist der Hostname aus der URL. Zwei Namen für denselben Server (www und ohne,
 *              IP und Name) zählen getrennt.
 * Herkunft:  Idee: ARTEX (BaaRai, AGPL-3.0), nur Idee: egress/egress.go, egress/pace.go,
 *            agent/noise_profile.go (Governor je Host mit Rate, Jitter, Parallel-Grenzen, Backoff bei 429/503,
 *            benannte Profile per env). Kein Code und keine Formulierung übernommen; Code hier neu in TS.
 * Braucht:   nichts (Node ab 22.18 für .ts ohne Flag, globales fetch; geprüft nur mit Node 26). Test: node:test.
 * Starten:   node --test ausgehende-drossel-pro-host.test.ts
 * Geprüft:   ja, am 2026-12-17 mit `node --test ausgehende-drossel-pro-host.test.ts` (Node 26.15; 10 Tests,
 *            20 Läufe grün) gegen einen lokalen HTTP-Server auf Port 0 mit Fake-Uhr: Abstände am Server
 *            gemessen, Spitzen gleichzeitiger Requests je Host und global, 429/503 mit Retry-After (Sekunden,
 *            HTTP-Datum) und ohne, Profilwechsel mitten im Lauf. Gegenprobe: ohne Host-Pause bzw. ohne
 *            globale Plätze werden die passenden Tests rot. `tsc --noEmit --strict --erasableSyntaxOnly`
 *            (TypeScript 5.9.3) grün. Nicht gegen einen echten fremden Server.
 *
 * Profile: Die Zahlen unten sind Beispielwerte, keine gemessenen Grenzen eines Zielservers. Je Ziel anpassen
 * (robots.txt, Nutzungsbedingungen, API-Doku). Umgebungsvariable: DROSSEL_PROFIL=aus|sanft|normal|zügig
 * (auch "zuegig"); nicht gesetzt = aus, damit Einbauen allein nichts ändert. Unbekannter Name wirft.
 *
 * Fallstricke:
 * - Retry-After kann ein HTTP-Datum in der Vergangenheit sein (Uhren laufen auseinander): dann Pause 0, aber
 *   der Versuch zählt trotzdem, sonst gibt es eine Endlosschleife gegen einen Server, der immer 429 sagt.
 * - Vor einer Wiederholung den Body der 429-Antwort verwerfen (body.cancel()), sonst hält undici die
 *   Verbindung offen.
 * - POST wird nie automatisch wiederholt: der Server kann ihn trotz 503 ausgeführt haben. Für sichere
 *   Wiederholung von POST siehe backend/zahlung/idempotency-keys-fuer-zahlungsaufrufe.
 * - Verwandt: backend/scraping/detail-phase-mit-rate-limit-abbruch (bei 429 ganz aufhören statt pausieren),
 *   backend/mail-dokumente/batch-pruefung-mit-pausen-und-memoisierung (feste Pause, Ergebnisse merken),
 *   backend/lastschutz-robustheit/rate-limit-mit-redis (die Gegenseite: eingehende Requests begrenzen).
 */

export interface Profil {
  name: 'aus' | 'sanft' | 'normal' | 'zuegig'
  proSekunde: number       // Takt je Host; 0 = aus
  stoss: number            // so viele Requests dürfen ohne Abstand starten
  jitterMs: number         // Zufallsaufschlag 0..jitterMs auf jeden Abstand
  maxProHost: number       // gleichzeitige Requests je Host
  maxGesamt: number        // gleichzeitige Requests über alle Hosts
  maxWiederholungen: number
  basisPauseMs: number     // Pause nach 429/503 ohne Retry-After, verdoppelt je Versuch
  maxPauseMs: number       // Deckel; längeres Retry-After wird nicht abgewartet
}

// Beispielwerte (siehe Kopf).
export const PROFILE: Record<Profil['name'], Profil> = {
  aus:    { name: 'aus',    proSekunde: 0,  stoss: 0, jitterMs: 0,   maxProHost: Infinity, maxGesamt: Infinity, maxWiederholungen: 0, basisPauseMs: 0,    maxPauseMs: 0 },
  sanft:  { name: 'sanft',  proSekunde: 1,  stoss: 1, jitterMs: 500, maxProHost: 1, maxGesamt: 4,  maxWiederholungen: 3, basisPauseMs: 2000, maxPauseMs: 60_000 },
  normal: { name: 'normal', proSekunde: 4,  stoss: 2, jitterMs: 150, maxProHost: 2, maxGesamt: 8,  maxWiederholungen: 3, basisPauseMs: 1000, maxPauseMs: 30_000 },
  zuegig: { name: 'zuegig', proSekunde: 15, stoss: 5, jitterMs: 30,  maxProHost: 4, maxGesamt: 16, maxWiederholungen: 2, basisPauseMs: 500,  maxPauseMs: 15_000 },
}

export function profilNachName(name: string | undefined): Profil {
  const n = (name ?? '').trim().toLowerCase().replace('ü', 'ue')
  if (n === '') return PROFILE.aus
  if (n in PROFILE) return PROFILE[n as Profil['name']]
  throw new Error(`Unbekanntes Drossel-Profil "${name}" (erlaubt: aus, sanft, normal, zügig)`)
}

export function profilAusEnv(env: Record<string, string | undefined> = process.env): Profil {
  return profilNachName(env.DROSSEL_PROFIL)
}

/** Uhr und Schlaf austauschbar, damit Tests nicht echt warten. */
export interface Uhr {
  jetzt(): number
  schlafen(ms: number, signal?: AbortSignal): Promise<void>
}

export const echteUhr: Uhr = {
  jetzt: () => Date.now(),
  schlafen: (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(() => { signal?.removeEventListener('abort', ab); resolve() }, ms)
    const ab = () => { clearTimeout(t); reject(signal!.reason) }
    signal?.addEventListener('abort', ab, { once: true })
  }),
}

type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** Zählende Plätze mit Warteschlange (Semaphore). */
class Plaetze {
  private belegt = 0
  private wartende: Array<() => void> = []
  private readonly max: number
  constructor(max: number) { this.max = max }
  get laufend() { return this.belegt }
  async nehmen(signal?: AbortSignal): Promise<void> {
    if (this.belegt < this.max) { this.belegt++; return }
    await new Promise<void>((resolve, reject) => {
      const weiter = () => { signal?.removeEventListener('abort', ab); this.belegt++; resolve() }
      const ab = () => { this.wartende = this.wartende.filter((w) => w !== weiter); reject(signal!.reason) }
      if (signal?.aborted) return reject(signal.reason)
      signal?.addEventListener('abort', ab, { once: true })
      this.wartende.push(weiter)
    })
  }
  geben(): void {
    this.belegt--
    const naechster = this.wartende.shift()
    if (naechster) naechster()
  }
}

interface HostZustand {
  plaetze: Plaetze
  naechsterTakt: number  // virtuelle Uhr des Eimers: ab hier ist der Eimer leer
  pauseBis: number
  gesendet: number
  spitze: number         // höchste Zahl gleichzeitiger Requests
}

export interface HostStand { host: string; laufend: number; spitze: number; gesendet: number; pauseBis: number }

export class Drossel {
  private readonly hosts = new Map<string, HostZustand>()
  private readonly gesamt: Plaetze
  private gesamtSpitze = 0
  readonly profil: Profil
  private readonly fetchFn: FetchFn
  private readonly uhr: Uhr
  private readonly zufall: () => number

  // Ohne Parameter-Properties: Node führt .ts nur mit löschbarer Typ-Syntax aus.
  constructor(profil: Profil, fetchFn: FetchFn = globalThis.fetch, uhr: Uhr = echteUhr, zufall: () => number = Math.random) {
    this.profil = profil
    this.fetchFn = fetchFn
    this.uhr = uhr
    this.zufall = zufall
    this.gesamt = new Plaetze(profil.maxGesamt)
  }

  get aus(): boolean { return this.profil.proSekunde <= 0 }

  private host(schluessel: string): HostZustand {
    let h = this.hosts.get(schluessel)
    if (!h) {
      h = { plaetze: new Plaetze(this.profil.maxProHost), naechsterTakt: 0, pauseBis: 0, gesendet: 0, spitze: 0 }
      this.hosts.set(schluessel, h)
    }
    return h
  }

  /** Pausen einer anderen Drossel übernehmen (beim Profilwechsel). */
  uebernehmePausen(alt: Drossel): void {
    for (const [k, h] of alt.hosts) if (h.pauseBis > this.uhr.jetzt()) this.host(k).pauseBis = h.pauseBis
  }

  pausiere(schluessel: string, ms: number): void {
    const h = this.host(schluessel)
    h.pauseBis = Math.max(h.pauseBis, this.uhr.jetzt() + ms)
  }

  private async warteAufTakt(h: HostZustand, signal?: AbortSignal): Promise<void> {
    const abstand = 1000 / this.profil.proSekunde
    for (;;) {
      const jetzt = this.uhr.jetzt()
      // Eimer: `stoss` Marken; voll heißt naechsterTakt <= jetzt - (stoss-1)·abstand.
      const frei = Math.max(jetzt, h.pauseBis, h.naechsterTakt - (this.profil.stoss - 1) * abstand)
      if (frei <= jetzt) {
        h.naechsterTakt = Math.max(h.naechsterTakt, jetzt) + abstand + this.zufall() * this.profil.jitterMs
        return
      }
      // Nach dem Aufwachen neu rechnen: inzwischen kann ein anderer den Takt genommen oder ein 429 pausiert haben.
      await this.uhr.schlafen(frei - jetzt, signal)
    }
  }

  /** Platz je Host, Takt, globaler Platz. Gibt die Freigabe zurück (einmalig wirksam). */
  private async holen(schluessel: string, signal?: AbortSignal): Promise<() => void> {
    const h = this.host(schluessel)
    await h.plaetze.nehmen(signal)
    try {
      await this.warteAufTakt(h, signal)
      await this.gesamt.nehmen(signal)
    } catch (e) {
      h.plaetze.geben()
      throw e
    }
    h.gesendet++
    h.spitze = Math.max(h.spitze, h.plaetze.laufend)
    this.gesamtSpitze = Math.max(this.gesamtSpitze, this.gesamt.laufend)
    let frei = false
    return () => {
      if (frei) return
      frei = true
      this.gesamt.geben()
      h.plaetze.geben()
    }
  }

  /** Wartezeit nach 429/503. ok=false: Retry-After länger als der Deckel, nicht abwarten. */
  wartezeit(retryAfter: string | null, versuch: number): { ms: number; ok: boolean } {
    const v = retryAfter?.trim()
    if (v) {
      let ms: number | undefined
      if (/^\d+$/.test(v)) ms = Number(v) * 1000
      else {
        const datum = Date.parse(v)
        if (!Number.isNaN(datum)) ms = Math.max(0, datum - this.uhr.jetzt())
      }
      if (ms !== undefined) return { ms, ok: ms <= this.profil.maxPauseMs }
    }
    return { ms: Math.min(this.profil.basisPauseMs * 2 ** versuch, this.profil.maxPauseMs), ok: true }
  }

  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    if (this.aus) return this.fetchFn(input, init) // unverändert durchreichen
    const url = new URL(input instanceof Request ? input.url : input)
    const schluessel = url.host
    const methode = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const ohneBody = init?.body == null && !(input instanceof Request && input.body !== null)
    const wiederholbar = ohneBody && ['GET', 'HEAD', 'OPTIONS'].includes(methode)
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    for (let versuch = 0; ; versuch++) {
      const freigeben = await this.holen(schluessel, signal ?? undefined)
      let antwort: Response
      try {
        antwort = await this.fetchFn(input, init)
      } finally {
        freigeben() // Platz frei, sobald Kopfzeilen da sind (siehe Grenzen)
      }
      if (antwort.status !== 429 && antwort.status !== 503) return antwort
      const { ms, ok } = this.wartezeit(antwort.headers.get('retry-after'), versuch)
      this.pausiere(schluessel, ms)
      if (!wiederholbar || !ok || versuch >= this.profil.maxWiederholungen) return antwort
      await antwort.body?.cancel()
    }
  }

  stand(): { gesamtLaufend: number; gesamtSpitze: number; hosts: HostStand[] } {
    return {
      gesamtLaufend: this.gesamt.laufend,
      gesamtSpitze: this.gesamtSpitze,
      hosts: [...this.hosts].map(([host, h]) => ({ host, laufend: h.plaetze.laufend, spitze: h.spitze, gesendet: h.gesendet, pauseBis: h.pauseBis })),
    }
  }
}

/** Hält die aktuelle Drossel; Profil zur Laufzeit tauschbar. */
export class DrosselSchalter {
  private aktuell: Drossel
  private readonly fetchFn: FetchFn
  private readonly uhr: Uhr
  private readonly zufall: () => number
  constructor(profil: Profil = profilAusEnv(), fetchFn: FetchFn = globalThis.fetch, uhr: Uhr = echteUhr, zufall: () => number = Math.random) {
    this.fetchFn = fetchFn
    this.uhr = uhr
    this.zufall = zufall
    this.aktuell = new Drossel(profil, fetchFn, uhr, zufall)
  }
  get drossel(): Drossel { return this.aktuell }
  setzeProfil(profil: Profil | string): Drossel {
    const p = typeof profil === 'string' ? profilNachName(profil) : profil
    const neu = new Drossel(p, this.fetchFn, this.uhr, this.zufall)
    neu.uebernehmePausen(this.aktuell)
    this.aktuell = neu
    return neu
  }
  // Pfeilfunktion: als fetch-Ersatz weiterreichbar, ohne this zu verlieren.
  fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => this.aktuell.fetch(input, init)
}

// Test zu ausgehende-drossel-pro-host.ts: lokaler HTTP-Server auf Port 0, Fake-Uhr.
// Starten: node --test ausgehende-drossel-pro-host.test.ts
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { Drossel, DrosselSchalter, PROFILE, profilAusEnv, profilNachName, type Profil, type Uhr } from './ausgehende-drossel-pro-host.ts'

/** Fake-Uhr: schlafen() wartet, bis treiben() die Zeit vorspult. Gespult wird nur, wenn kein Request
 *  unterwegs ist (uhr.fetch zählt mit), damit die Zeit am Server genau die Zeit beim Absenden ist. */
class FakeUhr implements Uhr {
  offen = 0
  fetch = (input: string | URL | Request, init?: RequestInit) => {
    this.offen++
    return fetch(input, init).finally(() => { this.offen-- })
  }
  t = Date.UTC(2026, 11, 17, 9, 0, 0) // volle Sekunde, damit HTTP-Datum (Sekundengenau) exakt passt
  private timer: Array<{ bis: number; weiter: () => void }> = []
  jetzt() { return this.t }
  schlafen(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      this.timer.push({ bis: this.t + ms, weiter: resolve })
    })
  }
  async treiben<T>(p: Promise<T>): Promise<T> {
    let fertig = false
    p.then(() => { fertig = true }, () => { fertig = true })
    while (!fertig) {
      await new Promise((r) => setTimeout(r, 5)) // echte Requests an den lokalen Server laufen lassen
      if (fertig || this.offen > 0 || this.timer.length === 0) continue
      const naechste = Math.min(...this.timer.map((x) => x.bis))
      this.t = Math.max(this.t, naechste)
      const faellig = this.timer.filter((x) => x.bis <= this.t)
      this.timer = this.timer.filter((x) => x.bis > this.t)
      for (const x of faellig) x.weiter()
    }
    return p
  }
}

let uhr = new FakeUhr()
type Eingang = { t: number; host: string; pfad: string }
let eingaenge: Eingang[] = []
let laufendJeHost = new Map<string, number>()
let spitzeJeHost = new Map<string, number>()
let laufendGesamt = 0
let spitzeGesamt = 0
const zaehler = new Map<string, number>()
let server: http.Server
let port = 0

function zuruecksetzen() {
  uhr = new FakeUhr()
  eingaenge = []
  laufendJeHost = new Map(); spitzeJeHost = new Map()
  laufendGesamt = 0; spitzeGesamt = 0
  zaehler.clear()
}

before(async () => {
  server = http.createServer(async (req, res) => {
    const host = req.headers.host ?? '?'
    const u = new URL(req.url ?? '/', 'http://x')
    eingaenge.push({ t: uhr.jetzt(), host, pfad: u.pathname + u.search })
    laufendJeHost.set(host, (laufendJeHost.get(host) ?? 0) + 1)
    spitzeJeHost.set(host, Math.max(spitzeJeHost.get(host) ?? 0, laufendJeHost.get(host)!))
    spitzeGesamt = Math.max(spitzeGesamt, ++laufendGesamt)
    const fertig = (status: number, kopf: Record<string, string> = {}) => {
      laufendJeHost.set(host, laufendJeHost.get(host)! - 1); laufendGesamt--
      res.writeHead(status, kopf).end(String(status))
    }
    // /fehler?key=a&mal=2&status=429&ra=…: die ersten `mal` Aufrufe je key scheitern, danach 200
    if (u.pathname === '/fehler') {
      const key = u.searchParams.get('key')!
      const n = (zaehler.get(key) ?? 0) + 1
      zaehler.set(key, n)
      if (n <= Number(u.searchParams.get('mal'))) {
        const ra = u.searchParams.get('ra')
        return fertig(Number(u.searchParams.get('status')), ra ? { 'retry-after': ra } : {})
      }
      return fertig(200)
    }
    if (u.pathname === '/langsam') await new Promise((r) => setTimeout(r, 40)) // echte 40 ms
    fertig(200)
  })
  await new Promise<void>((r) => server.listen(0, r)) // Port 0, alle Adressen (localhost und 127.0.0.1)
  port = (server.address() as AddressInfo).port
})
after(() => server.close())

const p = (teil: Partial<Profil>): Profil => ({ ...PROFILE.normal, jitterMs: 0, maxProHost: 50, maxGesamt: 50, ...teil })
const abstaende = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i])

test('Takt: Abstand 1/proSekunde je Host, Stoß darf ohne Abstand starten', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 5, stoss: 1 }), uhr.fetch, uhr)
  const t0 = uhr.t
  await uhr.treiben(Promise.all([1, 2, 3, 4, 5].map((i) => d.fetch(`http://127.0.0.1:${port}/ok?${i}`))))
  assert.deepEqual(abstaende(eingaenge.map((e) => e.t)), [200, 200, 200, 200])
  assert.equal(eingaenge[0].t, t0)

  zuruecksetzen()
  const s = new Drossel(p({ proSekunde: 5, stoss: 3 }), uhr.fetch, uhr)
  const s0 = uhr.t
  await uhr.treiben(Promise.all([1, 2, 3, 4, 5].map((i) => s.fetch(`http://127.0.0.1:${port}/ok?${i}`))))
  assert.deepEqual(eingaenge.map((e) => e.t - s0), [0, 0, 0, 200, 400])
})

test('Jitter: Zufallsaufschlag verlängert jeden Abstand, verkürzt ihn nie', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 10, stoss: 1, jitterMs: 80 }), uhr.fetch, uhr, () => 0.5)
  await uhr.treiben(Promise.all([1, 2, 3].map((i) => d.fetch(`http://127.0.0.1:${port}/ok?${i}`))))
  assert.deepEqual(abstaende(eingaenge.map((e) => e.t)), [140, 140]) // 100 + 0,5·80

  zuruecksetzen()
  const zufaelle = [0, 0.99, 0.3, 0.7]
  const z = new Drossel(p({ proSekunde: 10, stoss: 1, jitterMs: 80 }), uhr.fetch, uhr, () => zufaelle.shift() ?? 0)
  await uhr.treiben(Promise.all([1, 2, 3, 4].map((i) => z.fetch(`http://127.0.0.1:${port}/ok?${i}`))))
  for (const a of abstaende(eingaenge.map((e) => e.t))) assert.ok(a >= 100 && a <= 180, `Abstand ${a}`)
})

test('Parallel-Grenzen je Host und global, am Server gezählt', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 1000, stoss: 100, maxProHost: 2, maxGesamt: 3 }), uhr.fetch, uhr)
  const urls = [...Array(6)].flatMap((_, i) => [`http://127.0.0.1:${port}/langsam?${i}`, `http://localhost:${port}/langsam?${i}`])
  const antworten = await uhr.treiben(Promise.all(urls.map((u) => d.fetch(u))))
  assert.ok(antworten.every((a) => a.status === 200))
  assert.equal(eingaenge.length, 12)
  assert.equal(spitzeJeHost.get(`127.0.0.1:${port}`), 2)
  assert.equal(spitzeJeHost.get(`localhost:${port}`), 2)
  assert.equal(spitzeGesamt, 3)
  const st = d.stand()
  assert.equal(st.gesamtSpitze, 3)
  assert.equal(st.gesamtLaufend, 0)
  assert.ok(st.hosts.every((h) => h.spitze === 2 && h.laufend === 0 && h.gesendet === 6))
})

test('429 mit Retry-After in Sekunden pausiert den ganzen Host, dann Wiederholung', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 10, stoss: 1, maxPauseMs: 10_000 }), uhr.fetch, uhr)
  const t0 = uhr.t
  const [a, b] = await uhr.treiben(Promise.all([
    d.fetch(`http://127.0.0.1:${port}/fehler?key=s&mal=1&status=429&ra=2`),
    d.fetch(`http://127.0.0.1:${port}/ok`), // wartet auf seinen Takt (100 ms) und trifft dann die Pause
  ]))
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  const zeiten = eingaenge.map((e) => [e.pfad.split('?')[0], e.t - t0])
  assert.deepEqual(zeiten[0], ['/fehler', 0])
  assert.ok(zeiten.slice(1).every(([, t]) => (t as number) >= 2000), JSON.stringify(zeiten))
  assert.ok(Math.abs((zeiten.at(-1)![1] as number) - (zeiten.at(-2)![1] as number)) >= 100) // Takt gilt auch danach
})

test('429 mit Retry-After als HTTP-Datum', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 10, stoss: 1, maxPauseMs: 10_000 }), uhr.fetch, uhr)
  const t0 = uhr.t
  const ra = encodeURIComponent(new Date(t0 + 3000).toUTCString())
  const a = await uhr.treiben(d.fetch(`http://127.0.0.1:${port}/fehler?key=d&mal=1&status=429&ra=${ra}`))
  assert.equal(a.status, 200)
  assert.deepEqual(eingaenge.map((e) => e.t - t0), [0, 3000])
})

test('503 ohne Retry-After: exponentieller Backoff mit Deckel, dann aufgeben', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 1000, stoss: 1, basisPauseMs: 100, maxPauseMs: 150, maxWiederholungen: 2 }), uhr.fetch, uhr)
  const t0 = uhr.t
  const ok = await uhr.treiben(d.fetch(`http://127.0.0.1:${port}/fehler?key=b&mal=2&status=503`))
  assert.equal(ok.status, 200)
  assert.deepEqual(eingaenge.map((e) => e.t - t0), [0, 100, 250]) // 100, dann 200 gedeckelt auf 150

  zuruecksetzen()
  const e = new Drossel(p({ proSekunde: 1000, stoss: 1, basisPauseMs: 100, maxPauseMs: 150, maxWiederholungen: 2 }), uhr.fetch, uhr)
  const zuViel = await uhr.treiben(e.fetch(`http://127.0.0.1:${port}/fehler?key=c&mal=9&status=503`))
  assert.equal(zuViel.status, 503) // nach 1 + 2 Versuchen bekommt der Aufrufer die 503
  assert.equal(eingaenge.length, 3)
})

test('Retry-After über dem Deckel und POST: keine Wiederholung, Host bleibt pausiert', async () => {
  zuruecksetzen()
  const d = new Drossel(p({ proSekunde: 1000, stoss: 1, maxPauseMs: 60_000 }), uhr.fetch, uhr)
  const t0 = uhr.t
  const lang = await uhr.treiben(d.fetch(`http://127.0.0.1:${port}/fehler?key=l&mal=1&status=429&ra=3600`))
  assert.equal(lang.status, 429)
  assert.equal(eingaenge.length, 1)
  assert.equal(d.stand().hosts[0].pauseBis, t0 + 3_600_000)

  zuruecksetzen()
  const q = new Drossel(p({ proSekunde: 1000, stoss: 1 }), uhr.fetch, uhr)
  const post = await uhr.treiben(q.fetch(`http://127.0.0.1:${port}/fehler?key=p&mal=1&status=503&ra=1`, { method: 'POST', body: 'x' }))
  assert.equal(post.status, 503)
  assert.equal(eingaenge.length, 1)
})

test('Profil aus: fetch unverändert, keine Uhr, kein Retry', async () => {
  zuruecksetzen()
  const verboteneUhr: Uhr = { jetzt: () => { throw new Error('Uhr benutzt') }, schlafen: () => { throw new Error('Schlaf benutzt') } }
  const aufrufe: unknown[][] = []
  const spion = (...args: [string | URL | Request, RequestInit?]) => { aufrufe.push(args); return uhr.fetch(...args) }
  const d = new Drossel(PROFILE.aus, spion, verboteneUhr)
  const init = { headers: { 'x-a': '1' } }
  const a = await d.fetch(`http://127.0.0.1:${port}/fehler?key=o&mal=1&status=429&ra=1`, init)
  assert.equal(a.status, 429)
  assert.equal(aufrufe.length, 1)
  assert.equal(aufrufe[0][1], init) // dasselbe Objekt
  assert.deepEqual(d.stand().hosts, [])
})

test('Profile per Name und env', () => {
  assert.equal(profilNachName('zügig').name, 'zuegig')
  assert.equal(profilNachName('ZUEGIG').name, 'zuegig')
  assert.equal(profilAusEnv({}).name, 'aus')
  assert.equal(profilAusEnv({ DROSSEL_PROFIL: 'sanft' }).name, 'sanft')
  assert.throws(() => profilNachName('turbo'), /Unbekanntes Drossel-Profil/)
})

test('Profilwechsel mitten im Lauf: alte Requests geben beim alten frei, Pause geht mit', async () => {
  zuruecksetzen()
  const langsam = p({ proSekunde: 1, stoss: 1, maxProHost: 1, maxGesamt: 1 })
  const schnell = p({ proSekunde: 1000, stoss: 10, maxProHost: 3, maxGesamt: 3 })
  const sch = new DrosselSchalter(langsam, uhr.fetch, uhr)
  const alt = sch.drossel
  const t0 = uhr.t
  const alte = [1, 2, 3].map((i) => sch.fetch(`http://127.0.0.1:${port}/langsam?alt${i}`))
  await new Promise((r) => setTimeout(r, 5)) // erster alter Request läuft, die anderen warten
  const neu = sch.setzeProfil(schnell)
  assert.notEqual(neu, alt)
  const neue = [1, 2, 3].map((i) => sch.fetch(`http://localhost:${port}/langsam?neu${i}`))
  await uhr.treiben(Promise.all([...alte, ...neue]))

  const zeit = (s: string) => eingaenge.find((e) => e.pfad.endsWith(s))!.t - t0
  assert.deepEqual(['neu1', 'neu2', 'neu3'].map(zeit), [0, 0, 0]) // neues Profil: sofort
  assert.deepEqual(['alt1', 'alt2', 'alt3'].map(zeit), [0, 1000, 2000]) // alte bleiben beim alten Takt
  assert.equal(spitzeJeHost.get(`127.0.0.1:${port}`), 1)
  assert.equal(spitzeJeHost.get(`localhost:${port}`), 3)
  for (const d of [alt, neu]) {
    assert.equal(d.stand().gesamtLaufend, 0)
    assert.ok(d.stand().hosts.every((h) => h.laufend === 0))
  }
  assert.equal(alt.stand().hosts[0].gesendet, 3)
  assert.equal(neu.stand().hosts.find((h) => h.host.startsWith('localhost'))!.gesendet, 3)

  // Pause eines Hosts überlebt den Wechsel
  const vorher = sch.drossel
  vorher.pausiere(`127.0.0.1:${port}`, 5000)
  const danach = sch.setzeProfil('zügig')
  assert.equal(danach.stand().hosts[0].pauseBis, uhr.t + 5000)
})

/*
 * Poll-Hook mit selbstplanendem setTimeout und wake()
 *
 * Wozu:      Eine Oberfläche zeigt den Fortschritt mehrerer Hintergrundläufe (z. B. Import, Export). Statt je Lauf
 *            einen eigenen Timer zu halten, fragt EIN Tick alle Status-Routen zusammen ab und plant den nächsten
 *            Tick nur, solange noch etwas läuft. Ist alles fertig, herrscht Ruhe im Netzwerk-Tab.
 * Ablauf:    1. tick() holt alle Routen in einem Promise.all und meldet das Ergebnis per onUpdate.
 *            2. Läuft noch mindestens ein Lauf, plant tick() sich selbst mit setTimeout neu; sonst endet die Kette.
 *            3. Bei einem Netzwerkfehler wird ebenfalls neu geplant (Server startet vielleicht gerade neu).
 *            4. wake() löst sofort einen Tick aus: der Aufrufer ruft es direkt nach "Lauf starten",
 *               damit die eingeschlafene Kette wieder anläuft und die Anzeige nicht erst nach 1,5 s reagiert.
 *            5. stop() (im Hook: Cleanup des Effekts) setzt ein Flag und löscht den Timer.
 * Herkunft:  eigenes Projekt (privat): ui/hooks/run-status-poll.ts (Test: test/hook-run-status-poll.test.ts)
 * Braucht:   react 19 (nur für den Hook; startPoller selbst braucht nichts)
 * Starten:   npm i react && node react-poll-hook-selbstplanend.ts
 * Geprüft:   ja, am 2026-11-16 mit node react-poll-hook-selbstplanend.ts (Node 22, Demo für startPoller), tsc --noEmit --strict
 *            und dem Hook in headless Chromium (esbuild-Bundle, react-dom 19: Kette endet bei "done", wake() weckt sie)
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface RunStatus {
  status: 'idle' | 'running' | 'done' | 'error'
}

export type FetchJson = (url: string) => Promise<unknown>

export interface Poller {
  wake(): void
  stop(): void
}

const defaultFetchJson: FetchJson = async (url) => {
  const res = await fetch(url)
  // fetch wirft bei 500 nicht von selbst; ohne diese Zeile würde eine Fehlerseite als "nichts läuft" gelesen
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/*
 * Der Kern ohne React. Der Hook unten ist nur die Hülle darum; so lässt sich die Zeitlogik ohne Browser testen.
 */
export function startPoller<K extends string>(options: {
  urls: Record<K, string>
  intervalMs: number
  onUpdate: (statuses: Record<K, RunStatus>) => void
  fetchJson?: FetchJson
}): Poller {
  const { urls, intervalMs, onUpdate, fetchJson = defaultFetchJson } = options
  const keys = Object.keys(urls) as K[]
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let inFlight = false
  let wakeRequested = false

  // setTimeout-Kette statt setInterval: der nächste Tick wird erst geplant, wenn die Antwort da ist.
  // Ein langsamer Server bekommt so nie zwei Anfragen gleichzeitig, und es gibt keinen Stau.
  async function tick(): Promise<void> {
    if (timer) { clearTimeout(timer); timer = null }
    // wake() mitten in einer laufenden Abfrage: nicht parallel starten (zwei Antworten könnten sich überholen
    // und zwei Timer-Ketten entstehen), sondern merken und direkt danach noch einmal fragen.
    if (inFlight) { wakeRequested = true; return }
    inFlight = true
    let again: boolean
    try {
      const values = (await Promise.all(keys.map((k) => fetchJson(urls[k])))) as RunStatus[]
      if (stopped) return // Antwort kam nach dem Abbau: nichts mehr melden
      onUpdate(Object.fromEntries(keys.map((k, i) => [k, values[i]])) as Record<K, RunStatus>)
      again = values.some((v) => v.status === 'running')
    } catch {
      // Server kurz weg: weiter versuchen, statt die Kette still enden zu lassen
      again = true
    } finally {
      inFlight = false
    }
    if (stopped) return
    if (wakeRequested) { wakeRequested = false; void tick() }
    else if (again) timer = setTimeout(tick, intervalMs)
  }

  void tick() // erster Tick sofort: nach einem Neuladen der Seite ist ein laufender Lauf gleich sichtbar
  return {
    wake: () => { if (!stopped) void tick() },
    stop: () => { stopped = true; if (timer) clearTimeout(timer) },
  }
}

/*
 * Der Hook: reine Datenquelle. Er kennt weder Meldungen noch "Liste neu laden"; was ein Lauf-Ende bedeutet,
 * entscheiden die Aufrufer (z. B. ein useEffect, der auf den Wechsel running -> done reagiert).
 * Einmal weit oben in der App aufrufen, damit die Anzeige einen Ansichtswechsel überlebt.
 *
 * Achtung: `urls` muss eine stabile Referenz sein (Konstante auf Modulebene). Ein Objektliteral im Aufruf
 * wäre bei jedem Render neu, der Effekt würde jedes Mal ab- und wieder aufbauen.
 */
export function useStatusPoll<K extends string>(urls: Record<K, string>, intervalMs = 1500, fetchJson?: FetchJson) {
  const [statuses, setStatuses] = useState<Record<K, RunStatus> | null>(null)
  const pollerRef = useRef<Poller | null>(null)

  useEffect(() => {
    const poller = startPoller({ urls, intervalMs, fetchJson, onUpdate: setStatuses })
    pollerRef.current = poller
    return () => { poller.stop(); pollerRef.current = null }
  }, [urls, intervalMs, fetchJson])

  // Über die Ref, damit wake() eine feste Identität hat und in Abhängigkeitslisten nichts auslöst
  const wake = useCallback(() => pollerRef.current?.wake(), [])
  return { statuses, wake }
}

// Verwendung:
//   const STATUS_URLS = { importRun: '/api/import/status', exportRun: '/api/export/status' }
//   const { statuses, wake } = useStatusPoll(STATUS_URLS)
//   async function startImport() { await fetch('/api/import/start', { method: 'POST' }); wake() }

// ---------------------------------------------------------------- Demo (nur unter Node, ohne Browser)
if (typeof document === 'undefined') {
  // mit Typangabe, sonst lehnt tsc die assert-Aufrufe ab (TS2775)
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

  // Falscher Server: "import" läuft noch `remaining` Abfragen lang, "export" ist immer fertig
  let remaining = 2
  let calls = 0
  let open = 0
  let maxOpen = 0
  let fail = false
  const fakeFetch: FetchJson = async (url) => {
    calls++
    open++
    maxOpen = Math.max(maxOpen, open)
    await sleep(5)
    open--
    if (fail) throw new Error('offline')
    if (url.includes('import') && remaining > 0) { remaining--; return { status: 'running' } }
    return { status: 'done' }
  }

  const seen: string[] = []
  const poller = startPoller({
    urls: { importRun: '/api/import/status', exportRun: '/api/export/status' },
    intervalMs: 20,
    fetchJson: fakeFetch,
    onUpdate: (s) => seen.push(`${s.importRun.status}/${s.exportRun.status}`),
  })

  await sleep(150)
  assert.deepEqual(seen, ['running/done', 'running/done', 'done/done'])
  assert.equal(calls, 6, 'drei Ticks mit je zwei Routen, danach Ruhe')

  // Nutzer startet einen Lauf: wake() weckt die Kette; zwei wake() kurz hintereinander überlappen nicht
  remaining = 1
  poller.wake()
  poller.wake()
  await sleep(150)
  assert.equal(seen.at(-1), 'done/done')
  assert.equal(maxOpen, 2, 'nie mehr als ein Tick (= zwei Routen) gleichzeitig unterwegs')
  // wake + gemerktes zweites wake + ein geplanter Tick, solange nach dem zweiten noch nichts fertig war
  assert.ok(calls >= 10 && calls <= 12, `calls=${calls}`)

  // Netzwerkfehler: es wird weiter versucht, bis der Server wieder antwortet
  fail = true
  const before = calls
  poller.wake()
  await sleep(100)
  assert.ok(calls >= before + 4, 'bei Fehlern läuft die Kette weiter')
  fail = false
  await sleep(60)
  assert.equal(seen.at(-1), 'done/done')

  // stop(): danach kommt nichts mehr, auch wake() bleibt wirkungslos
  remaining = 100
  poller.wake()
  await sleep(10)
  poller.stop()
  const afterStop = calls
  const seenAfterStop = seen.length
  poller.wake()
  await sleep(80)
  assert.equal(calls, afterStop)
  assert.equal(seen.length, seenAfterStop)
  console.log('ok: Kette endet, wake() weckt, Fehler werden überbrückt, stop() beendet')
}

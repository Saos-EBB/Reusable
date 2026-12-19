/*
 * Exklusiver Modell-Schalter: höchstens N Modelle im RAM, andere warten oder werden entladen
 *
 * Wozu:      Zwei große lokale Modelle zugleich sprengen den Arbeitsspeicher (im
 *            Ursprungsprojekt bis zum Absturz des Rechners). Der Server hat zwar ein eigenes
 *            Limit (--models-max), aber darauf allein verlässt man sich nicht: Jeder Aufruf
 *            läuft im Client durch exclusive(model, fn).
 * Ablauf:    1. Belegungen laufen über eine Promise-Kette streng nacheinander.
 *            2. Wird das Modell schon benutzt → Zähler hoch, parallel mitlaufen.
 *            3. Sonst: sind schon N Modelle in Benutzung → warten, bis eins frei wird.
 *            4. Platz machen: unbenutzte fremde Modelle entladen und warten, bis der Server
 *               sie als entladen meldet.
 *            5. Hängt eins nach dem Timeout noch → Prozess hart beenden.
 *            6. Immer noch zu viele → Anfrage ablehnen, statt ein Modell zu viel zu laden.
 *            7. Nach fn (auch bei Fehler): Zähler runter; bei 0 alle Wartenden wecken.
 * Herkunft:  eigenes Projekt (privat): lib/llm/exklusiv.ts, Einbindung lib/llm/llamacpp.ts
 * Braucht:   im Betrieb llama-server im Router-Modus (GET /models, POST /models/unload) und
 *            pkill; das Muster selbst nur Node 22
 * Starten:   node exklusiver-modell-schalter.ts
 * Geprüft:   ja, am 2026-11-16 mit node exklusiver-modell-schalter.ts (und tsc --noEmit --strict)
 *            mit einem nachgebildeten Server-Zustand im Speicher (injizierte Funktionen);
 *            kein llama-server, pkillModel wurde nicht ausgeführt
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';

// Alle Seiteneffekte kommen von außen: so ist der Schalter ohne Server und ohne pkill testbar.
export interface ExclusiveDeps {
  maxModels: number;
  loaded: () => Promise<string[]>; // geladen ODER gerade ladend
  unload: (model: string) => Promise<void>;
  kill: (model: string) => Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
}

// Für `loaded`/`unload` gegen llama-server im Router-Modus:
//   GET  {host}/models         → data[].status.value: loaded | loading | unloaded
//   POST {host}/models/unload  { model }
// Die Kindprozesse des Routers tragen "--alias <preset>" in der Kommandozeile.
// pkill -f liest das Muster als regulären Ausdruck. Modellnamen enthalten oft Punkte ("qwen2.5-7b"),
// und ein Name wie ".*" träfe JEDEN Prozess des Benutzers. Darum alle Sonderzeichen maskieren.
export function aliasPattern(model: string): string {
  return `--alias ${model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `;
}

export function pkillModel(model: string): Promise<void> {
  // "--" beendet die Optionen von pkill, sonst liest es das Muster "--alias ..." selbst als
  // Option. Das Leerzeichen am Ende verhindert, dass "small" auch "small-cpu" trifft.
  return new Promise(resolve => execFile('pkill', ['-KILL', '-f', '--', aliasPattern(model)], () => resolve()));
}

export function createExclusive(deps: ExclusiveDeps) {
  const max = Math.max(1, Math.floor(deps.maxModels));
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const pollMs = deps.pollMs ?? 500;
  const running = new Map<string, number>(); // Modell → Zahl laufender Anfragen
  let chain: Promise<void> = Promise.resolve();
  const waiters: (() => void)[] = [];
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  async function makeRoom(model: string): Promise<void> {
    const others = async () => (await deps.loaded()).filter(m => m !== model);
    const tooMany = async () => (await others()).length - (max - 1);
    // Nur Modelle entladen, die gerade keine Anfrage bedienen: Sonst reißt man einem laufenden
    // Aufruf das Modell unter den Füßen weg.
    const victims = async () => (await others()).filter(m => !running.has(m)).slice(0, Math.max(0, await tooMany()));
    for (const m of await victims()) await deps.unload(m);
    const deadline = Date.now() + timeoutMs;
    // Entladen ist asynchron: erst weitermachen, wenn der Server es bestätigt.
    while ((await tooMany()) > 0) {
      if (Date.now() > deadline) {
        for (const m of await victims()) await deps.kill(m);
        await sleep(pollMs * 4);
        if ((await tooMany()) > 0) {
          throw new Error(`Zu viele Modelle im RAM (${(await others()).join(', ')}, erlaubt: ${max}) — ${model} wird NICHT geladen.`);
        }
        return;
      }
      await sleep(pollMs);
    }
  }

  async function acquire(model: string): Promise<void> {
    // Kette: zwei gleichzeitige Wechsel prüfen sonst beide "ist Platz?" und laden beide.
    const step = chain.then(async () => {
      while (!running.has(model) && running.size >= max) {
        await new Promise<void>(r => waiters.push(r));
      }
      if (!running.has(model)) await makeRoom(model);
      running.set(model, (running.get(model) ?? 0) + 1);
    });
    // Die Kette selbst schluckt den Fehler, der Aufrufer bekommt ihn über `step`. Ohne das
    // catch wäre nach EINER abgelehnten Anfrage jede spätere sofort mit abgelehnt.
    chain = step.catch(() => {});
    await step;
  }

  function release(model: string): void {
    const n = (running.get(model) ?? 1) - 1;
    if (n > 0) { running.set(model, n); return; }
    running.delete(model);
    // ALLE wecken, nicht nur den ersten: Jeder prüft seine Bedingung in der while-Schleife neu.
    // Weckt man nur einen und der will ein anderes Modell als frei wurde, hängen die übrigen.
    waiters.splice(0).forEach(r => r());
  }

  // Gilt nur innerhalb dieses Prozesses. Zwischen mehreren Prozessen (UI-Server und
  // CLI-Skript) schützt weiterhin nur das Limit des Servers.
  return async function exclusive<T>(model: string, fn: () => Promise<T>): Promise<T> {
    await acquire(model);
    try {
      return await fn();
    } finally {
      release(model);
    }
  };
}

// ---- Demo -------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Nachgebildeter Server: Modelle laden beim ersten Aufruf, Entladen dauert etwas.
function fakeServer(opts: { stuck?: string; killWorks?: boolean } = {}) {
  const loaded = new Set<string>();
  const events: string[] = [];
  let peak = 0;
  return {
    loaded, events, peak: () => peak,
    deps: {
      loaded: async () => [...loaded],
      unload: async (m: string) => { events.push(`unload ${m}`); if (m !== opts.stuck) setTimeout(() => loaded.delete(m), 15); },
      kill: async (m: string) => { events.push(`kill ${m}`); if (opts.killWorks) loaded.delete(m); },
    },
    call: (model: string, ms: number) => async () => {
      loaded.add(model);
      peak = Math.max(peak, loaded.size);
      events.push(`start ${model}`);
      await sleep(ms);
      events.push(`end ${model}`);
      return model;
    },
  };
}

async function demo(): Promise<void> {
  // 1) max 1: gleiche Modelle parallel, ein anderes wartet und entlädt vorher.
  let server = fakeServer();
  let exclusive = createExclusive({ maxModels: 1, ...server.deps, pollMs: 5 });
  const results = await Promise.all([
    exclusive('writer', server.call('writer', 40)),
    exclusive('writer', server.call('writer', 40)),
    exclusive('classifier', server.call('classifier', 10)),
  ]);
  assert.deepEqual(results, ['writer', 'writer', 'classifier']);
  assert.deepEqual(server.events, ['start writer', 'start writer', 'end writer', 'end writer', 'unload writer', 'start classifier', 'end classifier']);
  assert.equal(server.peak(), 1, 'nie zwei Modelle zugleich geladen');

  // 2) Ein Fehler in fn gibt das Modell frei.
  await assert.rejects(exclusive('writer', async () => { throw new Error('kaputt'); }), /kaputt/);
  assert.equal(await exclusive('classifier', async () => 'läuft'), 'läuft');

  // 3) Entladen hängt → nach Timeout hart beenden, dann weiter.
  server = fakeServer({ stuck: 'writer', killWorks: true });
  server.loaded.add('writer');
  exclusive = createExclusive({ maxModels: 1, ...server.deps, pollMs: 5, timeoutMs: 30 });
  await exclusive('classifier', server.call('classifier', 1));
  assert.deepEqual(server.events.slice(0, 2), ['unload writer', 'kill writer']);

  // 4) Auch das Beenden hilft nicht → ablehnen. Die Kette bleibt danach benutzbar.
  server = fakeServer({ stuck: 'writer' });
  server.loaded.add('writer');
  exclusive = createExclusive({ maxModels: 1, ...server.deps, pollMs: 5, timeoutMs: 30 });
  await assert.rejects(exclusive('classifier', server.call('classifier', 1)), /classifier wird NICHT geladen/);
  assert.ok(!server.events.includes('start classifier'));
  assert.equal(await exclusive('writer', server.call('writer', 1)), 'writer', 'spätere Anfragen laufen trotz der Ablehnung');

  // 5) max 2: zwei verschiedene Modelle parallel, das dritte wartet.
  server = fakeServer();
  exclusive = createExclusive({ maxModels: 2, ...server.deps, pollMs: 5 });
  await Promise.all([exclusive('a', server.call('a', 30)), exclusive('b', server.call('b', 30)), exclusive('c', server.call('c', 5))]);
  assert.deepEqual(server.events.slice(0, 2), ['start a', 'start b']);
  assert.equal(server.peak(), 2);
  assert.equal(aliasPattern('qwen2.5-7b'), '--alias qwen2\\.5-7b ');
  assert.equal(aliasPattern('.*'), '--alias \\.\\* ');
  assert.ok(new RegExp(aliasPattern('a.b')).test('llama-server --alias a.b --port 1'));
  assert.ok(!new RegExp(aliasPattern('a.b')).test('llama-server --alias axb --port 1'));
  console.log('ok: Exklusiver Modell-Schalter geprüft');
}

demo().catch(err => { console.error(err); process.exit(1); });

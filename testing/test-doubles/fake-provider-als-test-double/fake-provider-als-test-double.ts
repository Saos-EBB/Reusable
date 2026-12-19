/*
 * Fake-LLM: vorgegebene Antworten in Reihenfolge, Errors werden geworfen, Aufrufe aufgezeichnet
 *
 * Wozu:      Code, der ein Sprachmodell aufruft (Antwort prüfen, bei Fehler wiederholen, auf ein zweites
 *            Modell ausweichen), soll ohne Netz, ohne Schlüssel und in Millisekunden testbar sein.
 *            `fakeProvider([...])` erfüllt dieselbe Schnittstelle wie ein echter Anbieter und spielt
 *            ein Drehbuch ab: Text → wird geliefert, `Error` → wird geworfen.
 * Ablauf:    1. Schnittstelle `LlmProvider` so schmal wie möglich (`complete(request)`).
 *            2. `fakeProvider(answers)`: jeder Aufruf nimmt den nächsten Eintrag der Liste.
 *            3. Jeder Request landet in `calls`. Der Test prüft damit auch, WAS gefragt wurde
 *               (z. B. dass der zweite Versuch den Fehler des ersten erwähnt).
 *            4. Liste aufgebraucht → klarer Fehler mit der Aufrufnummer, kein `undefined`.
 * Herkunft:  eigenes Projekt (privat): test/helpers/fake-provider.ts, test/fake-provider.test.ts
 * Braucht:   nichts außer Node (geprüft mit Node 22)
 * Starten:   node --test fake-provider-als-test-double.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test fake-provider-als-test-double.ts` und tsc --noEmit --strict
 *
 * Fallstricke:
 * - Das Fake gehört zu den Tests, nicht in den Produktivcode. Der Code unter Test bekommt den Provider
 *   als Parameter, er holt ihn sich nicht selbst.
 * - Zeiten aus dem Provider lesen (`capabilities.retryDelaysMs`), nicht fest im Code: das Fake setzt
 *   sie auf 0, sonst wartet jeder Retry-Test echte Sekunden.
 * - Ein Fake prüft nicht, ob der echte Anbieter die Anfrage versteht. Dafür braucht es zusätzlich einen
 *   Test des Adapters gegen einen lokalen Mock-Server (siehe Eintrag node-test-mit-mock-http-server-und-tmpdir).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// ── Schnittstelle (im Projekt: llm/provider.ts) ─────────────────────────────

interface LlmRequest { system: string; user: string; json?: boolean }

interface Capabilities {
  jsonMode: boolean;
  /** Pause vor Versuch 2, 3, ...; die Länge bestimmt die Zahl der Wiederholungen. */
  retryDelaysMs: number[];
}

interface LlmProvider {
  readonly name: string;
  readonly capabilities: Capabilities;
  complete(request: LlmRequest): Promise<string>;
}

class LlmError extends Error {
  readonly provider: string;
  constructor(message: string, provider: string) {
    super(message);
    this.name = 'LlmError';
    this.provider = provider;
  }
}

// ── Das Test-Double (im Projekt: test/helpers/fake-provider.ts) ─────────────

interface FakeProvider extends LlmProvider {
  /** Jeder Request, den der Code unter Test geschickt hat, in Reihenfolge. */
  readonly calls: LlmRequest[];
}

function fakeProvider(
  answers: readonly (string | Error)[],
  options: { name?: string; capabilities?: Partial<Capabilities> } = {},
): FakeProvider {
  const calls: LlmRequest[] = [];
  const name = options.name ?? 'fake';
  return {
    name,
    // Brauchbare Standardwerte, einzeln überschreibbar: so testet man "Anbieter kann kein JSON" in einer Zeile.
    capabilities: { jsonMode: true, retryDelaysMs: [0, 0], ...options.capabilities },
    calls,
    complete(request) {
      calls.push(request);
      const answer = answers[calls.length - 1];
      if (answer === undefined) {
        // Ohne diese Zeile käme `undefined` als "Antwort" zurück, und der Test scheitert irgendwo
        // weit weg mit einer rätselhaften Meldung.
        return Promise.reject(new LlmError(`fakeProvider: keine Antwort für Aufruf ${calls.length} hinterlegt`, name));
      }
      // Promise.reject statt throw: der echte Provider ist async, Fehler kommen also als Rejection.
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

// ── Code unter Test: Retry und Ausweichen auf einen zweiten Anbieter ────────

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Verlangt gültiges JSON. Bei Fehler oder kaputtem JSON: wiederholen, mit Hinweis auf den Fehler. */
async function completeJson(provider: LlmProvider, request: LlmRequest): Promise<unknown> {
  let lastError: unknown;
  let user = request.user;
  for (let attempt = 0; attempt <= provider.capabilities.retryDelaysMs.length; attempt++) {
    if (attempt > 0) await sleep(provider.capabilities.retryDelaysMs[attempt - 1]!);
    try {
      return JSON.parse(await provider.complete({ ...request, user, json: true }));
    } catch (error) {
      lastError = error;
      if (error instanceof SyntaxError) user = `${request.user}\n\nDie letzte Antwort war kein gültiges JSON. Nur JSON ausgeben.`;
    }
  }
  throw new LlmError(`${provider.name}: keine brauchbare Antwort (${(lastError as Error).message})`, provider.name);
}

async function completeWithFallback(providers: LlmProvider[], request: LlmRequest): Promise<unknown> {
  const failures: string[] = [];
  for (const provider of providers) {
    try {
      return await completeJson(provider, request);
    } catch (error) {
      failures.push((error as Error).message);
    }
  }
  throw new Error(`alle Anbieter gescheitert: ${failures.join(' | ')}`);
}

// ── Tests ───────────────────────────────────────────────────────────────────

const REQUEST: LlmRequest = { system: 'Bewerte die Stelle.', user: 'Titel: Entwickler' };

test('liefert die hinterlegten Antworten der Reihe nach und zeichnet Aufrufe auf', async () => {
  const provider = fakeProvider(['erste', 'zweite']);
  assert.equal(await provider.complete({ system: 's', user: 'a' }), 'erste');
  assert.equal(await provider.complete({ system: 's', user: 'b' }), 'zweite');
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[1]?.user, 'b');
});

test('ein Error in der Liste wird geworfen; aufgebrauchte Liste gibt einen klaren Fehler', async () => {
  const provider = fakeProvider([new Error('kaputt')]);
  await assert.rejects(() => provider.complete(REQUEST), /kaputt/);
  await assert.rejects(() => provider.complete(REQUEST), /keine Antwort für Aufruf 2/);
});

test('Retry-Pfad: Netzfehler, dann kaputtes JSON, dann gut', async () => {
  const provider = fakeProvider([new Error('timeout'), 'kein json', '{"fit":"gut"}']);
  assert.deepEqual(await completeJson(provider, REQUEST), { fit: 'gut' });
  assert.equal(provider.calls.length, 3);
  // Über die Aufzeichnung prüfbar: erst der dritte Versuch trägt den JSON-Hinweis.
  assert.equal(provider.calls[1]?.user, REQUEST.user);
  assert.match(provider.calls[2]!.user, /kein gültiges JSON/);
});

test('Fallback-Pfad: erster Anbieter gibt auf, zweiter antwortet', async () => {
  const primary = fakeProvider([new Error('503'), new Error('503'), new Error('503')], { name: 'primary' });
  const backup = fakeProvider(['{"fit":"ok"}'], { name: 'backup' });
  assert.deepEqual(await completeWithFallback([primary, backup], REQUEST), { fit: 'ok' });
  assert.equal(primary.calls.length, 3, 'ein Versuch + zwei Wiederholungen');
  assert.equal(backup.calls.length, 1);
});

test('Fähigkeiten überschreibbar: ohne Wiederholungen scheitert es sofort', async () => {
  const provider = fakeProvider([new Error('503'), '{"nie":"erreicht"}'], { capabilities: { retryDelaysMs: [] } });
  await assert.rejects(() => completeWithFallback([provider], REQUEST), /alle Anbieter gescheitert: fake: keine brauchbare Antwort \(503\)/);
  assert.equal(provider.calls.length, 1);
});

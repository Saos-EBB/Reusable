/*
 * React-Hooks unter node:test: eigenes renderHook, flushAsync, FakeEventSource
 *
 * Wozu:      Hooks mit State, Effects, fetch und Server-Sent Events testen, ohne jsdom und ohne
 *            @testing-library. Solange ein Hook kein DOM-Element anfasst, reicht react-test-renderer:
 *            er führt State-Updates und Effects aus, mehr braucht ein Hook-Test nicht.
 * Ablauf:    1. IS_REACT_ACT_ENVIRONMENT setzen, damit act() nicht warnt.
 *            2. renderHook: eine Mini-Komponente ruft den Hook auf und legt den Rückgabewert in
 *               `result.current`; rerender/unmount laufen jeweils in act().
 *            3. flushAsync: einmal durch die Event-Schleife, damit fetch().then(setState) durch ist.
 *            4. FakeEventSource global einsetzen, im Test Nachrichten von Hand schicken, danach
 *               wieder entfernen.
 * Herkunft:  eigenes Projekt (privat): test/render-hook.ts, Nutzung in test/hook-cc.test.ts
 * Braucht:   react 19.3, react-test-renderer 19.3 (geprüft mit Node 22). Kein jsdom.
 * Starten:   node --test react-hooks-testen-ohne-testing-library.ts
 * Geprüft:   ja, am 2026-11-16 mit node --test react-hooks-testen-ohne-testing-library.ts
 *            (in einem Ordner mit installiertem react + react-test-renderer)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement, useEffect, useState } from 'react';
import TestRenderer from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';

// ------------------------------------------------------------- Test-Werkzeug
// (im Projekt eine eigene Datei test/render-hook.ts, die jede Hook-Testdatei importiert)

// Ohne dieses Flag schreibt React bei jedem act() "The current testing environment is not
// configured to support act(...)". @testing-library/react setzt es intern, hier von Hand.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export function renderHook<TResult, TProps>(
  callback: (props: TProps) => TResult,
  initialProps: TProps,
): { result: { current: TResult }; rerender: (props: TProps) => void; unmount: () => void } {
  // Ein Objekt statt eines Werts: der Test hält die Referenz und sieht nach jedem Render den
  // neuen Stand. `const { current } = result` im Test wäre ein eingefrorener alter Wert.
  const result = { current: undefined as unknown as TResult };

  function TestComponent({ hookProps }: { hookProps: TProps }) {
    result.current = callback(hookProps);
    return null;
  }

  let renderer!: ReactTestRenderer;
  // act() arbeitet Render und Effects ab, bevor es zurückkehrt. Ohne act() wäre
  // result.current nach create() noch undefined.
  act(() => {
    renderer = TestRenderer.create(createElement(TestComponent, { hookProps: initialProps }));
  });

  return {
    result,
    rerender(props) {
      act(() => { renderer.update(createElement(TestComponent, { hookProps: props })); });
    },
    unmount() {
      act(() => { renderer.unmount(); }); // löst die Aufräumfunktionen der Effects aus
    },
  };
}

// Lässt anhängige Promise-Ketten ablaufen. setImmediate kommt erst dran, wenn alle schon
// eingereihten Microtasks (also .then-Stufen) fertig sind; `await Promise.resolve()` würde nur
// eine einzige Stufe weiterschalten. Immer in act() aufrufen: `await act(async () => { await flushAsync(); })`,
// sonst landet das setState aus der Kette außerhalb von act().
export function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

// Node kennt EventSource nicht global. Der Ersatz merkt sich alle Instanzen, damit der Test die
// zuletzt vom Hook erzeugte greifen und Nachrichten hineinschieben kann.
export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  onmessage: ((e: { data: string }) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  emit(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }

  close(): void {
    this.closed = true;
  }

  static install(): void {
    FakeEventSource.instances = [];
    (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  }

  // Wieder entfernen, sonst sehen spätere Tests im selben Prozess den Ersatz samt alter Instanzen.
  static uninstall(): void {
    delete (globalThis as { EventSource?: unknown }).EventSource;
  }

  static latest(): FakeEventSource {
    const es = FakeEventSource.instances.at(-1);
    if (!es) throw new Error('no EventSource was created');
    return es;
  }
}

// fetch für einen Test ersetzen; die Rückgabe stellt das Original wieder her (passt zu t.after).
function withFetch(impl: typeof fetch): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => { globalThis.fetch = original; };
}

// ------------------------------------------------ Beispiel-Hooks unter Test

// Lädt einen Wert, sobald `active` wahr ist.
function useGreeting(active: boolean) {
  const [greeting, setGreeting] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    fetch('/api/greeting')
      .then((r) => r.json())
      .then((body: { text: string }) => { if (!cancelled) setGreeting(body.text); });
    return () => { cancelled = true; };
  }, [active]);
  return { greeting };
}

// Sammelt Fortschrittsmeldungen eines Server-Sent-Events-Stroms.
function useProgress(runId: string) {
  const [done, setDone] = useState(0);
  useEffect(() => {
    const es = new EventSource(`/api/runs/${runId}/events`);
    es.onmessage = (e) => setDone((JSON.parse(e.data) as { done: number }).done);
    return () => es.close();
  }, [runId]);
  return done;
}

// ---------------------------------------------------------------------- Tests

test('fetch im Effect: Ergebnis steht nach flushAsync in result.current', async (t) => {
  t.after(withFetch((async () => ({ json: async () => ({ text: 'hello' }) })) as unknown as typeof fetch));

  const { result, unmount } = renderHook(({ active }) => useGreeting(active), { active: true });
  assert.equal(result.current.greeting, null); // Effect lief, die Promise-Kette noch nicht

  await act(async () => { await flushAsync(); });
  assert.equal(result.current.greeting, 'hello');
  unmount();
});

test('rerender mit neuen Props löst den Effect aus', async (t) => {
  let calls = 0;
  t.after(withFetch((async () => { calls++; return { json: async () => ({ text: 'hi' }) }; }) as unknown as typeof fetch));

  const { result, rerender, unmount } = renderHook(({ active }) => useGreeting(active), { active: false });
  await act(async () => { await flushAsync(); });
  assert.equal(calls, 0);

  rerender({ active: true });
  await act(async () => { await flushAsync(); });
  assert.equal(calls, 1);
  assert.equal(result.current.greeting, 'hi');
  unmount();
});

test('EventSource: Nachrichten ändern den State, unmount schließt den Strom', (t) => {
  FakeEventSource.install();
  t.after(() => FakeEventSource.uninstall());

  const { result, rerender, unmount } = renderHook(({ id }) => useProgress(id), { id: 'a' });
  const first = FakeEventSource.latest();
  assert.equal(first.url, '/api/runs/a/events');

  // emit() ruft setState auf, also in act(); sonst warnt React und result.current ist veraltet.
  act(() => first.emit({ done: 3 }));
  assert.equal(result.current, 3);

  rerender({ id: 'b' }); // neue Abhängigkeit: alter Strom zu, neuer auf
  assert.equal(first.closed, true);
  assert.equal(FakeEventSource.instances.length, 2);

  unmount();
  assert.equal(FakeEventSource.latest().closed, true);
});

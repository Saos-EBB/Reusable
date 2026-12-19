/*
Spinner und Sammel-Fortschritt im Terminal (TTY vs. Pipe)

Wozu:      Ein länger laufendes CLI-Skript soll im Terminal zeigen, dass es lebt, aber Logdateien, Pipes
           und CI nicht mit hunderten Spinner-Bildern füllen. Mehrere parallele Aufgaben teilen sich
           dabei EINE Statuszeile.
Ablauf:    1. Beim Erzeugen prüfen: ist die Ausgabe ein Terminal (`isTTY`)?
           2. TTY: ein Timer zeichnet alle 80 ms `\r` + Spinnerzeichen + Meldung neu (gleiche Zeile).
              `update()` ändert nur die Meldung, gezeichnet wird ausschließlich vom Timer.
           3. Kein TTY: nichts animieren. Einzel-Fortschritt schweigt bis zur Abschlusszeile,
              Sammel-Fortschritt schreibt höchstens eine normale Zeile pro Sekunde.
           4. Abschluss (`succeed`/`fail`/`stop`): Timer stoppen, Spinnerzeile löschen, dann die
              Abschlusszeile mit Zeilenende schreiben. Alles idempotent.
Herkunft:  eigenes Projekt (privat): lib/progress.ts, test/progress.test.ts (inhaltsgleich in
           eigenes Projekt (privat)/tools/scrape-to-mail: lib/progress.ts)
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node terminal-spinner-tty-bewusst.ts          (im Terminal sieht man die Animation)
Geprüft:   ja, am 2026-11-16 mit `node terminal-spinner-tty-bewusst.ts` (in einer Pipe; der TTY-Zweig läuft
           dabei gegen einen nachgebauten Ausgabestrom mit isTTY=true, die Animation selbst wurde nicht in
           einem echten Terminal angesehen) und `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --types node` (Befehl am 2026-12-03 korrigiert: mit nodenext scheitert await auf oberster Ebene, TS1309)

Fallstricke:
- `\r` springt nur an den Anfang der AKTUELLEN Bildschirmzeile. Ist die Meldung breiter als das Terminal,
  bricht sie um, und jedes Bild überschreibt nur noch die letzte Umbruchzeile: der Anfang bleibt stehen
  und stapelt sich. Darum jede Zeile hart auf die Terminalbreite kürzen.
- Vor der Abschlusszeile die Spinnerzeile löschen (mit Leerzeichen überschreiben oder ESC[2K), sonst
  bleiben Reste einer längeren Meldung hinter dem kürzeren Abschluss stehen.
- Ein Spinner pro paralleler Aufgabe geht nicht: alle schreiben per `\r` auf dieselbe Zeile und
  überschreiben sich gegenseitig. Ein Timer, eine zusammengesetzte Zeile.
- Aufgaben, die noch auf ihren Start warten, als "wartet…" zeigen. "0/0" sieht nach "fertig, nichts
  gefunden" aus.
- Der Timer hält den Prozess am Leben. `stop()` gehört in ein `finally`, sonst hängt das Skript nach
  einem Fehler. (Alternative: `timer.unref()`, dann endet der Prozess trotzdem.)
- Im Original schreiben `succeed()` und danach `fail()` beide eine Zeile. Hier zählt nur der erste Abschluss.
- `console.log` anderer Programmteile während der Animation zerreißt die Zeile. Entweder über den
  Fortschritt melden oder vorher stoppen.
*/
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 80;
const PLAIN_EVERY_MS = 1000;

/** Der Teil von process.stdout, den das Muster braucht. Als Typ herausgezogen, damit Tests einen Nachbau geben können. */
export interface Output {
  isTTY?: boolean;
  columns?: number;
  write(text: string): unknown;
}

/** Kürzt auf die Terminalbreite (siehe erster Fallstrick). Ohne bekannte Breite: 80. */
export function fitToWidth(line: string, columns = process.stdout.columns || 80): string {
  // `>=`: auch eine Zeile, die die letzte Spalte genau füllt, löst in manchen Terminals den Umbruch aus.
  return line.length >= columns ? `${line.slice(0, columns - 2)}…` : line;
}

/** Gemeinsamer Kern: eine Zeile, die ein Timer neu zeichnet, solange `text()` etwas liefert. */
function createLine(out: Output, text: () => string) {
  const tty = out.isTTY === true;
  let frame = 0;
  let drawnLength = 0;
  let stopped = false;

  const timer = tty
    ? setInterval(() => {
        const line = fitToWidth(`${FRAMES[frame++ % FRAMES.length]} ${text()}`, out.columns || 80);
        out.write(`\r${line}`);
        drawnLength = line.length;
      }, FRAME_MS)
    : null;

  return {
    tty,
    isStopped: () => stopped,
    /** true nur beim ersten Aufruf: der Aufrufer weiß so, ob er seine Abschlusszeile schreiben darf. */
    stop(): boolean {
      if (stopped) return false;
      stopped = true;
      if (timer) clearInterval(timer);
      // Zeile leeren und Cursor wieder an den Anfang, damit die nächste Ausgabe sauber beginnt.
      if (tty && drawnLength > 0) out.write(`\r${' '.repeat(drawnLength)}\r`);
      return true;
    },
  };
}

// ── Einzel-Fortschritt ───────────────────────────────────────────────────────────────────────────────
export interface Progress {
  update(message: string): void;
  succeed(message: string): void;
  fail(message: string): void;
  stop(): void;
}

export function createProgress(initial = '', out: Output = process.stdout): Progress {
  let message = initial;
  const line = createLine(out, () => message);
  const finish = (mark: string, text: string) => {
    if (line.stop()) out.write(`${mark} ${text}\n`);
  };
  return {
    // Kein write hier: im TTY zeichnet der Timer, ohne TTY wären Zwischenstände nur Rauschen im Log.
    update(text) { if (!line.isStopped()) message = text; },
    succeed(text) { finish('✓', text); },
    fail(text) { finish('✗', text); },
    stop() { line.stop(); },
  };
}

// ── Sammel-Fortschritt für mehrere parallele Quellen ─────────────────────────────────────────────────
export interface AggregateProgress {
  report(source: string, current: number, total: number): void;
  stop(): void;
}

export function createAggregateProgress(sources: string[], out: Output = process.stdout): AggregateProgress {
  // `started` trennt "läuft, 0 von 12" von "hat noch gar nicht angefangen".
  const state = new Map(sources.map((s) => [s, { current: 0, total: 0, started: false }]));
  const render = () =>
    sources
      .map((s) => {
        const st = state.get(s)!;
        return st.started ? `${s} ${st.current}/${st.total}` : `${s} wartet…`;
      })
      .join(' · ');

  const line = createLine(out, render);
  let lastPlain = 0;

  return {
    report(source, current, total) {
      if (line.isStopped() || !state.has(source)) return;
      state.set(source, { current, total, started: true });
      if (line.tty) return; // der Timer zeichnet
      // Ohne TTY: report() kann hundertmal pro Sekunde kommen. Drosseln statt jede Meldung zu drucken.
      const now = Date.now();
      if (now - lastPlain > PLAIN_EVERY_MS) {
        out.write(`${render()}\n`);
        lastPlain = now;
      }
    },
    stop() { line.stop(); },
  };
}

// ── Demo / Selbsttest ────────────────────────────────────────────────────────────────────────────────
/** Nachgebauter Ausgabestrom, der mitschreibt. */
function fakeOutput(isTTY: boolean, columns = 40): Output & { chunks: string[] } {
  const chunks: string[] = [];
  return { isTTY, columns, chunks, write: (text: string) => chunks.push(text) };
}

async function selfTest(): Promise<void> {
  // Breite kürzen
  assert.equal(fitToWidth('x'.repeat(39), 40), 'x'.repeat(39));
  const fitted = fitToWidth('y'.repeat(60), 40);
  assert.ok(fitted.length < 40 && fitted.endsWith('…'));

  // Kein TTY: nur die Abschlusszeile, keine Steuerzeichen, zweiter Abschluss wird ignoriert.
  const pipe = fakeOutput(false);
  const quiet = createProgress('lade', pipe);
  quiet.update('lade 1/3');
  quiet.succeed('fertig');
  quiet.fail('zu spät');
  quiet.stop();
  assert.deepEqual(pipe.chunks, ['✓ fertig\n']);

  // TTY: Bilder beginnen mit \r, überlange Meldung bleibt unter der Breite, Abschluss löscht die Zeile.
  const term = fakeOutput(true, 40);
  const spinner = createProgress('kurz', term);
  await sleep(FRAME_MS * 2 + 40);
  spinner.update('eine Meldung, die deutlich breiter ist als die vierzig Spalten dieses Terminals');
  await sleep(FRAME_MS * 2 + 40);
  spinner.fail('abgebrochen');
  const frames = term.chunks.slice(0, -2);
  assert.ok(frames.length >= 3, `mindestens 3 Bilder, waren ${frames.length}`);
  assert.ok(frames.every((f) => f.startsWith('\r') && f.length - 1 < 40 && !f.includes('\n')));
  assert.match(term.chunks.at(-2)!, /^\r +\r$/, 'Zeile wird vor dem Abschluss geleert');
  assert.equal(term.chunks.at(-1), '✗ abgebrochen\n');
  const countAfterStop = term.chunks.length;
  await sleep(FRAME_MS * 2);
  assert.equal(term.chunks.length, countAfterStop, 'nach dem Abschluss zeichnet der Timer nicht weiter');

  // Sammel-Fortschritt ohne TTY: gedrosselt, wartende Quelle sichtbar, unbekannte Quelle ignoriert.
  const log = fakeOutput(false);
  const many = createAggregateProgress(['alpha', 'beta'], log);
  for (let i = 1; i <= 50; i++) many.report('alpha', i, 50);
  many.report('gamma', 1, 1);
  many.stop();
  many.report('beta', 1, 2);
  assert.deepEqual(log.chunks, ['alpha 1/50 · beta wartet…\n']);

  // Sammel-Fortschritt im TTY: eine gemeinsame Zeile.
  const term2 = fakeOutput(true, 80);
  const shared = createAggregateProgress(['alpha', 'beta'], term2);
  shared.report('alpha', 3, 10);
  await sleep(FRAME_MS + 40);
  shared.stop();
  assert.match(term2.chunks[0]!, /^\r. alpha 3\/10 · beta wartet…$/);
}

async function demo(): Promise<void> {
  await selfTest();

  // Echte Ausgabe: im Terminal animiert, in einer Pipe nur die Abschlusszeilen.
  const progress = createProgress('verbinde …');
  try {
    for (let i = 1; i <= 5; i++) {
      await sleep(150);
      progress.update(`lade Seite ${i}/5`);
    }
    progress.succeed('5 Seiten geladen');
  } finally {
    progress.stop(); // auch bei einem Fehler: sonst läuft der Timer weiter und der Prozess endet nicht
  }

  const sources = ['alpha', 'beta', 'gamma'];
  const aggregate = createAggregateProgress(sources);
  try {
    // gamma startet verzögert und steht bis dahin als "wartet…" in der Zeile.
    await Promise.all(sources.map(async (source, index) => {
      await sleep(index * 250);
      for (let i = 0; i <= 4; i++) {
        aggregate.report(source, i, 4);
        await sleep(100);
      }
    }));
  } finally {
    aggregate.stop();
  }
  console.log('✓ alle Quellen fertig');
  console.log('Demo ok');
}

await demo();

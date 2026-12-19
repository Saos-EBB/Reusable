/*
 * Kompilierte Java-Konsolenprogramme im Browser (CheerpJ) mit eigenem stdin/stdout
 *
 * Wozu:      Alte Java-Übungsprogramme (Scanner-Eingabe, System.out) sollen auf einer Webseite spielbar
 *            sein, ohne sie umzuschreiben und ohne Server. CheerpJ führt das fertige JAR per WebAssembly
 *            aus. Die öffentliche API kennt aber kein stdin: ein `Scanner.nextLine()` würde ewig warten.
 * Ablauf:    1. Laufzeit erst bei Bedarf laden (warmUp): Skript-Tag einfügen, cheerpjInit().
 *            2. Die interne Funktion `cheerpOSInitFds` ersetzen. Sie gibt jedem Java-Prozess seine
 *               Dateideskriptoren 0/1/2. Wir hängen dort eine eigene Konsole (Session) ein.
 *            3. Session.read: Java will lesen. Liegt eine Zeile bereit, sofort liefern, sonst den Leser
 *               merken und bedienen, sobald sendLine() kommt. Nach end() gibt es 0 Bytes = Dateiende.
 *            4. Session.write: Bytes von stdout/stderr dekodieren und an die eigene Anzeige geben.
 *            5. runJava(): Session als „startend“ vormerken, cheerpjRunMain() aufrufen, Griff
 *               { sendLine, stop } zurückgeben.
 * Herkunft:  eigenes Projekt (privat): src/projects/widgets/java-runner.ts (Aufrufer: src/projects/widgets/grundlagen.ts)
 * Braucht:   CheerpJ 4.3 (extern, Loader von cjrtnc.leaningtech.com), ein JAR mit Main-Klasse, Browser
 *            mit WebAssembly. Lizenz: CheerpJ ist für private, nicht kommerzielle Projekte kostenlos
 *            (Community License) und verlangt einen sichtbaren Hinweis auf CheerpJ; kommerziell
 *            kostenpflichtig. Vor Einsatz die aktuelle Lizenz lesen.
 * Starten:   node java-im-browser-cheerpj-stdin.ts     (Demo: prüft nur die stdin/stdout-Brücke)
 *            Im Browser: npx tsc --target es2022 --module es2022 java-im-browser-cheerpj-stdin.ts,
 *            dann aus einem Modul: const p = await runJava('Main', '/app/demo.jar', [], io)
 * Geprüft:   nein, nur teilweise am 2026-11-15: die Session-Brücke (Blockieren, Zeilen, Dateiende,
 *            geteilte UTF-8-Zeichen) lief mit `node java-im-browser-cheerpj-stdin.ts`, dazu
 *            `tsc --noEmit --strict`. Die CheerpJ-Laufzeit selbst war in der Prüfumgebung nicht
 *            erreichbar; das Einhängen in cheerpOSInitFds ist aus dem Original übernommen und dort
 *            mit Version 4.3 in Betrieb.
 */

// Exakte Version, kein „latest“: cheerpOSInitFds und cheerpjCreateConsole sind INTERNE Globals der
// Laufzeit, keine dokumentierte API. Jede neue Version kann sie umbenennen. Vor dem Hochsetzen die
// Brücke neu testen.
const LOADER_URL = 'https://cjrtnc.leaningtech.com/4.3/loader.js';

// Signatur, mit der die Laufzeit liest und schreibt: Puffer, Startposition, Länge, und ein Callback,
// dem man die Zahl der verarbeiteten Bytes meldet. Der Callback darf SPÄTER gerufen werden; genau
// das macht blockierendes Lesen möglich.
type IoCallback = (
  param: unknown,
  fileOffset: number,
  buf: Uint8Array,
  off: number,
  len: number,
  done: (bytes: number) => void,
) => void;

declare global {
  function cheerpjInit(options?: { version?: number; status?: string }): Promise<void>;
  function cheerpjRunMain(mainClass: string, classPath: string, ...args: string[]): Promise<number>;
  function cheerpjCreateConsole(param: unknown, read: IoCallback | null, write: IoCallback): { refCount: number };
  var cheerpOSInitFds: (fds: unknown[]) => void;
}

export interface JavaIO {
  onOutput(text: string): void;
  onExit(code: number): void;
}

export interface JavaProcess {
  sendLine(line: string): void;
  /** Meldet Dateiende auf stdin. Scanner wirft dann NoSuchElementException, das Programm endet. */
  stop(): void;
}

/** Verbindet einen Java-Prozess mit der eigenen Ein- und Ausgabe. */
export class Session {
  private pending: number[] = []; // getippte, noch nicht gelesene Bytes
  private waiter: { buf: Uint8Array; off: number; len: number; done: (n: number) => void } | null = null;
  // EIN Decoder pro Session mit stream: true: ein Umlaut besteht aus zwei Bytes und kann genau an
  // der Grenze zweier write-Aufrufe geteilt sein. Ein frischer Decoder je Aufruf gäbe „�“ aus.
  private decoder = new TextDecoder('utf-8');
  private encoder = new TextEncoder();
  private ended = false;
  private io: JavaIO;

  constructor(io: JavaIO) {
    this.io = io;
  }

  // Als Pfeilfunktionen, weil die Laufzeit sie ohne `this` aufruft.
  read: IoCallback = (_param, _offset, buf, off, len, done) => {
    this.waiter = { buf, off, len, done };
    this.deliver();
  };

  write: IoCallback = (_param, _offset, buf, off, len, done) => {
    // Nach stop() nichts mehr anzeigen (die Stacktrace-Ausgabe des abbrechenden Scanners).
    if (!this.ended) this.io.onOutput(this.decoder.decode(buf.subarray(off, off + len), { stream: true }));
    done(len); // immer bestätigen, sonst hängt der Java-Thread im Schreiben
  };

  sendLine(line: string): void {
    this.pending.push(...this.encoder.encode(line + '\n'));
    this.deliver();
  }

  end(): void {
    this.ended = true;
    this.deliver();
  }

  private deliver(): void {
    const w = this.waiter;
    if (!w) return; // Java wartet gerade nicht: Eingabe bleibt in pending liegen
    if (this.ended) {
      this.waiter = null;
      w.done(0); // 0 Bytes = Dateiende
      return;
    }
    if (this.pending.length === 0) return; // nichts da: Leser bleibt gemerkt = blockiert
    this.waiter = null;
    const n = Math.min(w.len, this.pending.length);
    w.buf.set(this.pending.splice(0, n), w.off);
    w.done(n);
  }
}

// Übergabe an cheerpOSInitFds: die Laufzeit ruft die Funktion ohne Argument von uns auf, also muss
// die gerade startende Session über eine Modulvariable hinüber. Folge: nicht zwei Programme im
// selben Tick starten.
let starting: Session | null = null;
let runtime: Promise<void> | null = null;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error('Java-Laufzeit konnte nicht geladen werden'));
    document.head.appendChild(el);
  });
}

/**
 * Lädt und startet die Laufzeit genau einmal. Früh aufrufen (z. B. beim Aufklappen der Karte), um
 * die Startzeit von einigen Sekunden zu verstecken; aber nie beim bloßen Seitenaufruf:
 * Das Skript kommt von einem fremden Server (IP-Adresse geht an Dritte), also erst nach Zustimmung.
 */
export function warmUp(): Promise<void> {
  runtime ??= (async () => {
    await loadScript(LOADER_URL);
    await cheerpjInit({ version: 17, status: 'none' }); // Java 17, ohne eigene Ladeanzeige
    // Für Prozesse, die nicht wir gestartet haben: Konsole, die sofort Dateiende meldet und
    // Ausgabe verwirft.
    const discard = new Session({ onOutput() {}, onExit() {} });
    discard.end();
    globalThis.cheerpOSInitFds = (fds) => {
      const session = starting ?? discard;
      starting = null;
      const fd = cheerpjCreateConsole(session, session.read, session.write);
      const entry = { fileData: fd, offset: 0, flags: 0 };
      fds[0] = entry; // stdin
      fds[1] = entry; // stdout
      fds[2] = entry; // stderr
      fd.refCount += 3;
    };
  })();
  // Fehlgeschlagenen Versuch nicht für immer merken: beim nächsten Klick neu versuchen.
  runtime.catch(() => (runtime = null));
  return runtime;
}

export async function runJava(mainClass: string, jarPath: string, args: string[], io: JavaIO): Promise<JavaProcess> {
  await warmUp();
  const session = new Session(io);
  starting = session;
  // Nicht abwarten: das Promise erfüllt sich erst, wenn main() zurückkehrt.
  // jarPath ist ein Pfad im virtuellen Dateisystem; Dateien der eigenen Seite liegen unter /app/.
  cheerpjRunMain(mainClass, jarPath, ...args)
    .then((code) => io.onExit(code))
    .catch(() => io.onExit(1));
  return {
    sendLine: (line) => session.sendLine(line),
    stop: () => session.end(),
  };
}

// ---------- Demo (Node): die Brücke ohne CheerpJ, ein nachgestellter Java-Leser ----------

if (typeof document === 'undefined') {
  // Eigene Mini-Prüfungen statt node:assert: so übersetzt tsc die Datei für den Browser, ohne
  // dass @types/node installiert sein muss.
  const fail = (message: string): never => {
    throw new Error(message);
  };
  const assert = {
    ok: (value: unknown, message = 'ok'): void => void (value || fail(message)),
    equal: (a: unknown, b: unknown, message = ''): void => void (a === b || fail(`${message} ${String(a)} !== ${String(b)}`)),
    deepEqual: (a: unknown, b: unknown, message = ''): void => assert.equal(JSON.stringify(a), JSON.stringify(b), message),
    match: (text: string, pattern: RegExp, message = ''): void => void (pattern.test(text) || fail(`${message} ${text}`)),
  };
  let output = '';
  const session = new Session({ onOutput: (t) => (output += t), onExit() {} });

  // So liest die Laufzeit: Puffer hinhalten, auf den Callback warten.
  const javaRead = (len: number): Promise<string | null> =>
    new Promise((resolve) => {
      const buf = new Uint8Array(64);
      session.read(null, 0, buf, 0, len, (n) => resolve(n === 0 ? null : new TextDecoder().decode(buf.subarray(0, n))));
    });

  // 1. Lesen blockiert, bis eine Zeile kommt.
  let got: string | null | undefined;
  const reading = javaRead(64).then((s) => (got = s));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(got, undefined, 'ohne Eingabe wartet der Leser');
  session.sendLine('3');
  await reading;
  assert.equal(got, '3\n');

  // 2. Eingabe vor dem Lesen bleibt liegen; kleiner Puffer bekommt nur einen Teil.
  session.sendLine('hallo');
  assert.equal(await javaRead(2), 'ha');
  assert.equal(await javaRead(64), 'llo\n');

  // 3. Ausgabe: „ä“ (0xC3 0xA4) auf zwei write-Aufrufe verteilt.
  const bytes = new TextEncoder().encode('Zähler\n');
  let confirmed = 0;
  session.write(null, 0, bytes, 0, 2, (n) => (confirmed += n));
  session.write(null, 0, bytes, 2, bytes.length - 2, (n) => (confirmed += n));
  assert.equal(output, 'Zähler\n');
  assert.equal(confirmed, bytes.length);

  // 4. stop(): wartender Leser bekommt Dateiende, spätere Ausgabe wird verworfen.
  const last = javaRead(64);
  session.end();
  assert.equal(await last, null);
  session.write(null, 0, bytes, 0, bytes.length, () => {});
  assert.equal(output, 'Zähler\n');

  console.log('ok: blockierendes Lesen, Teilpuffer, geteiltes UTF-8, Dateiende');
}

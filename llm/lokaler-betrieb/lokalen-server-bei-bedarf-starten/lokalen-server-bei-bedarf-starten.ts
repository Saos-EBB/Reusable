/*
 * Lokalen Server bei Bedarf starten: probe, Rückfrage, detached spawn, auf Bereitschaft warten
 *
 * Wozu:      Ein Werkzeug braucht einen lokalen Hilfsserver (hier: LLM-Server), der nicht
 *            dauernd laufen soll, weil er viel RAM belegt. Vor jedem Lauf wird geprüft, ob er
 *            antwortet; wenn nicht, wird er nach Rückfrage losgelöst gestartet. Scheitert das,
 *            gibt es eine klare Meldung statt später ein kryptisches "fetch failed".
 * Ablauf:    1. Health-Request mit kurzem Timeout. Antwortet → fertig.
 *            2. Host nicht lokal → Fehler (einen entfernten Server kann man nicht starten).
 *            3. Rückfrage (Terminal: j/N; ohne Terminal keine Frage; austauschbar).
 *            4. start(): Prozess losgelöst starten, Ausgabe in eine Logdatei.
 *            5. Im Halbsekundentakt prüfen, bis der Server antwortet oder der Timeout abläuft.
 * Herkunft:  eigenes Projekt (privat): lib/llm/local-server.ts, lib/llm/llamacpp.ts (startLocalLlamaServer,
 *            ensureLlamaServer)
 * Braucht:   node:child_process, node:readline/promises; Node 22
 * Starten:   node lokalen-server-bei-bedarf-starten.ts
 * Geprüft:   ja, am 2026-11-16 mit node lokalen-server-bei-bedarf-starten.ts (und tsc --noEmit
 *            --strict); als "Server" startet die Demo einen kleinen node-HTTP-Prozess auf
 *            127.0.0.1, kein llama-server. Die Terminal-Rückfrage lief nur im Zweig ohne TTY.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, openSync, closeSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];

// ---- Rückfrage --------------------------------------------------------------------------

export type StartQuestion = (label: string) => Promise<boolean>;

async function askInTerminal(label: string): Promise<boolean> {
  // Ohne Terminal (Cron, Pipe, CI) gibt es niemanden, der antwortet: nicht fragen, starten (ohne Rückfrage!).
  if (!process.stdin.isTTY || !process.stdout.isTTY) return true;
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${label} ist aus. Starten? Das belegt viel RAM. [j/N] `);
    return /^(j|ja|y|yes)$/i.test(answer.trim()); // Enter allein = Nein
  } finally {
    rl.close(); // sonst hält readline den Prozess offen
  }
}

let startQuestion: StartQuestion = askInTerminal;
// Ein Webserver MUSS die Frage ersetzen (z. B. durch `async () => true`, wenn der Browser
// vorher selbst gefragt hat). Sonst hängt ein HTTP-Request an einer Frage, die im Terminal
// des Servers steht und die niemand sieht.
export function setStartQuestion(question: StartQuestion): void {
  startQuestion = question;
}

// ---- Ablauf -----------------------------------------------------------------------------

export async function probe(url: string): Promise<boolean> {
  try {
    // Kurzer Timeout: Ein Port, der Pakete verschluckt, würde sonst Minuten blockieren.
    return (await fetch(url, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false; // "nicht erreichbar" ist hier der Normalfall, kein Fehler
  }
}

// Das Backend liefert nur zwei Dinge: wie man "läuft?" fragt und wie man startet. Der Ablauf
// drumherum ist für jeden lokalen Server derselbe.
// Läuft für einen Host schon ein Start, hängen sich weitere Aufrufe daran: zwei parallele Anfragen starten
// den Server nicht zweimal (und fragen nicht zweimal).
const pending = new Map<string, Promise<void>>();

export function ensureLocalServer(opts: Parameters<typeof ensureOnce>[0]): Promise<void> {
  const running = pending.get(opts.host);
  if (running) return running;
  const started = ensureOnce(opts).finally(() => pending.delete(opts.host));
  pending.set(opts.host, started);
  return started;
}

async function ensureOnce(opts: {
  label: string;
  host: string;
  isUp: (host: string) => Promise<boolean>;
  start: () => void;
  timeoutMs: number;
  statusHint: string; // wo der Nutzer nachsehen kann, z. B. "Log: data/server.log"
}): Promise<void> {
  const { label, host, isUp, start, timeoutMs, statusHint } = opts;
  if (await isUp(host)) return;
  const { hostname } = new URL(host);
  if (!LOCAL_HOSTS.includes(hostname)) {
    throw new Error(`${label} unter ${host} nicht erreichbar (Remote-Host, kein Autostart)`);
  }
  if (!(await startQuestion(label))) throw new Error(`${label} ist aus — Start abgelehnt.`);
  start();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    if (await isUp(host)) return;
  }
  throw new Error(`${label} nicht erreichbar: ${host} — Start versucht, keine Antwort nach ${Math.round(timeoutMs / 1000)}s (${statusHint})`);
}

// Losgelöst starten: Der Server soll das aufrufende Skript überleben.
export function spawnDetached(command: string, args: string[], logPath: string): number | undefined {
  // Ausgabe in eine Datei. Mit stdio: 'ignore' ginge sie verloren, und genau diese Ausgabe
  // braucht man, wenn der Server nicht hochkommt. Pipes zum Elternprozess scheiden aus: Endet
  // der Elternprozess, bekäme der Server beim nächsten Schreiben SIGPIPE.
  const log = openSync(logPath, 'a');
  const child = spawn(command, args, { detached: true, stdio: ['ignore', log, log] });
  // Ohne error-Handler reißt ein fehlendes Programm (ENOENT) den ganzen Prozess mit. Den
  // Fehler meldet stattdessen die Warteschleife ("keine Antwort nach ...").
  child.on('error', () => {});
  child.unref(); // der Elternprozess darf enden, obwohl das Kind läuft
  closeSync(log); // das Kind hat seine eigene Kopie des Deskriptors
  return child.pid;
}

// ---- Demo -------------------------------------------------------------------------------

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function demo(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'local-server-'));
  const logPath = join(dir, 'server.log');
  const port = await freePort();
  const host = `http://127.0.0.1:${port}`;
  const isUp = (h: string) => probe(`${h}/health`);
  let pid: number | undefined;
  let pid2: number | undefined;
  let starts = 0;
  const start = () => {
    starts++;
    const code = `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1', () => console.log('bereit auf ${port}'))`;
    pid = spawnDetached(process.execPath, ['-e', code], logPath);
  };
  const base = { label: 'demo-server', host, isUp, start, timeoutMs: 8000, statusHint: `Log: ${logPath}` };
  try {
    // Entfernter Host: kein Startversuch. (.invalid löst nie auf, es geht kein Verkehr hinaus.)
    await assert.rejects(ensureLocalServer({ ...base, host: 'http://llm.invalid:8089' }), /Remote-Host, kein Autostart/);

    // Abgelehnt: kein Start.
    setStartQuestion(async () => false);
    await assert.rejects(ensureLocalServer(base), /Start abgelehnt/);
    assert.equal(starts, 0);

    // Zugestimmt: starten und warten, bis er antwortet.
    const asked: string[] = [];
    setStartQuestion(async label => { asked.push(label); return true; });
    await ensureLocalServer(base);
    assert.equal(starts, 1);
    assert.deepEqual(asked, ['demo-server']);
    assert.match(readFileSync(logPath, 'utf8'), /bereit auf/, 'Ausgabe des Servers steht in der Logdatei');

    // Läuft schon: weder Frage noch zweiter Start.
    await ensureLocalServer(base);
    assert.equal(starts, 1);
    assert.equal(asked.length, 1);

    // Programm fehlt: kein Absturz, sondern die klare Meldung nach dem Timeout.
    const deadPort = await freePort();
    await assert.rejects(
      ensureLocalServer({ ...base, host: `http://127.0.0.1:${deadPort}`, timeoutMs: 1000, start: () => { spawnDetached('/nonexistent/llm-server', [], logPath); } }),
      /Start versucht, keine Antwort nach 1s \(Log: /,
    );

    // Zwei parallele Aufrufe für einen toten Host: ein Start, eine Frage, beide warten auf dasselbe.
    const port2 = await freePort();
    let starts2 = 0, asked2 = 0;
    setStartQuestion(async () => { asked2++; return true; });
    const host2 = `http://127.0.0.1:${port2}`;
    const start2 = () => {
      starts2++;
      const code = `require('http').createServer((q, s) => s.end('ok')).listen(${port2}, '127.0.0.1')`;
      pid2 = spawnDetached(process.execPath, ['-e', code], logPath);
    };
    await Promise.all([ensureLocalServer({ ...base, host: host2, start: start2 }), ensureLocalServer({ ...base, host: host2, start: start2 })]);
    assert.deepEqual([starts2, asked2], [1, 1]);
    console.log('ok: Server bei Bedarf gestartet');
  } finally {
    for (const p of [pid, pid2]) if (p) try { process.kill(p); } catch { /* schon weg */ }
    rmSync(dir, { recursive: true, force: true });
  }
}

demo().catch(err => { console.error(err); process.exit(1); });

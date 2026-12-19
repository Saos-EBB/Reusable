'use strict';
/*
 * Kindprozess als Gruppenführer starten und die ganze Gruppe stoppen
 *
 * Wozu:      Ein Server startet ein Shell-Skript, das selbst viele Hintergrundprozesse erzeugt (Subshells,
 *            curl, sleep). Ein "Stop" soll ALLE beenden. `child.kill()` trifft nur das Skript selbst; die
 *            Enkel laufen als Waisen weiter.
 * Ablauf:    1. `spawn(cmd, args, { detached: true })`: Node ruft vor dem exec setsid() auf. Das Kind wird
 *               Führer einer neuen Prozessgruppe, deren Nummer (PGID) gleich seiner PID ist. Alle Nachkommen
 *               erben die Gruppe.
 *            2. stdout zeilenweise puffern und nach Markerzeilen durchsuchen (hier: "Logs: <pfad>",
 *               "PROGRESS x/y"), Ereignisse über EventEmitter melden.
 *            3. Stop: `process.kill(-pid, 'SIGTERM')`. Die negative PID meint die ganze Gruppe.
 *            4. Nach einer Schonfrist prüfen, ob die Gruppe noch lebt (`process.kill(-pid, 0)`), und dann
 *               SIGKILL schicken.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/runner.js (gleiches Muster in capacityRunner.js, rateRunner.js;
 *            resetRunner.js: zwei Schritte nacheinander, ohne Gruppe)
 * Braucht:   Linux/macOS (Prozessgruppen gibt es unter Windows so nicht), Node 22
 * Starten:   node prozessgruppe-starten-und-stoppen.js
 * Geprüft:   ja, am 2026-11-15 mit `node prozessgruppe-starten-und-stoppen.js` (Linux, Node 22, in einem
 *            Container ohne aufräumenden init-Prozess, siehe Fallstrick "Zombies")
 *
 * Fallstricke:
 *   - Ein Chunk von stdout ist keine Zeile: er kann mitten in einer Zeile enden. Deshalb Rest aufheben
 *     (`lines.pop()`), sonst greift der reguläre Ausdruck manchmal nicht.
 *   - `detached: true` heißt NICHT "läuft ohne mich weiter", solange man kein `child.unref()` aufruft und
 *     die Pipes offen hält. Hier ist nur die eigene Gruppe gewollt.
 *   - Die Gruppe kann den Führer überleben: "exit" des Kinds bedeutet nicht, dass die Enkel weg sind.
 *     Darum prüft der Kill-Timer die GRUPPE (Signal 0), nicht das Kind.
 *   - Signal 0 sendet nichts, sondern prüft nur: ESRCH = Gruppe gibt es nicht mehr.
 *   - spawn meldet "Programm nicht gefunden" über das Ereignis "error", nicht über "exit". Das Original
 *     behandelt das nicht und bliebe dann für immer "aktiv"; hier wird der Zustand auch dort zurückgesetzt.
 *   - Ein Ereignis namens "error" ohne Listener lässt einen EventEmitter werfen. Darum heißt es hier "failed".
 *   - Zombies: Signal 0 gelingt auch, wenn in der Gruppe nur noch tote, nicht abgeholte Prozesse stehen.
 *     Verwaiste Enkel holt normalerweise PID 1 ab. In einem Container, dessen PID 1 das nicht tut (kein
 *     `docker run --init` / tini), bleiben sie als Zombie liegen und `groupAlive` meldet dauerhaft true.
 *     Das zweite SIGKILL schadet dann nicht, aber eine Warteschleife "bis die Gruppe weg ist" endet nie.
 *     Die Demo zählt deshalb über /proc nur die Mitglieder, die kein Zombie sind.
 *   - Ein Prozess, der selbst setsid() aufruft (Daemon), verlässt die Gruppe und wird nicht mehr getroffen.
 */

const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');

/**
 * Ereignisse: 'logdir' (pfad), 'progress' ({done, total}), 'exit' ({code, signal}), 'failed' (Error)
 */
class GroupRunner extends EventEmitter {
  constructor({ graceMs = 3000 } = {}) {
    super();
    this.graceMs = graceMs;
    this.child = null;
  }

  isActive() {
    return this.child !== null;
  }

  start(command, args = [], options = {}) {
    // Nur ein Lauf gleichzeitig: zwei Läufe würden sich gegenseitig die Messung verfälschen.
    if (this.isActive()) throw new Error('A run is already active');

    const child = spawn(command, args, {
      ...options,
      detached: true, // eigene Prozessgruppe, PGID = child.pid
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    let lineBuffer = '';
    child.stdout.on('data', (chunk) => {
      lineBuffer += chunk.toString('utf8');
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop(); // unvollständige letzte Zeile wartet auf den nächsten Chunk
      for (const line of lines) this.#scanLine(line);
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));

    child.on('error', (err) => {
      this.child = null;
      this.emit('failed', err);
    });
    child.on('exit', (code, signal) => {
      this.child = null;
      this.emit('exit', { code, signal });
    });
    return child.pid;
  }

  #scanLine(line) {
    const logMatch = /^Logs:\s+(\S+)/.exec(line);
    if (logMatch) {
      this.emit('logdir', logMatch[1]);
      return;
    }
    const progressMatch = /^PROGRESS (\d+)\/(\d+)$/.exec(line);
    if (progressMatch) {
      this.emit('progress', { done: Number(progressMatch[1]), total: Number(progressMatch[2]) });
    }
  }

  /** Erst höflich (SIGTERM an die Gruppe), nach der Schonfrist hart (SIGKILL). */
  stop() {
    if (!this.isActive()) return false;
    const pgid = this.child.pid;
    try {
      process.kill(-pgid, 'SIGTERM');
    } catch {
      return false; // Gruppe schon weg
    }
    const timer = setTimeout(() => {
      if (groupAlive(pgid)) {
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch {
          // zwischen Prüfung und Kill beendet
        }
      }
    }, this.graceMs);
    timer.unref(); // der Timer allein soll den Node-Prozess nicht am Leben halten
    return true;
  }
}

/** Lebt noch irgendein Prozess der Gruppe? */
function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // existiert, gehört aber jemand anderem
  }
}

module.exports = { GroupRunner, groupAlive };

// ---------------------------------------------------------------------------------------------------------
// Demo: ein Skript mit zwei Hintergrundprozessen; einer davon ignoriert SIGTERM.
// ---------------------------------------------------------------------------------------------------------
if (require.main === module) {
  const assert = require('node:assert/strict');
  const { once } = require('node:events');
  const fs = require('node:fs');
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Nur für die Demo (Linux): wirklich laufende Mitglieder der Gruppe, Zombies nicht mitgezählt.
  // /proc/<pid>/stat: "pid (name) zustand ppid pgrp ..."; der Name darf Klammern enthalten, darum ab der letzten ')'.
  const runningMembers = (pgid) =>
    fs.readdirSync('/proc').filter((entry) => {
      if (!/^\d+$/.test(entry)) return false;
      try {
        const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
        const [state, , pgrp] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return Number(pgrp) === pgid && state !== 'Z';
      } catch {
        return false; // Prozess zwischen readdir und Lesen beendet
      }
    }).length;

  const script = `
    echo "Logs: run-logs/demo"
    sleep 300 &                                  # normaler Enkel
    sh -c 'trap "" TERM; sleep 300; :' &        # sturer Enkel: ignoriert SIGTERM ("; :": sonst ersetzt sh sich per exec durch sleep, die Zählung unten stimmt dann nicht)
    printf 'PROGRESS 1/'; sleep 0.2; echo 2      # Zeile kommt in zwei Chunks an
    wait
  `;

  (async () => {
    const runner = new GroupRunner({ graceMs: 500 });
    const seen = { logdir: null, progress: null };
    runner.on('logdir', (dir) => (seen.logdir = dir));
    runner.on('progress', (p) => (seen.progress = p));

    const pid = runner.start('sh', ['-c', script]);
    assert.throws(() => runner.start('sh', ['-c', 'true']), /already active/);

    await once(runner, 'progress');
    assert.equal(seen.logdir, 'run-logs/demo');
    assert.deepEqual(seen.progress, { done: 1, total: 2 }); // trotz geteilter Zeile

    assert.equal(runner.stop(), true);
    await once(runner, 'exit');
    assert.equal(runner.isActive(), false);
    // Das Skript ist weg, der sture Enkel lebt noch: genau der Fall, für den es die Gruppe braucht.
    assert.equal(groupAlive(pid), true);
    assert.equal(runningMembers(pid), 2); // sh mit dem trap und dessen sleep

    await sleep(900); // Schonfrist + etwas Luft
    assert.equal(runningMembers(pid), 0); // SIGKILL hat auch den sturen Enkel erwischt

    // Programm existiert nicht: 'failed' statt hängendem "aktiv"
    const failed = once(runner, 'failed');
    runner.start('/no/such/program');
    await failed;
    assert.equal(runner.isActive(), false);

    console.log('ok: Gruppe gestartet, Marker gelesen, ganze Gruppe gestoppt (SIGTERM, dann SIGKILL)');
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

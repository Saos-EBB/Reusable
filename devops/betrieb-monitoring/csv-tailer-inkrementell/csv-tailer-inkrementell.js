'use strict';
/*
 * Wachsende Logdateien inkrementell lesen (fd + Byte-Offset pro Datei)
 *
 * Wozu:      Ein Prozess schreibt laufend Zeilen in viele Dateien eines Verzeichnisses (eine CSV pro Worker).
 *            Ein Dashboard will jede Sekunde nur die NEUEN Zeilen sehen, ohne die Dateien jedes Mal von vorn
 *            zu lesen und ohne halbe Zeilen zu verarbeiten.
 * Ablauf:    1. Pro Tick das Verzeichnis listen; für jede noch unbekannte passende Datei einen fd öffnen
 *               und mit Offset 0 merken.
 *            2. Von jeder bekannten Datei ab dem gemerkten Offset lesen, in Chunks, bis weniger als ein
 *               Chunk zurückkommt.
 *            3. Den Text an den Rest vom letzten Mal hängen, an "\n" teilen; das letzte Stück ist die
 *               (vielleicht) unvollständige Zeile und bleibt als Rest für den nächsten Tick.
 *            4. Am Ende des Laufs noch einmal pollen (letzte Zeilen), dann alle fds schließen.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/tailer.js, errorTailer.js (eine Datei, die erst später entsteht),
 *            liveState.js (Lebenszyklus: start, Tick, letzter Poll, close)
 * Braucht:   nichts außer node:fs (geprüft mit Node 22)
 * Starten:   node csv-tailer-inkrementell.js
 * Geprüft:   ja, am 2026-11-15 mit `node csv-tailer-inkrementell.js`
 *
 * Fallstricke:
 *   - Eine Datei kann zwischen readdir und open verschwinden oder noch nicht lesbar sein: Fehler schlucken,
 *     der nächste Tick holt sie nach.
 *   - Ein Chunk kann mitten in einem Mehrbyte-Zeichen (ä, €) enden. Das Original dekodiert jeden Chunk
 *     einzeln mit buf.toString('utf8') und würde dort Ersatzzeichen erzeugen. Hier dekodiert ein
 *     StringDecoder pro Datei, der angebrochene Bytes bis zum nächsten Chunk zurückhält.
 *   - Das Muster setzt voraus, dass nur angehängt wird. Wird eine Datei gekürzt oder rotiert (neue Datei
 *     unter altem Namen), zeigt der fd auf die alte Datei bzw. der Offset hinter das Ende. Für Logrotate
 *     müsste man zusätzlich Größe/Inode prüfen.
 *   - Jede offene Datei kostet einen fd (ulimit -n). Bei tausenden Dateien ist außerdem das readdir pro
 *     Tick der Hauptaufwand: dann das Poll-Intervall vergrößern.
 */

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

const CHUNK_SIZE = 64 * 1024;

class DirTailer {
  /**
   * @param {RegExp} filePattern  welche Dateinamen verfolgt werden
   * @param {(line: string) => any} parseLine  gibt null/undefined zurück für Zeilen, die nicht zählen
   */
  constructor(filePattern, parseLine = (line) => line, chunkSize = CHUNK_SIZE) {
    this.filePattern = filePattern;
    this.parseLine = parseLine;
    this.chunkSize = chunkSize;
    this.files = new Map(); // Dateiname -> { fd, offset, leftover, decoder }
  }

  /** Liefert alle seit dem letzten Aufruf vollständig geschriebenen Zeilen (geparst). */
  async pollOnce(dir) {
    // Verzeichnis existiert vielleicht noch nicht: dann gibt es eben noch nichts zu lesen.
    const names = await fsp.readdir(dir).catch(() => []);

    for (const name of names) {
      if (!this.filePattern.test(name) || this.files.has(name)) continue;
      try {
        const fd = await fsp.open(path.join(dir, name), 'r');
        this.files.set(name, { fd, offset: 0, leftover: '', decoder: new StringDecoder('utf8') });
      } catch {
        // zwischen readdir und open verschwunden: nächster Tick
      }
    }

    const rows = [];
    for (const entry of this.files.values()) {
      await this.#readNew(entry, rows);
    }
    return rows;
  }

  async #readNew(entry, rows) {
    const buf = Buffer.alloc(this.chunkSize);
    for (;;) {
      let bytesRead;
      try {
        // Positionsangabe statt "aktueller Dateizeiger": so bestimmt allein unser Offset, wo gelesen wird.
        ({ bytesRead } = await entry.fd.read(buf, 0, this.chunkSize, entry.offset));
      } catch {
        return;
      }
      if (bytesRead === 0) return;
      entry.offset += bytesRead;
      entry.leftover += entry.decoder.write(buf.subarray(0, bytesRead));

      const lines = entry.leftover.split('\n');
      // Letztes Stück: leer, wenn der Text mit "\n" endete, sonst eine halbe Zeile. Beides aufheben.
      entry.leftover = lines.pop();
      for (const line of lines) {
        const row = this.parseLine(line);
        if (row !== null && row !== undefined) rows.push(row);
      }
      // Kürzerer Chunk heißt: Dateiende erreicht, kein weiterer Lesezugriff nötig.
      if (bytesRead < this.chunkSize) return;
    }
  }

  async close() {
    for (const entry of this.files.values()) {
      await entry.fd.close().catch(() => {});
    }
    this.files.clear();
  }
}

module.exports = { DirTailer };

// ---------------------------------------------------------------------------------------------------------
// Demo: zwei "Worker" schreiben stückweise, der Tailer liest dazwischen.
// ---------------------------------------------------------------------------------------------------------
if (require.main === module) {
  const assert = require('node:assert/strict');
  const os = require('node:os');

  (async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'tailer-demo-'));
    const parseCsv = (line) => {
      const [worker, ms, note] = line.split(',');
      return ms === undefined ? null : { worker, ms: Number(ms), note };
    };
    // Winziger Chunk (5 Bytes), damit die Demo Chunk-Grenzen mitten in Zeilen und in "ä" trifft.
    const tailer = new DirTailer(/^worker_\d+\.csv$/, parseCsv, 5);

    try {
      assert.deepEqual(await tailer.pollOnce(path.join(dir, 'missing')), []);

      const a = path.join(dir, 'worker_1.csv');
      await fsp.writeFile(a, 'w1,120,ok\nw1,3'); // zweite Zeile ist noch nicht fertig
      await fsp.writeFile(path.join(dir, 'notes.txt'), 'ignored\n');

      let rows = await tailer.pollOnce(dir);
      assert.deepEqual(rows, [{ worker: 'w1', ms: 120, note: 'ok' }]);

      await fsp.appendFile(a, '40,späät\n'); // vervollständigt die halbe Zeile
      await fsp.writeFile(path.join(dir, 'worker_2.csv'), 'w2,7,neu\n'); // Datei entsteht erst jetzt

      rows = await tailer.pollOnce(dir);
      assert.deepEqual(rows, [
        { worker: 'w1', ms: 340, note: 'späät' },
        { worker: 'w2', ms: 7, note: 'neu' },
      ]);

      assert.deepEqual(await tailer.pollOnce(dir), []); // nichts Neues, nichts doppelt
      console.log('ok: nur neue, vollständige Zeilen; Umlaute über Chunk-Grenzen heil');
    } finally {
      await tailer.close();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

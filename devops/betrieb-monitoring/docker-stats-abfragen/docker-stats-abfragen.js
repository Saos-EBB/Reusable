'use strict';
/*
 * Container-CPU/RAM per `docker stats --no-stream` als JSON-Zeilen
 *
 * Wozu:      Ein Dashboard soll alle paar Sekunden CPU und Speicher bestimmter Container zeigen, auch von
 *            skalierten Replikas, deren genaue Namen man vorher nicht kennt. Ohne Docker-API-Bibliothek,
 *            nur über die docker-CLI.
 * Ablauf:    1. `docker ps --format '{{.Names}}' --filter name=<teil> ...` liefert die Namen aller LAUFENDEN
 *               Container, die einen der Namensteile enthalten (mehrere --filter name= sind ODER-verknüpft).
 *            2. Ist die Liste leer: fertig, leere Liste.
 *            3. `docker stats --format '{{json .}}' --no-stream <namen...>` aufrufen.
 *            4. Die Ausgabe zeilenweise parsen: ein JSON-Objekt pro Zeile, kein Array.
 * Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/dockerStats.js
 * Braucht:   docker CLI mit laufendem Daemon; Node 22 (node:child_process)
 * Starten:   node docker-stats-abfragen.js            (Demo mit Attrappen-CLI, braucht kein Docker)
 *            node docker-stats-abfragen.js api redis  (echte Abfrage nach Namensteilen)
 * Geprüft:   ja, am 2026-11-15 mit `node docker-stats-abfragen.js` gegen eine Attrappe der docker-CLI
 *            (Shell-Skript mit der echten Ausgabeform). Gegen einen echten Docker-Daemon nicht gelaufen
 *            (in der Prüfumgebung läuft keiner).
 *
 * Fallstricke:
 *   - Warum erst `docker ps`? Gibt man `docker stats` eine feste Namensliste und EIN Container fehlt,
 *     scheitert der ganze Aufruf. Über den Filter bekommt man nur, was wirklich läuft.
 *   - `--no-stream` nicht vergessen, sonst läuft `docker stats` endlos. Trotzdem ein Timeout setzen:
 *     der Aufruf misst etwa eine Sekunde lang und hängt, wenn der Daemon hängt.
 *   - Monitoring darf die Anwendung nie umwerfen: jeder Fehler (kein Docker, Timeout) ergibt eine leere Liste.
 *   - execFile statt exec: Argumente gehen als Liste an das Programm, keine Shell, also keine
 *     Injektion über Containernamen.
 *   - Die Werte sind Text für Menschen ("12.34%", "52.1MiB / 1.9GiB"). Zum Rechnen selbst umwandeln (unten).
 */

const { execFile } = require('node:child_process');

const TIMEOUT_MS = 5000;

/** Ruft docker auf und liefert stdout; bei jedem Fehler einen leeren String. */
function runDocker(args, dockerBin) {
  return new Promise((resolve) => {
    execFile(dockerBin, args, { timeout: TIMEOUT_MS }, (err, stdout) => resolve(err ? '' : stdout));
  });
}

const nonEmptyLines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

async function listContainers(nameParts, dockerBin) {
  const filters = nameParts.flatMap((part) => ['--filter', `name=${part}`]);
  const out = await runDocker(['ps', '--format', '{{.Names}}', ...filters], dockerBin);
  return nonEmptyLines(out).sort();
}

/** "12.34%" -> 12.34 */
const parsePercent = (text) => Number.parseFloat(text);

/** "52.1MiB / 1.9GiB" -> Bytes des ersten Werts (belegter Speicher) */
function parseMemUsed(text) {
  const match = /^([\d.]+)\s*([KMGT]?i?B)/.exec(text.trim());
  if (!match) return null;
  const factor = { B: 1, KiB: 2 ** 10, MiB: 2 ** 20, GiB: 2 ** 30, TiB: 2 ** 40, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9 };
  return Math.round(Number(match[1]) * (factor[match[2]] ?? 1));
}

/**
 * @param {string[]} nameParts  Namensteile, z. B. ['api', 'redis']
 * @returns {Promise<{name: string, cpuPercent: number, memBytes: number|null, memText: string}[]>}
 */
async function pollDockerStats(nameParts, dockerBin = 'docker') {
  if (nameParts.length === 0) return []; // ohne Filter würde `docker ps` ALLE Container liefern
  const containers = await listContainers(nameParts, dockerBin);
  if (containers.length === 0) return [];

  const out = await runDocker(['stats', '--format', '{{json .}}', '--no-stream', ...containers], dockerBin);
  const stats = [];
  for (const line of nonEmptyLines(out)) {
    let raw;
    try {
      raw = JSON.parse(line); // jede Zeile einzeln: die Gesamtausgabe ist KEIN gültiges JSON
    } catch {
      continue; // eine kaputte Zeile soll die anderen nicht mitreißen
    }
    stats.push({
      name: raw.Name,
      cpuPercent: parsePercent(raw.CPUPerc),
      memBytes: parseMemUsed(raw.MemUsage),
      memText: raw.MemUsage,
    });
  }
  return stats;
}

module.exports = { pollDockerStats, parseMemUsed };

// ---------------------------------------------------------------------------------------------------------
// Demo
// ---------------------------------------------------------------------------------------------------------
if (require.main === module) {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');

  (async () => {
    const parts = process.argv.slice(2);
    if (parts.length > 0) {
      console.table(await pollDockerStats(parts)); // echte Abfrage
      return;
    }

    // Attrappe: ein Skript, das sich wie `docker ps` / `docker stats` verhält (gleiche Ausgabeform).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-stats-demo-'));
    const fake = path.join(dir, 'docker');
    fs.writeFileSync(
      fake,
      `#!/bin/sh
case "$1" in
  ps) printf 'shop-api-2\\nshop-api-1\\nshop-redis-1\\n' ;;
  stats)
    echo '{"Name":"shop-api-1","CPUPerc":"12.34%","MemUsage":"52.1MiB / 1.9GiB","PIDs":"11"}'
    echo 'WARNING: this line is not json'
    echo '{"Name":"shop-api-2","CPUPerc":"0.50%","MemUsage":"1.5GiB / 1.9GiB","PIDs":"11"}'
    ;;
esac
`,
      { mode: 0o755 },
    );

    try {
      const stats = await pollDockerStats(['api', 'redis'], fake);
      assert.equal(stats.length, 2); // die Nicht-JSON-Zeile wurde übersprungen
      assert.deepEqual(stats[0], {
        name: 'shop-api-1',
        cpuPercent: 12.34,
        memBytes: Math.round(52.1 * 2 ** 20),
        memText: '52.1MiB / 1.9GiB',
      });
      assert.equal(stats[1].memBytes, 1.5 * 2 ** 30);

      // docker fehlt oder scheitert: leere Liste statt Ausnahme
      assert.deepEqual(await pollDockerStats(['api'], path.join(dir, 'no-such-binary')), []);
      assert.deepEqual(await pollDockerStats([], fake), []);
      console.log('ok:', JSON.stringify(stats));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

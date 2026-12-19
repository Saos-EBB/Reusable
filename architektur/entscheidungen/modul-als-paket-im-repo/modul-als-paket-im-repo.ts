/*
 * Wiederverwendbares Modul als eigenes Paket im selben Repo: Paket-Schnittstelle und Seiten-Adapter
 *
 * Wozu:      Zeigt die Grenze zwischen einem wiederverwendbaren Paket und der Seite, die es benutzt. Das Paket
 *            kennt keine Pfade und keine Seitenregeln; die Seite bündelt alles Eigene in einer Adapter-Datei.
 * Ablauf:    1. Paket: schmale öffentliche Schnittstelle (index.ts), alles Umgebungsabhängige als Option.
 *            2. Adapter der Seite: Optionen mit den Pfaden der Seite füllen, Zustimmung prüfen, einhängen.
 *            3. Der Rest der Seite importiert nur den Adapter, nie das Paket.
 * Herkunft:  eigenes Projekt (privat): packages/face-dots/src/index.ts, packages/face-dots/package.json,
 *            src/projects/face-dots-site.ts; eigenes Projekt (privat): package.json
 * Braucht:   nichts für die Demo (Node 22). Im echten Aufbau sind es drei Dateien und ein Bundler (vite),
 *            weil package.json mit "main"/"exports" direkt auf src/index.ts zeigt.
 * Starten:   node modul-als-paket-im-repo.ts
 * Geprüft:   ja, am 2026-11-15 mit node modul-als-paket-im-repo.ts (Paket und Adapter hier in einer Datei;
 *            der Import über Ordnergrenzen mit einem Bundler ist nicht geprüft)
 */
import assert from 'node:assert/strict';

// =====================================================================================================
// TEIL 1: das Paket  (läge in packages/dot-canvas/src/…)
//
// packages/dot-canvas/package.json:
//   { "name": "dot-canvas", "type": "module",
//     "main": "src/index.ts", "exports": { ".": "./src/index.ts" },   ← TS-Quelle als Einstieg: nur mit Bundler
//     "files": ["src", "README.md", "LICENSE"],
//     "peerDependencies": { "some-heavy-lib": ">=1.0" } }             ← der Abnehmer bringt die Bibliothek mit
//
// packages/dot-canvas/src/index.ts enthält nur Re-Exporte:
//   export { createDots } from './dots';
//   export type { Dots, DotsOptions, ProcessOptions } from './dots';
// So bleibt sichtbar, was öffentlich ist; interne Dateien dürfen sich frei ändern.
// =====================================================================================================

// Alles, was von der Umgebung abhängt, kommt von außen. Das Paket enthält keine URL und liest keine globale
// Einstellung, sonst ließe es sich nur auf der Ursprungsseite benutzen.
export interface ProcessOptions {
  wasmPath: string;   // wo die Binärdatei der Bibliothek auf DIESER Seite liegt
  modelPath: string;  // darf ein fremder Host sein; ob geladen werden darf, entscheidet der Abnehmer
}
export interface DotsOptions { columns?: number }
export interface Dots { setImage(pixels: number[][]): void; render(): string }

export function createDots(options: DotsOptions = {}): Dots {
  const columns = options.columns ?? 4;
  let rows: string[] = [];
  return {
    setImage(pixels) { rows = pixels.map(row => row.slice(0, columns).map(v => (v > 0.5 ? '●' : '·')).join('')); },
    render: () => rows.join('\n'),
  };
}

// Die Funktion nimmt das Nachladen als Parameter (fetchFn), statt selbst zu wissen, woher etwas kommt.
export async function cutOut(photo: number[][], options: ProcessOptions, fetchFn: (url: string) => Promise<unknown>): Promise<number[][]> {
  await fetchFn(options.wasmPath);
  await fetchFn(options.modelPath);
  return photo.map(row => row.map(v => (v > 0.2 ? v : 0)));
}

// =====================================================================================================
// TEIL 2: der Adapter der Seite  (läge in src/projects/dot-canvas-site.ts)
//
//   import { createDots, cutOut, type ProcessOptions } from '../../packages/dot-canvas/src';
//
// Relativer Pfad, weil die Wurzel-package.json kein "workspaces" hat: der Paketname "dot-canvas" wird
// nirgends aufgelöst. Das ist die EINZIGE Datei der Seite, die das Paket importiert.
// =====================================================================================================

// Pfade dieser Seite. Die eigene Domain für Bibliothek und Binärdatei, nur das Modell kommt von außen.
export const PROCESS_OPTIONS: ProcessOptions = {
  wasmPath: '/assets/vision.wasm',
  modelPath: 'https://example.com/models/segmenter.bin',
};

// Seitenregel, die nicht ins Paket gehört: Fremde Hosts erst nach Zustimmung des Besuchers.
export function createSiteDots(consentGiven: () => boolean, fetchFn: (url: string) => Promise<unknown>) {
  const dots = createDots({ columns: 3 }); // Darstellungswerte der Seite
  return {
    dots,
    async usePhoto(photo: number[][]): Promise<boolean> {
      if (!consentGiven()) return false;
      dots.setImage(await cutOut(photo, PROCESS_OPTIONS, fetchFn));
      return true;
    },
  };
}

// ---------- Demo ----------
const fetched: string[] = [];
const fakeFetch = async (url: string) => { fetched.push(url); };
const photo = [[0.9, 0.1, 0.8, 0.9], [0.1, 0.7, 0.1, 0.9]];

let consent = false;
const site = createSiteDots(() => consent, fakeFetch);
assert.equal(await site.usePhoto(photo), false);
assert.deepEqual(fetched, []); // ohne Zustimmung lädt nichts, obwohl das Paket von Zustimmung nichts weiß

consent = true;
assert.equal(await site.usePhoto(photo), true);
assert.deepEqual(fetched, [PROCESS_OPTIONS.wasmPath, PROCESS_OPTIONS.modelPath]);
assert.equal(site.dots.render(), '●·●\n·●·'); // 3 Spalten: Einstellung der Seite, nicht des Pakets

// Dasselbe Paket in einem anderen Projekt: andere Pfade, keine Zustimmungslogik, kein Umbau am Paket.
const other = createDots();
other.setImage(await cutOut(photo, { wasmPath: '/static/v.wasm', modelPath: '/static/m.bin' }, fakeFetch));
assert.equal(other.render(), '●·●●\n·●·●');
console.log('ok: Paket ohne Seitenwissen, Adapter liefert Pfade und Zustimmung');

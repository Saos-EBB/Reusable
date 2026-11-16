/*
 * Snapshot-Test, der garantiert: gleicher Seed ergibt dieselbe Karte
 *
 * Wozu:      Wenn Spieler Seeds teilen oder es eine Rangliste pro Seed gibt, darf eine Änderung am
 *            Kartengenerator die Karten nicht unbemerkt verändern. Der Test erzeugt für feste Seeds,
 *            Themes und Layouts die Karte, reduziert sie auf eine kurze Signatur (Kennzahlen + Hash)
 *            und vergleicht sie mit einem gespeicherten Stand.
 * Ablauf:    1. Generator ist rein: Eingabe (theme, seed), aller Zufall aus einem Generator mit Seed.
 *            2. `signature()` fasst alles zusammen, was die Karte ausmacht: Raster, Plätze, Höhen.
 *               Kommazahlen vorher runden, sonst kippt der Hash bei winzigen Rechenunterschieden.
 *            3. Neben dem Hash stehen lesbare Kennzahlen (Bodenfelder, Anzahl Plätze). Am Diff sieht
 *               man dann, WAS sich geändert hat, nicht nur DASS.
 *            4. Vergleich gegen den Snapshot. Schlägt er fehl, hat sich für einen Seed die Karte geändert.
 *            5. Erneuern nur bewusst mit `vitest run -u` und im Changelog begründen (Spieler sehen
 *               andere Karten, eine Seed-Rangliste beginnt neu).
 * Herkunft:  AoeGrinder: tests/mapSeeds.test.ts, tests/snapshots/map-seeds.json, vitest.config.ts
 * Braucht:   vitest (geprüft mit vitest 5.1, Node 22)
 * Starten:   cp seed-snapshot-test.ts seed-snapshot.test.ts && npx vitest run seed-snapshot.test.ts
 *            (vitest findet nur `*.test.ts`/`*.spec.ts`; im Projekt die Datei gleich so nennen,
 *            dann genügt `npx vitest run`. Erneuern: `npx vitest run -u seed-snapshot.test.ts`)
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben; zusätzlich Gegenprobe: Generator geändert → Test rot
 *
 * Hinweise:
 * - Hier steht der Snapshot in der Datei (`toMatchInlineSnapshot`), damit das Beispiel aus einer Datei
 *   besteht. Im Original liegt er als JSON daneben: `await expect(text).toMatchFileSnapshot('./snapshots/map-seeds.json')`.
 *   Das ist bei vielen Seeds besser (60 × 12 Einträge), und der Diff im Commit ist gut lesbar.
 * - Nur die reinen Teile laufen in Node (`environment: 'node'`). Was Grafikbibliothek oder DOM lädt,
 *   bleibt draußen. Im Kopf des Tests ausdrücklich aufschreiben, was NICHT abgedeckt ist, sonst
 *   verlässt man sich später auf einen Schutz, den es nicht gibt.
 * - Baut der Test einen Ablauf aus dem Spiel nach (weil das Original nicht in Node läuft), dann prüfen,
 *   dass Nachbau und Original gleich bleiben. Das Original liest dafür den Quelltext und sucht die Zeilen.
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';

// ── Generator (im Projekt eigene Dateien ohne Grafik/DOM) ───────────────────

type Rng = () => number;

function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Theme, Seed und Versuch zu einer Zahl mischen: gleicher Seed in anderem Theme = andere Karte. */
function mixSeed(theme: string, seed: number, attempt: number): number {
  let h = 2166136261;
  for (const ch of `${theme}:${seed}:${attempt}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

interface GameMap {
  size: number;
  cells: Uint8Array;                       // 1 = Boden, 0 = Wand
  spawn: [number, number];
  packSpots: [number, number][];
  height: (x: number, y: number) => number;
}

const SIZE = 16;
const TRIES = 10;

/** Layout "cave": ein Zufallsweg gräbt Boden frei. */
function cave(rng: Rng): GameMap {
  const cells = new Uint8Array(SIZE * SIZE);
  let x = SIZE >> 1, y = SIZE >> 1;
  for (let step = 0; step < 220; step++) {
    cells[y * SIZE + x] = 1;
    const dir = Math.floor(rng() * 4);
    x = Math.min(SIZE - 2, Math.max(1, x + [1, -1, 0, 0][dir]!));
    y = Math.min(SIZE - 2, Math.max(1, y + [0, 0, 1, -1][dir]!));
  }
  return finish(cells, rng);
}

/** Layout "rooms": ein paar Rechtecke. */
function rooms(rng: Rng): GameMap {
  const cells = new Uint8Array(SIZE * SIZE);
  for (let room = 0; room < 5; room++) {
    const w = 3 + Math.floor(rng() * 4), h = 3 + Math.floor(rng() * 4);
    const left = 1 + Math.floor(rng() * (SIZE - w - 2)), top = 1 + Math.floor(rng() * (SIZE - h - 2));
    for (let yy = top; yy < top + h; yy++) cells.fill(1, yy * SIZE + left, yy * SIZE + left + w);
  }
  return finish(cells, rng);
}

function finish(cells: Uint8Array, rng: Rng): GameMap {
  const floor: [number, number][] = [];
  cells.forEach((cell, i) => { if (cell) floor.push([i % SIZE, Math.floor(i / SIZE)]); });
  const pickFloor = () => floor[Math.floor(rng() * floor.length)]!;
  const spawn = pickFloor();
  const packSpots = Array.from({ length: 4 }, pickFloor);
  const phase = rng() * Math.PI;
  return { size: SIZE, cells, spawn, packSpots, height: (px, py) => Math.sin(px * 0.3 + phase) * Math.cos(py * 0.3) };
}

/** Wie im Spiel: bis zu TRIES Versuche, jeder mit eigenem gemischtem Seed, bis die Prüfung passt. */
function generate(theme: string, layout: (rng: Rng) => GameMap, seed: number) {
  let map = layout(makeRng(mixSeed(theme, seed, 0)));
  let attempt = 0;
  while (floorCount(map) < 40 && attempt < TRIES - 1) map = layout(makeRng(mixSeed(theme, seed, ++attempt)));
  return { map, tries: attempt + 1 };
}

const floorCount = (map: GameMap) => map.cells.reduce((sum, cell) => sum + cell, 0);

// ── Signatur ────────────────────────────────────────────────────────────────

/** Auf 6 Stellen runden: die letzten Bits von sin/cos dürfen den Hash nicht kippen. */
const round = (value: unknown): unknown =>
  typeof value === 'number' ? Math.round(value * 1e6) / 1e6
    : Array.isArray(value) ? value.map(round)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, round(v)]))
        : value;

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(round(value))).digest('hex').slice(0, 16);

function signature(theme: string, layout: (rng: Rng) => GameMap, seed: number) {
  const { map, tries } = generate(theme, layout, seed);
  // Funktionen (Geländehöhe) lassen sich nicht hashen: an festen Stichproben auswerten.
  const heights: number[] = [];
  for (let y = 0; y < SIZE; y += 4) for (let x = 0; x < SIZE; x += 4) heights.push(map.height(x, y));
  const parts = { cells: Buffer.from(map.cells).toString('base64'), spawn: map.spawn, packs: map.packSpots, heights };
  // Alles, was im Spiel sichtbar ist, gehört in `parts`. Was fehlt, ist nicht geschützt.
  return { tries, floor: floorCount(map), packs: map.packSpots.length, hash: hash(parts) };
}

// ── Test ────────────────────────────────────────────────────────────────────

const SEEDS = [1, 42, 1337];                        // feste Liste, nie zufällig wählen
const THEMES = ['forest', 'desert'];
const LAYOUTS: Record<string, (rng: Rng) => GameMap> = { cave, rooms };

describe('Seed-Snapshot der Karten', () => {
  it('gleicher Seed → gleiche Signatur (zweimal gerechnet)', () => {
    // Fängt versteckten Zustand (Math.random, Datum, Modulvariablen), noch bevor der Snapshot greift.
    expect(signature('forest', cave, 42)).toEqual(signature('forest', cave, 42));
  });

  it('anderes Theme oder anderer Seed → andere Karte', () => {
    expect(signature('forest', cave, 42).hash).not.toBe(signature('desert', cave, 42).hash);
    expect(signature('forest', cave, 42).hash).not.toBe(signature('forest', cave, 43).hash);
  });

  it(`${SEEDS.length} Seeds × ${THEMES.length} Themes × ${Object.keys(LAYOUTS).length} Layouts unverändert`, () => {
    const out: Record<string, unknown> = {};
    for (const theme of THEMES) for (const [layoutId, layout] of Object.entries(LAYOUTS)) {
      out[`${theme}/${layoutId}`] = Object.fromEntries(SEEDS.map((seed) => [seed, signature(theme, layout, seed)]));
    }
    // Rot = für mindestens einen Seed sieht die Karte anders aus. Nur erneuern (-u), wenn das gewollt ist.
    expect(out).toMatchInlineSnapshot(`
      {
        "desert/cave": {
          "1": {
            "floor": 56,
            "hash": "e9e053ce24f600f4",
            "packs": 4,
            "tries": 1,
          },
          "1337": {
            "floor": 56,
            "hash": "2037b77a5292dc9b",
            "packs": 4,
            "tries": 1,
          },
          "42": {
            "floor": 66,
            "hash": "b16b7705dd3ef5e1",
            "packs": 4,
            "tries": 1,
          },
        },
        "desert/rooms": {
          "1": {
            "floor": 63,
            "hash": "f159f952438a4355",
            "packs": 4,
            "tries": 1,
          },
          "1337": {
            "floor": 64,
            "hash": "581a261bf48b8bb9",
            "packs": 4,
            "tries": 1,
          },
          "42": {
            "floor": 75,
            "hash": "4a7277b9dbcd1a0b",
            "packs": 4,
            "tries": 1,
          },
        },
        "forest/cave": {
          "1": {
            "floor": 87,
            "hash": "99dc980a214d6c53",
            "packs": 4,
            "tries": 1,
          },
          "1337": {
            "floor": 96,
            "hash": "ed0ff8d68a9067ff",
            "packs": 4,
            "tries": 1,
          },
          "42": {
            "floor": 90,
            "hash": "8c39be27528830fb",
            "packs": 4,
            "tries": 1,
          },
        },
        "forest/rooms": {
          "1": {
            "floor": 82,
            "hash": "c4afdf4caaed3d54",
            "packs": 4,
            "tries": 1,
          },
          "1337": {
            "floor": 89,
            "hash": "ec95cbe71a225138",
            "packs": 4,
            "tries": 1,
          },
          "42": {
            "floor": 57,
            "hash": "c53848d89b4dd9e3",
            "packs": 4,
            "tries": 1,
          },
        },
      }
    `);
  });
});

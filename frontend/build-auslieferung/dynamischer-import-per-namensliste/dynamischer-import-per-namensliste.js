/*
 * Große Datenmodule erst bei Bedarf laden: Namensliste + dynamischer import()
 *
 * Wozu:      Viele große Datenmodule (3D-Modelle, Karten, Wörterbücher), von denen pro Seitenaufruf
 *            nur eines gebraucht wird. Mit statischen Imports (`import skull from './models/skull.js'`)
 *            lädt der Browser ALLE schon beim Start, im Original rund 19 MB, um ein Modell zu zeigen.
 * Ablauf:    1. Diese Datei enthält nur die Namen (das Verzeichnis), nicht die Daten.
 *            2. importModel(name) prüft den Namen gegen die Liste.
 *            3. Erst dann lädt `import()` genau die eine Datei `./models/<name>.js`.
 *            4. Der Aufrufer wartet mit Top-Level-`await`, bevor er Listener anmeldet, die das
 *               Modell benutzen.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/modelle.js, Aufruf in renderer.js
 * Braucht:   Browser mit ES-Modulen (<script type="module">) oder Node ab 22. Daneben einen Ordner
 *            models/ mit je einer Datei pro Namen, die ihre Daten als `export default` liefert.
 * Starten:   Im Browser: import { importModel } from './dynamischer-import-per-namensliste.js';
 *                        const model = await importModel('skull');
 *            Demo:       node dynamischer-import-per-namensliste.js
 *                        (legt zwei Mini-Module in einem Temp-Ordner an und räumt wieder auf)
 * Geprüft:   ja, am 2026-11-15 mit `node dynamischer-import-per-namensliste.js` (Node 22.23): nur das
 *            angeforderte Modul wird ausgewertet, unbekannte Namen und Pfad-Tricks werden abgelehnt.
 *            Zusätzlich mit Playwright 1.63 (headless Chromium) als <script type="module"> geladen.
 */

// Nur Namen. Neues Modell = Datei in models/ ablegen + hier eine Zeile.
const MODEL_NAMES = ['cube', 'skull', 'teapot'];

/**
 * @param {string} name      einer der Namen aus MODEL_NAMES
 * @param {string | URL} [base]  Ordner-URL der Modelle; Standard: models/ neben dieser Datei
 * @returns {Promise<object>} der Default-Export des Moduls
 */
export async function importModel(name, base = new URL('./models/', import.meta.url)) {
  // Die Prüfung ist nicht nur Komfort. Der Name kommt oft aus der URL (?model=…) oder einem
  // Auswahlfeld. Ohne Liste könnte '../../irgendwas' oder eine fremde Adresse als Modul geladen
  // und AUSGEFÜHRT werden, denn import() führt Code aus, es liest nicht nur Daten.
  if (!MODEL_NAMES.includes(name)) {
    throw new Error(`Unbekanntes Modell: ${name}`);
  }
  // Für Bundler (Vite, webpack, esbuild) schreibt man hier direkt
  //   import(`./models/${name}.js`)
  // Der feste Anfang und das feste Ende des Musters sagen dem Bundler, welche Dateien in Frage
  // kommen; er macht aus jeder ein eigenes Paket. Ein ganz variabler Pfad (import(path)) geht
  // dort nicht. Ohne Bundler ist die URL-Form unten gleichwertig.
  const module = await import(new URL(`${name}.js`, base).href);
  // Der Browser merkt sich geladene Module: ein zweiter Aufruf mit demselben Namen lädt nichts neu.
  return module.default;
}

export const modelNames = () => [...MODEL_NAMES];

/*
 * So sieht der Aufrufer aus (im Original renderer.js):
 *
 *   const model = await importModel('skull');   // Top-Level-await, nur in Modulen erlaubt
 *   let mesh = prepare(model);
 *   canvas.addEventListener('pointermove', () => rotate(mesh));
 *
 * Fallstrick Reihenfolge: Das await MUSS vor den Listenern stehen. Steht es danach, sind die
 * Listener schon aktiv, während das Modell noch lädt, und die erste Mausbewegung greift auf ein
 * `mesh` zu, das noch nicht initialisiert ist (ReferenceError bei let/const).
 * Zweiter Fallstrick: Top-Level-await hält auch alle Module auf, die dieses Modul importieren.
 * Für eine Ladeanzeige das await in eine Funktion legen und vorher „Lädt …“ zeigen.
 */

// ---------- Demo (nur wenn die Datei direkt mit node gestartet wird) ----------

if (typeof process !== 'undefined' && process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const assert = (await import('node:assert/strict')).default;

  // Zwei kleine „Datenmodule“. Jedes zählt mit, wenn es ausgewertet wird; so lässt sich zeigen,
  // dass wirklich nur das angeforderte geladen wurde.
  const dir = await mkdtemp(join(tmpdir(), 'models-'));
  globalThis.loaded = [];
  for (const name of ['cube', 'skull']) {
    await writeFile(join(dir, `${name}.js`), `globalThis.loaded.push('${name}');\nexport default { name: '${name}', vertices: [[0,0,0],[1,0,0],[0,1,0]] };\n`);
  }
  // Liegt im Ordner, steht aber nicht in der Liste: darf nie geladen werden.
  await writeFile(join(dir, 'secret.js'), `globalThis.loaded.push('secret');\nexport default {};\n`);
  const base = pathToFileURL(dir + '/');

  try {
    assert.deepEqual(globalThis.loaded, [], 'vor dem ersten Aufruf ist nichts geladen');

    const skull = await importModel('skull', base);
    assert.equal(skull.name, 'skull');
    assert.equal(skull.vertices.length, 3);
    assert.deepEqual(globalThis.loaded, ['skull'], 'nur das angeforderte Modul wurde ausgewertet');

    await importModel('skull', base);
    assert.deepEqual(globalThis.loaded, ['skull'], 'zweiter Aufruf kommt aus dem Modul-Cache');

    await assert.rejects(importModel('secret', base), /Unbekanntes Modell/);
    await assert.rejects(importModel('../secret', base), /Unbekanntes Modell/);
    await assert.rejects(importModel('https://example.com/x', base), /Unbekanntes Modell/);
    assert.deepEqual(globalThis.loaded, ['skull'], 'abgelehnte Namen laden nichts');

    // In der Liste, aber Datei fehlt: der Fehler von import() kommt beim Aufrufer an.
    await assert.rejects(importModel('teapot', base));
    console.log('ok: nur bei Bedarf geladen, Liste schützt vor fremden Pfaden');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

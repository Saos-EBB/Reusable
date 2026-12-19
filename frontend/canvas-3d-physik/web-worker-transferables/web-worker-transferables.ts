/*
Schwere Geometrie im Web Worker bauen und typisierte Arrays ohne Kopie zurückgeben

Wozu:      Eine Rechnung von einigen hundert Millisekunden (Punktwolke, Mesh, Bildfilter) friert auf dem
           Hauptthread die Seite ein: kein Scrollen, kein Ladebalken. Im Worker läuft sie nebenher.
           Das Ergebnis geht per Transfer-Liste zurück; die Puffer wechseln dabei den Besitzer und
           werden nicht kopiert.
Ablauf:    1. Die Rechnung steht in einer reinen Funktion ohne DOM (`buildGeometry`).
           2. Der Worker ruft sie auf und sammelt alle ArrayBuffers des Ergebnisses in einem Set.
           3. `postMessage(ergebnis, [...buffers])` übergibt sie; im Worker sind sie danach leer.
           4. Der Hauptthread wartet per Promise auf die Antwort und beendet den Worker.
           5. Lässt sich der Worker nicht starten, läuft dieselbe Funktion auf dem Hauptthread.
Herkunft:  eigenes Projekt (privat): src/ct/brain.worker.ts, src/ct/scatter.worker.ts, src/ct/brain.ts (loadData),
           src/ct/skull.ts (spread)
Braucht:   nichts (Browser mit Modul-Workern). Im Original Vite, siehe Hinweis unten.
Starten:   npx tsc --target es2022 --module es2022 web-worker-transferables.ts
           Dann eine HTML-Datei daneben mit: <script type="module" src="web-worker-transferables.js"></script>
           und über einen lokalen Webserver öffnen (python3 -m http.server); Worker starten nicht von file://.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): Ergebnis kommt aus dem Worker,
           Puffer im Worker danach 0 Bytes, Ergebnis gleich dem des Hauptthread-Fallbacks; keine Konsolenfehler

Hinweis zum Aufbau: Im echten Projekt sind es drei Dateien: `geometry.ts` (reine Rechnung),
`geometry.worker.ts` (nur der onmessage-Teil) und die aufrufende Datei. Mit Vite startet man so:
    new Worker(new URL("./geometry.worker.ts", import.meta.url), { type: "module" })
Vite erkennt genau diese Schreibweise und bündelt die Worker-Datei mit. Hier steckt alles in einer
Datei, die sich selbst als Worker lädt, damit das Beispiel ohne Bundler läuft.
*/

// ---------------------------------------------------------------- 1. reine Rechnung (kein DOM, kein Renderer)
// Darf nichts aus `window`/`document` anfassen und keine Bibliothek importieren, die das beim Laden
// tut. Sonst scheitert schon der Import im Worker.
export interface Geometry {
  position: Float32Array; // x, y, z je Punkt
  normal: Float32Array; // teilt sich den Puffer mit position (verschachtelt gespeichert)
  index: Uint32Array;
}

export function buildGeometry(segments: number): Geometry {
  const count = (segments + 1) * (segments + 1);
  // Ein Puffer, zwei Sichten: Position und Normale liegen abwechselnd darin. Genau so etwas
  // liefern viele Geometrie-Bibliotheken, und es ist der Grund für das Set weiter unten.
  const interleaved = new ArrayBuffer(count * 6 * 4);
  const position = new Float32Array(interleaved, 0, count * 3);
  const normal = new Float32Array(interleaved, count * 3 * 4, count * 3);
  let p = 0;
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI;
    for (let j = 0; j <= segments; j++) {
      const phi = (j / segments) * Math.PI * 2;
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      position.set([x, y, z], p);
      normal.set([x, y, z], p); // Einheitskugel: Normale = Position
      p += 3;
    }
  }
  const index = new Uint32Array(segments * segments * 6);
  let q = 0;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * (segments + 1) + j, b = a + segments + 1;
      index.set([a, b, a + 1, b, b + 1, a + 1], q);
      q += 6;
    }
  }
  return { position, normal, index };
}

// ---------------------------------------------------------------- 2. Worker-Seite
interface Job { segments: number }
interface Reply { geometry: Geometry; workerBytesAfterTransfer: number }

const inWorker = typeof document === "undefined" && typeof self !== "undefined" && "postMessage" in self;

if (inWorker) {
  self.onmessage = (event: MessageEvent<Job>) => {
    const geometry = buildGeometry(event.data.segments);
    // Set statt Array: position und normal zeigen auf DENSELBEN ArrayBuffer. Steht ein Puffer
    // zweimal in der Transfer-Liste, wirft postMessage einen DataCloneError.
    const buffers = new Set<ArrayBufferLike>();
    for (const array of Object.values(geometry)) buffers.add(array.buffer);
    // Die Nachricht selbst kann nicht "nach" dem Transfer noch etwas messen, darum zwei Schritte:
    // erst die Geometrie übergeben, dann melden, was im Worker davon übrig ist (0 Bytes).
    const post = (self as unknown as Worker).postMessage.bind(self);
    post({ geometry }, [...buffers] as Transferable[]);
    post({ workerBytesAfterTransfer: geometry.position.byteLength + geometry.index.byteLength });
  };
}

// ---------------------------------------------------------------- 3. Hauptthread
export async function loadGeometry(segments: number): Promise<Reply & { via: "worker" | "main" }> {
  try {
    // Mit Vite: new Worker(new URL("./geometry.worker.ts", import.meta.url), { type: "module" })
    const worker = new Worker(import.meta.url, { type: "module" });
    return await new Promise((resolve, reject) => {
      let geometry: Geometry | undefined;
      worker.onmessage = (event: MessageEvent<Partial<Reply>>) => {
        if (event.data.geometry) { geometry = event.data.geometry; return; }
        // Einmal-Worker: nach der Antwort beenden, sonst bleibt der Thread samt Speicher stehen.
        worker.terminate();
        resolve({ geometry: geometry!, workerBytesAfterTransfer: event.data.workerBytesAfterTransfer ?? -1, via: "worker" });
      };
      // onerror feuert auch, wenn das Worker-Skript nicht lädt (404, CSP, alter Browser).
      worker.onerror = (event) => { worker.terminate(); reject(event); };
      worker.postMessage({ segments } satisfies Job);
    });
  } catch {
    // Gleiche Funktion, gleicher Rückgabewert, nur blockierend. Die Seite funktioniert trotzdem.
    return { geometry: buildGeometry(segments), workerBytesAfterTransfer: -1, via: "main" };
  }
}

// Für Eingabedaten gilt dasselbe in die andere Richtung: worker.postMessage(job, [job.pixels.buffer]).
// Achtung: danach ist das Array auf der sendenden Seite leer. Wer es dort noch braucht, schickt
// eine Kopie (array.slice()) oder verzichtet für dieses Array auf den Transfer.

// ---------------------------------------------------------------- Demo
if (!inWorker && typeof document !== "undefined") {
  const result = await loadGeometry(256);
  const local = buildGeometry(256);
  const same = result.geometry.position.length === local.position.length
    && result.geometry.index.every((v, i) => v === local.index[i])
    && result.geometry.normal[5000] === local.normal[5000];
  console.assert(same, "Worker und Hauptthread liefern dasselbe");
  console.assert(result.via === "main" || result.workerBytesAfterTransfer === 0, "Puffer wurden übergeben, nicht kopiert");
  console.assert(result.geometry.position.buffer === result.geometry.normal.buffer, "gemeinsamer Puffer bleibt gemeinsam");
  const summary = { via: result.via, vertices: result.geometry.position.length / 3, workerBytesAfterTransfer: result.workerBytesAfterTransfer, same };
  document.body.append(JSON.stringify(summary));
  Object.assign(window, { workerDemo: summary });
}

/*
Kopf aus einem Foto freistellen im Browser (MediaPipe Selfie-Segmentierung) und als Duoton einfärben

Wozu:      Aus einem beliebigen Porträtfoto wird ein freigestellter, einheitlich eingefärbter Kopf, ohne
           dass das Foto den Browser verlässt (kein Upload, kein Server, kein Datenschutzthema).
Ablauf:    1. Foto als Bitmap laden (EXIF-Drehung beachten) und auf höchstens 1024 px Kantenlänge zeichnen.
           2. Segmenter einmal pro Modell-URL anlegen (dynamischer Import, Promise im Cache).
           3. Segmentieren: Kategorie-Maske (eine Klasse pro Pixel) und Konfidenz-Masken (0..1 pro Klasse).
           4. Alpha = Summe der Konfidenzen für Haare, Haut, Accessoires, mit weicher Kante.
           5. Zuschneiden auf Haare + Gesicht + Accessoires, unten etwas Hals dazu.
           6. Helligkeit des Ausschnitts auf den eigenen Tonwertumfang strecken und auf einen Farbverlauf abbilden.
Herkunft:  eigenes Projekt (privat): src/process.ts; Einbindung in eigenes Projekt (privat): src/projects/face-dots-site.ts
Braucht:   @mediapipe/tasks-vision (geprüft gegen die Typen von 1.2.3), Modell selfie_multiclass_256x256.tflite
Starten:   In einem Vite-Projekt importieren und `photoToHead(file, { … })` aufrufen. Die drei Pfade:
             import wasmLoaderPath from "../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url";
             import wasmBinaryPath from "../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url";
             modelPath: "/models/selfie_multiclass_256x256.tflite"   (selbst gehostet, ca. 16 MB)
           Der relative Weg über node_modules ist nötig, weil die exports-Map des Pakets den wasm-Ordner
           versteckt (`import "@mediapipe/tasks-vision/wasm/…"` schlägt fehl).
           Demo der Maskenverarbeitung ohne MediaPipe: npx tsc --target es2022 --module es2022
           --moduleResolution bundler mediapipe-kopf-freistellen.ts, dann per <script type="module"> laden.
Geprüft:   syntax, am 2026-11-15: tsc --strict gegen @mediapipe/tasks-vision 1.2.3; die Maskenverarbeitung (Schritte 4-6)
           lief in Chromium (Playwright) mit einer künstlichen Maske. Der Segmenter selbst wurde NICHT ausgeführt
           (Modell nicht in der Prüfumgebung).
*/
import type { ImageSegmenter } from "@mediapipe/tasks-vision";

export type RGB = [number, number, number];
export type GradientStop = [position: number, color: RGB]; // Position 0..1, dunkel nach hell

export interface HeadOptions {
  wasmLoaderPath: string; // URL von vision_wasm_internal.js
  wasmBinaryPath: string; // URL von vision_wasm_internal.wasm
  modelPath: string; // URL des .tflite-Modells
  gradient?: GradientStop[];
}

export const DEFAULT_GRADIENT: GradientStop[] = [
  [0.0, [20, 12, 34]],
  [0.5, [205, 87, 166]],
  [1.0, [159, 216, 255]],
];

// Größer bringt nichts: das Modell rechnet intern auf 256 x 256, und getImageData über ein
// 12-Megapixel-Handyfoto dauert spürbar und kostet 48 MB.
const MAX_SIDE = 1024;

// Klassen des Modells selfie_multiclass: 0 Hintergrund, 1 Haare, 2 Körperhaut, 3 Gesichtshaut,
// 4 Kleidung, 5 Accessoires (Brille, Mütze).
const HAIR = 1, BODY_SKIN = 2, FACE_SKIN = 3, ACCESSORIES = 5;

// ---------------------------------------------------------------- Segmenter (einmal pro Modell)
// Das Promise wird gecacht, nicht das Ergebnis: zwei Aufrufe kurz hintereinander teilen sich so
// einen Ladevorgang, statt wasm und Modell doppelt zu holen.
const segmenters = new Map<string, Promise<ImageSegmenter>>();

function getSegmenter(o: HeadOptions): Promise<ImageSegmenter> {
  let pending = segmenters.get(o.modelPath);
  if (!pending) {
    // Dynamischer Import: die Bibliothek (mehrere hundert kB) lädt erst, wenn jemand ein Foto wählt.
    pending = import("@mediapipe/tasks-vision").then(({ ImageSegmenter }) =>
      ImageSegmenter.createFromOptions(
        // Statt FilesetResolver.forVisionTasks(cdnUrl): die Pfade direkt angeben, dann kommt
        // nichts von einem fremden CDN.
        { wasmLoaderPath: o.wasmLoaderPath, wasmBinaryPath: o.wasmBinaryPath },
        {
          baseOptions: { modelAssetPath: o.modelPath },
          runningMode: "IMAGE",
          outputCategoryMask: true,
          outputConfidenceMasks: true,
        },
      ),
    );
    // Ein fehlgeschlagener Ladevorgang darf nicht im Cache bleiben, sonst scheitert jeder weitere Versuch.
    pending.catch(() => segmenters.delete(o.modelPath));
    segmenters.set(o.modelPath, pending);
  }
  return pending;
}

// ---------------------------------------------------------------- reine Maskenverarbeitung
export interface Masks {
  categories: Uint8Array; // Klasse pro Pixel
  confidences: Float32Array[]; // pro Klasse: Sicherheit 0..1 pro Pixel
}

export function colorAt(stops: GradientStop[], t: number): RGB {
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i];
    if (t <= t1) {
      const [t0, c0] = stops[i - 1];
      const k = (t - t0) / (t1 - t0 || 1);
      return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
    }
  }
  return stops[stops.length - 1][1];
}

/** Schneidet den Kopf aus `source` aus und färbt ihn ein. Wirft, wenn kein Kopf in der Maske ist. */
export function cutOutHead(source: HTMLCanvasElement, masks: Masks, stops = DEFAULT_GRADIENT): HTMLCanvasElement {
  const w = source.width, h = source.height;
  const { categories, confidences } = masks;

  // Die harte Kategorie-Maske ergäbe Treppenkanten. Aus den Konfidenzen wird eine weiche Kante:
  // unter 0,35 ganz durchsichtig, über 0,65 ganz deckend, dazwischen Smoothstep.
  const alpha = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const keep = confidences[HAIR][i] + confidences[BODY_SKIN][i] + confidences[FACE_SKIN][i] + confidences[ACCESSORIES][i];
    const t = Math.max(0, Math.min(1, (keep - 0.35) / 0.3));
    alpha[i] = t * t * (3 - 2 * t);
  }

  // Rahmen nur um Haare, Gesicht, Accessoires. Körperhaut zählt hier bewusst nicht mit:
  // nackte Arme oder Hände würden den Ausschnitt sonst bis zum Bildrand ziehen.
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let i = 0; i < w * h; i++) {
    const c = categories[i];
    if (c !== HAIR && c !== FACE_SKIN && c !== ACCESSORIES) continue;
    const x = i % w, y = Math.floor(i / w);
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 <= x0 || y1 <= y0) throw new Error("no head found");
  const headHeight = y1 - y0;
  const padX = Math.round((x1 - x0) * 0.08);
  x0 = Math.max(0, x0 - padX);
  x1 = Math.min(w - 1, x1 + padX);
  y0 = Math.max(0, y0 - Math.round(headHeight * 0.04));
  y1 = Math.min(h - 1, y1 + Math.round(headHeight * 0.22)); // Platz für den Hals
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;

  const px = source.getContext("2d", { willReadFrequently: true })!.getImageData(x0, y0, cw, ch).data;
  const lum = new Float32Array(cw * ch);
  const inside: number[] = [];
  for (let i = 0; i < cw * ch; i++) {
    lum[i] = (0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]) / 255;
    const x = i % cw, y = Math.floor(i / cw);
    if (alpha[(y + y0) * w + x + x0] > 0.5) inside.push(lum[i]);
  }
  // Tonwerte des Kopfes auf den ganzen Verlauf strecken, damit ein dunkles und ein helles Foto
  // gleich aussehen. 3. und 97. Perzentil statt Minimum/Maximum: einzelne Glanzlichter zählen nicht.
  inside.sort((a, b) => a - b);
  const lo = inside[Math.floor(inside.length * 0.03)] ?? 0;
  const hi = inside[Math.floor(inside.length * 0.97)] ?? 1;

  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  const octx = out.getContext("2d")!;
  const image = octx.createImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    const fade = Math.min(1, (ch - y) / (ch * 0.15)); // unten weich auslaufen statt harter Halskante
    for (let x = 0; x < cw; x++) {
      const i = y * cw + x;
      const [r, g, b] = colorAt(stops, Math.max(0, Math.min(1, (lum[i] - lo) / (hi - lo || 1))));
      image.data[i * 4] = r;
      image.data[i * 4 + 1] = g;
      image.data[i * 4 + 2] = b;
      image.data[i * 4 + 3] = alpha[(y + y0) * w + x + x0] * fade * 255;
    }
  }
  octx.putImageData(image, 0, 0);
  return out;
}

// ---------------------------------------------------------------- alles zusammen
export async function photoToHead(photo: Blob, options: HeadOptions): Promise<HTMLCanvasElement> {
  // "from-image" dreht Handyfotos nach ihrer EXIF-Angabe; sonst liegt das Porträt auf der Seite
  // und der Segmenter findet keinen Kopf.
  const bitmap = await createImageBitmap(photo, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const source = document.createElement("canvas");
  source.width = Math.round(bitmap.width * scale);
  source.height = Math.round(bitmap.height * scale);
  source.getContext("2d", { willReadFrequently: true })!.drawImage(bitmap, 0, 0, source.width, source.height);
  bitmap.close();

  const result = (await getSegmenter(options)).segment(source);
  try {
    // Die Masken haben die Größe des Eingabebilds, nicht die 256 px des Modells.
    return cutOutHead(source, {
      categories: result.categoryMask!.getAsUint8Array(),
      confidences: result.confidenceMasks!.map((mask) => mask.getAsFloat32Array()),
    }, options.gradient);
  } finally {
    result.close(); // gibt den wasm-/GPU-Speicher der Masken frei; ohne das wächst er mit jedem Foto
  }
}

// ---------------------------------------------------------------- Demo (ohne MediaPipe)
// Künstliches "Foto" und künstliche Masken: ein Kreis als Gesicht, darüber ein Balken als Haare,
// links unten ein Fleck Körperhaut, der den Ausschnitt nicht vergrößern darf.
if (typeof document !== "undefined") {
  const W = 200, H = 160;
  const source = document.createElement("canvas");
  source.width = W;
  source.height = H;
  const ctx = source.getContext("2d")!;
  const shade = ctx.createLinearGradient(60, 0, 140, 0);
  shade.addColorStop(0, "#222");
  shade.addColorStop(1, "#eee");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  const categories = new Uint8Array(W * H);
  const confidences = Array.from({ length: 6 }, () => new Float32Array(W * H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let cls = 0;
      if (Math.hypot(x - 100, y - 80) < 40) cls = FACE_SKIN;
      else if (x >= 65 && x < 135 && y >= 30 && y < 45) cls = HAIR;
      else if (x < 20 && y > 140) cls = BODY_SKIN;
      categories[i] = cls;
      confidences[cls][i] = 1;
    }
  }
  const head = cutOutHead(source, { categories, confidences });
  document.body.append(source, head);

  const alphaAt = (x: number, y: number) => head.getContext("2d")!.getImageData(x, y, 1, 1).data[3];
  const checks = {
    // Rahmen: x 61..139 plus 8 % Rand je Seite, y 30..119 plus 4 % oben und 22 % unten
    width: head.width === 91,
    height: head.height === 114,
    faceOpaque: alphaAt(45, 54) === 255,
    cornerClear: alphaAt(1, 1) === 0,
    gradientEnds: colorAt(DEFAULT_GRADIENT, 0)[0] === 20 && colorAt(DEFAULT_GRADIENT, 1)[2] === 255,
    noHeadThrows: (() => {
      try { cutOutHead(source, { categories: new Uint8Array(W * H), confidences }); return false; } catch { return true; }
    })(),
  };
  console.assert(Object.values(checks).every(Boolean), "Maskenverarbeitung", checks, head.width, head.height);
  Object.assign(window, { headDemo: checks });
}

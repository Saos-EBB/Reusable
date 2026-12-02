#!/usr/bin/env node
/*
 * Personenmaske aus einem Foto: MediaPipe DeepLab v3 lokal im Headless-Chromium, in überlappenden Kacheln
 * Wozu:      Für die .sh und die .py daneben (MASK=…) braucht es eine Maske "Person / Hintergrund". Das soll lokal
 *            laufen, ohne Upload und ohne Python-ML-Stack: MediaPipe gibt es als WASM für den Browser, Playwright
 *            fährt einen unsichtbaren Chromium dafür.
 * Ablauf:    1. Modell einmal herunterladen und in .cache/ ablegen.
 *            2. Ein Mini-HTTP-Server liefert Bundle, WASM, Modell und Foto (WASM lädt nicht von file://).
 *            3. Das Modell sieht nur 257×257. Deshalb geht das Foto in überlappenden Quadraten durch (halbe Kachel
 *               versetzt). Jeder Pixel ist Person, wenn mindestens die Hälfte der Kacheln, die ihn gesehen haben, das
 *               sagt. So bekommen auch kleine Personen genug Pixel, einzelne Fehltreffer fallen weg.
 *            4. Ausgabe: PNG, weiß = Person, schwarz = Hintergrund.
 * Herkunft:  myWebLib: webLab/tools/cutout.mjs
 * Braucht:   Node 18+, playwright (Chromium), @mediapipe/tasks-vision im node_modules des Arbeitsordners, beim ersten
 *            Lauf Netz für das Modell (storage.googleapis.com, ca. 2,7 MB). Danach offline.
 * Starten:   node foto-zu-tinte-und-maske.mjs <foto> <maske.png>
 *            Umgebung: CLASS=12 für Hunde (Pascal-VOC-Klasse; 15 = Person), TILE=0.35 für feinere Masken,
 *            CACHE_DIR (Standard .cache), VISION_DIR (Standard node_modules/@mediapipe/tasks-vision)
 * Geprüft:   teilweise: am 2026-12-02 mit Node 22.23, playwright (Chromium) und @mediapipe/tasks-vision an einem
 *            erzeugten Testbild: Modell-Download, Kacheln und Abstimmung laufen, PNG in Fotogröße entsteht
 *            (CLASS=0 = Hintergrund deckt ~100 % ab). Wie gut echte Personen erkannt werden, nicht an Fotos geprüft.
 *
 * Gegenüber der Quelle geändert: Server nur auf 127.0.0.1, Cache- und Paketpfad per Umgebung einstellbar.
 */
import { createRequire } from "node:module";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

// require(), damit auch ein global installiertes playwright greift (NODE_PATH)
const { chromium } = createRequire(import.meta.url)("playwright");

const [, , photo, out] = process.argv;
if (!photo || !out) throw new Error("Aufruf: node foto-zu-tinte-und-maske.mjs <foto> <maske.png>");

const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/1/deeplab_v3.tflite";
const CACHE = resolve(process.env.CACHE_DIR ?? ".cache");
const VISION = resolve(process.env.VISION_DIR ?? "node_modules/@mediapipe/tasks-vision");
const MODEL = join(CACHE, "deeplab_v3.tflite");
// DeepLab-Klasse (Pascal VOC): 15 Person (Standard), 12 Hund
const PERSON = Number(process.env.CLASS ?? 15);
const TILE = Number(process.env.TILE ?? 0.5); // Kachelgröße als Anteil der kurzen Seite
await access(MODEL).catch(async () => {
  await mkdir(CACHE, { recursive: true });
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`Modell-Download fehlgeschlagen: ${res.status}`);
  await writeFile(MODEL, Buffer.from(await res.arrayBuffer()));
});

// Der Browser braucht die Dateien über http (WASM lädt nicht von file://). Feste Tabelle: nichts anderes ist abrufbar.
const files = {
  "/vision.mjs": join(VISION, "vision_bundle.mjs"),
  "/wasm/vision_wasm_internal.js": join(VISION, "wasm/vision_wasm_internal.js"),
  "/wasm/vision_wasm_internal.wasm": join(VISION, "wasm/vision_wasm_internal.wasm"),
  "/model.tflite": MODEL,
  "/photo": resolve(photo),
};
const types = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = createServer(async (req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>cutout</title>");
  const path = files[req.url ?? ""];
  if (!path) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  res.end(await readFile(path));
}).listen(0, "127.0.0.1"); // nur lokal, das Foto soll nicht im Netz erreichbar sein
// Mit Host-Angabe bindet listen() asynchron: vorher ist address() noch null
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(base); // leere Seite auf demselben Origin wie die Dateien
const png = await page.evaluate(async ([person, TILE]) => {
  const { FilesetResolver, ImageSegmenter } = await import("/vision.mjs");
  const vision = await FilesetResolver.forVisionTasks("/wasm");
  const seg = await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "/model.tflite" },
    runningMode: "IMAGE",
    outputCategoryMask: true,
  });
  const img = new Image();
  img.src = "/photo";
  await img.decode();
  const W = img.naturalWidth, H = img.naturalHeight;
  // Stimmen pro Pixel: wie viele Kacheln dort eine Person sahen, von wie vielen, die ihn sahen
  const votes = new Float32Array(W * H), seen = new Uint16Array(W * H);

  // überlappende Quadrate, eine halbe Kachel versetzt, in beiden Richtungen
  const size = Math.round(Math.min(W, H) * TILE); // kleinere Kacheln = feinere Maske
  const steps = (len) => {
    const n = Math.max(1, Math.ceil((len - size) / (size / 2)) + 1);
    return Array.from({ length: n }, (_, i) => (n === 1 ? 0 : Math.round(((len - size) * i) / (n - 1))));
  };
  const tile = document.createElement("canvas");
  tile.width = tile.height = size;
  const tctx = tile.getContext("2d", { willReadFrequently: true });
  const m = document.createElement("canvas");
  for (const y of steps(H)) for (const x of steps(W)) {
    tctx.drawImage(img, x, y, size, size, 0, 0, size, size);
    const mask = seg.segment(tile).categoryMask;
    const data = mask.getAsUint8Array();
    m.width = mask.width;
    m.height = mask.height;
    const mctx = m.getContext("2d");
    const px = mctx.createImageData(m.width, m.height);
    for (let i = 0; i < data.length; i++) {
      const v = data[i] === person ? 255 : 0;
      px.data.set([v, v, v, 255], i * 4);
    }
    mctx.putImageData(px, 0, 0);
    mask.close();
    // Kachelmaske auf ihren Platz hochskalieren und die Stimmen zählen
    tctx.drawImage(m, 0, 0, size, size);
    const up = tctx.getImageData(0, 0, size, size).data;
    for (let ty = 0; ty < size; ty++) for (let tx = 0; tx < size; tx++) {
      const i = (y + ty) * W + (x + tx);
      votes[i] += up[(ty * size + tx) * 4] / 255;
      seen[i]++;
    }
  }
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  const res = ctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const v = seen[i] && votes[i] / seen[i] >= 0.5 ? 255 : 0;
    res.data.set([v, v, v, 255], i * 4);
  }
  ctx.putImageData(res, 0, 0);
  return c.toDataURL("image/png");
}, [PERSON, TILE]);
await writeFile(out, Buffer.from(png.split(",")[1], "base64"));
await browser.close();
server.close();
console.log(`${photo} → ${out}`);

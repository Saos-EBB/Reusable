/*
 * Datei-Upload: Größenlimit beim Einlesen, Magic Bytes, Nachbearbeitung im Worker
 * (Variante 2 von 3: Object Storage + Queue, Herkunft NestJS; siehe auch .nestjs.ts und .django.py)
 *
 * Wozu:      Verkleinern und Wasserzeichen kosten CPU-Zeit und sollen die Upload-Antwort nicht aufhalten.
 *            Der Request prüft deshalb nur billig (Größe, Typ aus den ersten Bytes), legt die Rohdatei unter einem
 *            PRIVATEN Schlüssel `raw/<id>` ab und gibt den künftigen Schlüssel zurück. Erst der Worker schreibt das
 *            neu kodierte Bild unter den öffentlichen Schlüssel und löscht die Rohdatei. Öffentlich liegt also nie
 *            ungeprüftes Material (Rohbild mit EXIF/GPS, Polyglot-Dateien, Dekompressionsbomben).
 * Ablauf:    1. Body mit hartem Limit einlesen: beim Überschreiten sofort abbrechen (413), nicht erst alles puffern.
 *            2. Typ aus den Magic Bytes (JPEG / PNG / WebP), sonst 400.
 *            3. Rohdatei unter `raw/<id>` speichern (nicht ausgeliefert), DB-Zeile mit `processed = false` anlegen.
 *            4. Job `{ mediaId, rawKey, key }` in die Queue legen, Antwort mit dem künftigen Schlüssel schicken.
 *            5. Worker: Rohdatei laden, mit sharp (Pixel-Limit, failOn) auf max. 800 px verkleinern, als WebP ohne
 *               Metadaten neu kodieren, Wasserzeichen darüberlegen, unter dem öffentlichen Schlüssel speichern,
 *               Zeile aktualisieren, Rohdatei löschen. Nicht dekodierbar → Rohdatei löschen, Zeile `failed`.
 * Herkunft:  YourBrand: backend/src/modules/core/media/media.controller.ts (uploadProfilePhoto),
 *            media.service.ts (validateMagicBytes, uploadProfilePhoto), media.processor.ts
 * Braucht:   sharp 0.35 (`npm i sharp`), Node 22. Storage, DB und Queue sind in der Demo Attrappen im Speicher.
 *            Im Original: NestJS 11, multer, bullmq + Redis, @aws-sdk/client-s3 + MinIO.
 * Starten:   npm i sharp && node upload-pruefung-magic-bytes.nestjs-worker.ts
 * Geprüft:   ja, am 2026-11-22 mit node upload-pruefung-magic-bytes.nestjs-worker.ts (sharp 0.35.5 aus einem
 *            Temp-Ordner) und tsc --noEmit --strict; multer/bullmq/S3 aus den Kommentaren sind nicht ausgeführt
 *
 * In NestJS:
 *   @UseInterceptors(FileInterceptor('file', {
 *     storage: memoryStorage(),
 *     limits: { fileSize: MAX_BYTES, files: 1 },   // <- Schritt 1. Ohne das liegt eine 2-GB-Datei im Heap,
 *                                                  //    bevor der Service `file.size` überhaupt sieht.
 *     fileFilter: (_req, file, cb) => cb(null, ALLOWED_MIME.includes(file.mimetype)),  // nur Vorfilter:
 *   }))                                            //    der MIME-Typ kommt vom Client, die Bytes entscheiden
 *   Queue:  await this.queue.add('resize-and-watermark', { mediaId, key })
 *   Worker: @Processor(QUEUE) class MediaProcessor extends WorkerHost { async process(job) { … } }
 *           Den Processor NUR im Worker-Prozess registrieren, nicht im Modul, das auch die API lädt,
 *           sonst verarbeitet jede API-Instanz Bilder mit.
 *
 * Fallstricke:
 *   - `raw/` darf nie ausgeliefert werden: eigener privater Bucket oder ein Präfix, das Proxy/CDN nicht
 *     freigeben. Bis der Worker fertig ist, gibt es unter dem öffentlichen Schlüssel nichts (404 bzw.
 *     Platzhalter im Frontend, solange `processed` false ist).
 *   - sharp ohne limitInputPixels dekodiert eine 1-KB-PNG mit 100 000 x 100 000 Pixeln in den Speicher.
 *     limitInputPixels begrenzt das (hier 40 MP), failOn: 'error' lehnt kaputte Dateien ab statt halb zu lesen.
 *   - Der Job muss wiederholbar sein (Queue stellt nach Absturz erneut zu). Er rechnet immer aus der Rohdatei,
 *     ein zweiter Lauf ergibt kein doppeltes Wasserzeichen; `processed` spart die Arbeit. Die Rohdatei wird
 *     erst NACH markProcessed gelöscht, sonst findet ein Wiederholungslauf nach Absturz nichts mehr.
 *   - Text im SVG-Wasserzeichen escapen, sobald er aus Benutzerdaten stammt.
 */

import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import assert from "node:assert/strict";
import sharp from "sharp";

export const MAX_BYTES = 5 * 1024 * 1024;

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

// Schritt 1 ohne multer: mitzählen und beim Überschreiten sofort aufhören zu lesen.
// Zusätzlich lohnt ein Blick auf Content-Length VOR dem Lesen (billige Ablehnung), aber der Header kann
// fehlen oder lügen, deshalb zählt nur, was wirklich ankommt.
export async function readLimited(body: AsyncIterable<Buffer | Uint8Array>, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, "Datei zu groß"); // `for await` schließt den Stream beim Wurf
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function imageMime(buf: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  // RIFF an 0-3 UND WEBP an 8-11 (dazwischen steht die Länge); RIFF allein wäre auch WAV/AVI.
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

// ---- Nahtstellen (im Original S3-Helfer, TypeORM-Repository, BullMQ-Queue) ----
export interface ObjectStore {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Buffer; contentType: string }>;
  delete(key: string): Promise<void>;
}
export type MediaRow = { id: string; ownerId: string; key: string; sizeKb: number; processed: boolean; failed?: boolean };
export interface MediaRows {
  insert(row: MediaRow): Promise<void>;
  find(id: string): Promise<MediaRow | undefined>;
  markProcessed(id: string, sizeKb: number): Promise<void>;
  markFailed(id: string): Promise<void>;
}
export type ResizeJob = { mediaId: string; rawKey: string; key: string; watermark?: string };
export interface JobQueue { add(job: ResizeJob): Promise<void> }

// ---- Request-Seite ----
export async function uploadPhoto(
  deps: { store: ObjectStore; rows: MediaRows; queue: JobQueue },
  ownerId: string,
  body: AsyncIterable<Buffer | Uint8Array>,
): Promise<{ id: string; key: string }> {
  const raw = await readLimited(body, MAX_BYTES);
  const mime = imageMime(raw);
  if (!mime) throw new HttpError(400, "Ungültiges Dateiformat");

  // Zufällig statt `<userId>-<Date.now()>`: zwei Uploads in derselben Millisekunde würden sich sonst
  // überschreiben, und der Schlüssel verrät nichts.
  const id = randomUUID();
  const rawKey = `raw/${id}`; // privat, wird nie ausgeliefert
  const key = `profiles/${id}.webp`; // öffentlich, existiert erst nach dem Worker
  await deps.store.put(rawKey, raw, mime);
  await deps.rows.insert({ id, ownerId, key, sizeKb: Math.ceil(raw.length / 1024), processed: false });
  // Erst nach Objekt und Zeile einreihen, sonst findet ein schneller Worker nichts.
  await deps.queue.add({ mediaId: id, rawKey, key, watermark: `#ID-${ownerId}` });
  return { id, key };
}

// ---- Worker-Seite ----
const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

function watermarkSvg(text: string, width: number, height: number): Buffer {
  // Das SVG ist so groß wie das Bild und wird bei (0,0) aufgelegt; `text-anchor="end"` macht x zur rechten
  // Textkante, dadurch steht der Text mit festem Rand oben rechts, egal wie lang er ist.
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
       <text x="${width - 12}" y="26" font-family="monospace" font-size="14" font-weight="bold"
             fill="white" fill-opacity="0.75" stroke="black" stroke-opacity="0.4" stroke-width="0.5"
             text-anchor="end">${escapeXml(text)}</text>
     </svg>`,
  );
}

export async function processResizeJob(deps: { store: ObjectStore; rows: MediaRows }, job: ResizeJob): Promise<void> {
  const row = await deps.rows.find(job.mediaId);
  // Zeile inzwischen gelöscht oder Job doppelt zugestellt: nichts tun (und nicht werfen, sonst wiederholt
  // die Queue endlos).
  if (!row || row.processed || row.failed) return;

  // Fehler beim Laden (Storage weg) werfen: die Queue versucht es später erneut.
  const { body } = await deps.store.get(job.rawKey);
  let image: Buffer;
  try {
    // sharp dekodiert das Bild wirklich. Was nur wie ein Bild anfängt, scheitert hier. Ohne keepMetadata()
    // schreibt sharp keine Metadaten (EXIF/GPS/ICC-Kommentare) und keine angehängten Fremddaten mit.
    image = await sharp(body, { limitInputPixels: 40e6, failOn: "error" })
      .rotate() // EXIF-Drehung einrechnen, bevor die Metadaten verschwinden
      .resize(800, 800, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    if (job.watermark) {
      // Maße NACH dem Verkleinern lesen, das Overlay muss exakt so groß sein wie das Bild.
      const { width = 800, height = 800 } = await sharp(image).metadata();
      image = await sharp(image).composite([{ input: watermarkSvg(job.watermark, width, height), top: 0, left: 0 }]).toBuffer();
    }
  } catch {
    // Kein Bild oder zu groß: endgültig, eine Wiederholung hilft nicht. Rohdatei weg, Zeile markieren.
    await deps.store.delete(job.rawKey);
    await deps.rows.markFailed(job.mediaId);
    return;
  }

  await deps.store.put(job.key, image, "image/webp"); // erst jetzt öffentlich
  await deps.rows.markProcessed(job.mediaId, Math.ceil(image.length / 1024));
  await deps.store.delete(job.rawKey); // zuletzt, siehe Fallstricke
}

// ---------------------------------------------------------------- Demo
async function demo(): Promise<void> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const store: ObjectStore = {
    async put(key, body, contentType) { objects.set(key, { body, contentType }); },
    async get(key) {
      const o = objects.get(key);
      if (!o) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
      return o;
    },
    async delete(key) { objects.delete(key); },
  };
  const table = new Map<string, MediaRow>();
  const rows: MediaRows = {
    async insert(row) { table.set(row.id, row); },
    async find(id) { return table.get(id); },
    async markProcessed(id, sizeKb) { Object.assign(table.get(id)!, { processed: true, sizeKb }); },
    async markFailed(id) { Object.assign(table.get(id)!, { failed: true }); },
  };
  const jobs: ResizeJob[] = [];
  const queue: JobQueue = { async add(job) { jobs.push(job); } };
  const deps = { store, rows, queue };

  // Ein echtes 1600x1200-JPEG als Testdatei.
  const jpeg = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#336699" } }).jpeg().toBuffer();
  assert.equal(imageMime(jpeg), "image/jpeg");
  assert.equal(imageMime(Buffer.from("<html>kein Bild</html>")), null);

  // Limit greift beim Einlesen: der Stream wird nach dem ersten zu großen Stück nicht weiter gelesen.
  let produced = 0;
  const endless = Readable.from((function* () { for (;;) { produced++; yield Buffer.alloc(1024 * 1024); } })());
  await assert.rejects(readLimited(endless, MAX_BYTES), (e) => e instanceof HttpError && e.status === 413);
  assert(produced <= 8, `nur wenige Stücke gelesen (${produced})`);

  await assert.rejects(uploadPhoto(deps, "u1", Readable.from([Buffer.from("GIF89a-und-noch-mehr-bytes")])), /Ungültiges/);
  assert.equal(objects.size, 0);

  // Upload: Rohdatei liegt privat unter raw/, der öffentliche Schlüssel ist noch leer.
  const { id, key } = await uploadPhoto(deps, "u1", Readable.from([jpeg.subarray(0, 1000), jpeg.subarray(1000)]));
  assert.equal(objects.get(`raw/${id}`)!.contentType, "image/jpeg");
  assert.equal(objects.has(key), false);
  assert.equal(table.get(id)!.processed, false);
  assert.equal(jobs.length, 1);

  // Worker
  await processResizeJob(deps, jobs[0]);
  const done = objects.get(key)!;
  assert.equal(done.contentType, "image/webp");
  const meta = await sharp(done.body).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 800, 600]);
  assert.equal(table.get(id)!.processed, true);
  assert.equal(objects.has(`raw/${id}`), false); // Rohdatei gelöscht

  // Doppelte Zustellung: kein zweites Wasserzeichen, Objekt bleibt bytegleich.
  await processResizeJob(deps, jobs[0]);
  assert(objects.get(key)!.body.equals(done.body));
  await processResizeJob(deps, { mediaId: "gelöscht", rawKey: "raw/x", key: "profiles/x.webp" }); // wirft nicht

  // Fängt wie PNG an, ist aber keins: Job endet, Rohdatei weg, nichts öffentlich.
  const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const bad = await uploadPhoto(deps, "u1", Readable.from([fake]));
  await processResizeJob(deps, jobs[1]);
  assert.deepEqual([objects.has(`raw/${bad.id}`), objects.has(bad.key), table.get(bad.id)!.failed], [false, false, true]);

  // Dekompressionsbombe: 10000 x 10000 einfarbig ist als PNG winzig, überschreitet aber das Pixel-Limit.
  const bomb = await sharp({ create: { width: 10000, height: 10000, channels: 3, background: "#000" } }).png().toBuffer();
  const big = await uploadPhoto(deps, "u1", Readable.from([bomb]));
  await processResizeJob(deps, jobs[2]);
  assert.equal(table.get(big.id)!.failed, true);

  // Wasserzeichen-Text mit Sonderzeichen zerbricht das SVG nicht.
  assert(watermarkSvg(`<a&"b'>`, 100, 50).toString().includes("&#60;a&#38;&#34;b&#39;&#62;"));
  await sharp(done.body).composite([{ input: watermarkSvg("<&>", 800, 600), top: 0, left: 0 }]).toBuffer();
  console.log("ok: Limit beim Einlesen, Magic Bytes, raw/ privat -> Worker -> WebP 800x600 öffentlich, Fehlschlag räumt auf");
}

if (process.argv[1]?.endsWith("upload-pruefung-magic-bytes.nestjs-worker.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

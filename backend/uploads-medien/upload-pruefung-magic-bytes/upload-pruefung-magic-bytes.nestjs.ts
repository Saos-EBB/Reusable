/*
 * Bild-Upload: Typ aus Magic Bytes, Datei und DB konsistent, unveränderlich ausliefern
 * (Variante 1 von 3: Dateien auf der Platte, Herkunft NestJS; siehe auch .nestjs-worker.ts und .django.py)
 *
 * Wozu:      Dateiname und `Content-Type` eines Uploads kommen vom Client und sind frei wählbar. Wer danach
 *            entscheidet, speichert irgendwann ein HTML oder SVG als "bild.png" und liefert es später aus.
 *            Hier bestimmt der Server den Typ aus den ersten Bytes, vergibt selbst Namen und Endung und sorgt
 *            dafür, dass Datei und DB-Zeile nicht auseinanderlaufen.
 * Ablauf:    1. Größe schon beim Einlesen begrenzen (multer: `limits: { fileSize, files: 1 }`).
 *            2. `imageType(buffer)`: JPEG / PNG / WebP an den Magic Bytes erkennen, sonst ablehnen.
 *            3. Name = zufällige UUID + Endung AUS DEM ERKANNTEN TYP. Datei schreiben.
 *            4. DB-Transaktion: Elternzeile sperren (`FOR UPDATE`), zählen, Höchstzahl prüfen, Zeile einfügen.
 *            5. Scheitert die Transaktion: Datei wieder löschen (`ENOENT` dabei ignorieren), Fehler weiterwerfen.
 *            6. Ausliefern über eine Route, die nur Namen nach strengem Muster annimmt, mit
 *               `Cache-Control: public, max-age=31536000, immutable` und `X-Content-Type-Options: nosniff`.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-images.ts, shop-images.service.ts,
 *            shop-media.controller.ts, shop-admin.controller.ts (FileInterceptor mit limits), shop-images.spec.ts
 * Braucht:   Für die Demo nichts (Node 22; DB als Attrappe im Speicher, Auslieferung mit node:http).
 *            Im Original: NestJS 11, multer über @nestjs/platform-express, PostgreSQL.
 * Starten:   node upload-pruefung-magic-bytes.nestjs.ts
 * Geprüft:   ja, am 2026-11-15 mit node upload-pruefung-magic-bytes.nestjs.ts und tsc --noEmit --strict
 *            (Muster ohne Framework; die NestJS-Dekoratoren und das SQL in den Kommentaren sind nicht ausgeführt)
 *
 * In NestJS sitzen die Teile so:
 *   @Post('products/:id/images')
 *   @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BYTES, files: 1 } }))
 *   addImage(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file) { return this.images.add(id, file); }
 *   Ohne `limits.fileSize` liest multer eine beliebig große Datei komplett in den RAM, bevor der Service
 *   sie ablehnen kann. Mit Limit bricht multer ab und antwortet 413.
 *
 *   @Get(':name') @SkipThrottle()   // Bilder nicht gegen das Rate-Limit zählen
 *   file(@Param('name') name, @Res({ passthrough: true }) res): StreamableFile { … }
 *
 * Grenzen: Magic Bytes beweisen nur den Anfang der Datei. Eine Datei kann gültig als JPEG beginnen und dahinter
 * anderes tragen (Polyglot). Wer das ausschließen muss, kodiert das Bild neu (Variante .django.py bzw. sharp
 * in .nestjs-worker.ts). Ohne Neukodierung bleiben auch EXIF-Daten (GPS!) erhalten.
 */

import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

export const MAX_IMAGES = 3; // pro Elternobjekt (im Original 8)
export const MAX_BYTES = 4 * 1024 * 1024;
const MIME_BY_EXT: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
// Genau das, was der Server selbst vergibt: UUID + eine der drei Endungen. Alles andere (auch "../x",
// "%2e%2e", absolute Pfade) passt nicht und erreicht path.join nie. Das ist der Schutz vor Path Traversal.
export const FILE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export type ImageType = { ext: "jpg" | "png" | "webp"; mime: string };

export function imageType(buf: Buffer): ImageType | null {
  // JPEG: FF D8 FF
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  // PNG: feste 8-Byte-Signatur
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: "png", mime: "image/png" };
  }
  // WebP ist ein RIFF-Container: "RIFF" an 0-3, dann 4 Byte Länge, "WEBP" an 8-11. Nur "RIFF" zu prüfen
  // würde auch WAV und AVI durchlassen.
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return { ext: "webp", mime: "image/webp" };
  }
  return null; // GIF, SVG, HTML, PDF … bewusst nicht dabei. SVG ist ausführbares XML, nie als Bild-Upload erlauben.
}

export class UploadError extends Error {
  // Keine Parameter-Properties (`constructor(readonly status …)`): Node führt .ts nur durch Wegstreichen
  // der Typen aus und kann Syntax, die Code erzeugt, nicht.
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) { super(message); this.status = status; }
}

// Nahtstelle zur Datenbank. Im Original eine Transaktion mit rohem SQL:
//   BEGIN;
//   SELECT 1 FROM products WHERE id = $1 FOR UPDATE;      -- zwei gleichzeitige Uploads laufen nacheinander
//   SELECT count(*)::int AS n, COALESCE(max(position) + 1, 0)::int AS next
//     FROM product_images WHERE product_id = $1;
//   -- n >= MAX_IMAGES -> 409 und ROLLBACK
//   INSERT INTO product_images (product_id, file, position) VALUES ($1, $2, $3);
//   COMMIT;
// Ohne die Sperre lesen beide Uploads dasselbe count/max und landen beide auf derselben Position
// bzw. über dem Maximum.
export interface ImageDb {
  /** Fügt die Zeile ein oder wirft (UploadError 404/409 oder ein technischer Fehler). */
  insertImage(parentId: string, file: string): Promise<void>;
}

export class ImageUploads {
  private readonly dir: string;
  private readonly db: ImageDb;
  constructor(dir: string, db: ImageDb) { this.dir = dir; this.db = db; }

  async add(parentId: string, file: { buffer: Buffer; size: number } | undefined): Promise<string> {
    if (!file?.buffer?.length) throw new UploadError(400, "Kein Bild mitgeschickt");
    // Zweite Prüfung trotz multer-Limit: der Service soll auch ohne den Interceptor sicher sein.
    if (file.size > MAX_BYTES) throw new UploadError(400, "Bild ist zu groß");
    const type = imageType(file.buffer);
    if (!type) throw new UploadError(400, "Nur JPEG, PNG oder WebP");

    // Der Name des Clients wird nirgends verwendet. Zufällig und nie wiederverwendet: das ist die
    // Voraussetzung für `immutable` bei der Auslieferung (neues Bild = neue URL).
    const name = `${randomUUID()}.${type.ext}`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, name), file.buffer);
    // Reihenfolge Datei -> DB: scheitert die DB, kennt noch niemand den Namen und die Datei wird entfernt.
    // Umgekehrt (erst DB, dann Datei) gäbe es bei einem Absturz dazwischen eine Zeile ohne Datei, also ein
    // kaputtes Bild auf der Seite. Eine verwaiste Datei nach einem Absturz ist dagegen nur Platzverbrauch.
    try {
      await this.db.insertImage(parentId, name);
    } catch (err) {
      await this.removeFile(name);
      throw err;
    }
    return name;
  }

  /** Auch für das Löschen eines Bildes: erst `DELETE … RETURNING file`, dann die Datei. */
  async removeFile(name: string): Promise<void> {
    try {
      await unlink(path.join(this.dir, name));
    } catch (err) {
      // Schon weg ist kein Fehler (doppelter Klick, Aufräumen nach halbem Fehlschlag). Alles andere melden,
      // aber nicht werfen: der eigentliche Fehler des Aufrufers soll nicht überdeckt werden.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`Datei ${name} nicht gelöscht`, err);
    }
  }
}

/** Öffentliche Auslieferung: GET /media/<name> */
export function mediaServer(dir: string) {
  return createServer(async (req, res) => {
    const name = decodeURIComponentSafe((req.url ?? "").replace(/^\/media\//, "").split("?")[0]);
    if (!name || !FILE_PATTERN.test(name)) { res.writeHead(404).end(); return; }
    const file = path.join(dir, name);
    try {
      await stat(file); // vor den Headern prüfen, sonst ist der 200er schon unterwegs
    } catch {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME_BY_EXT[name.slice(name.lastIndexOf(".") + 1)],
      // Ein Jahr und `immutable`: der Browser fragt nie wieder nach. Nur richtig, weil Namen nie neu
      // belegt werden. Bei festen Namen (avatar.png) wäre das ein Fehler.
      "Cache-Control": "public, max-age=31536000, immutable",
      // Der Browser darf den Inhalt nicht selbst umdeuten (z. B. als HTML ausführen).
      "X-Content-Type-Options": "nosniff",
    });
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
}

function decodeURIComponentSafe(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}

// ---------------------------------------------------------------- Demo
async function demo(): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "upload-demo-"));
  const server = mediaServer(dir);
  try {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(8)]);
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(8)]);
    assert.equal(imageType(png)?.ext, "png");
    assert.equal(imageType(jpg)?.ext, "jpg");
    assert.equal(imageType(webp)?.ext, "webp");
    assert.equal(imageType(wav), null, "RIFF allein reicht nicht");
    assert.equal(imageType(Buffer.from("<html><script>alert(1)</script></html>")), null);
    assert.equal(imageType(Buffer.from([0xff, 0xd8])), null, "zu kurz");

    // DB-Attrappe mit derselben Regel wie das SQL oben.
    const rows: { parentId: string; file: string }[] = [];
    let failNext = false;
    const db: ImageDb = {
      async insertImage(parentId, file) {
        if (failNext) { failNext = false; throw new Error("connection lost"); }
        if (parentId !== "p1") throw new UploadError(404, "Artikel nicht gefunden");
        if (rows.filter((r) => r.parentId === parentId).length >= MAX_IMAGES) throw new UploadError(409, "Zu viele Fotos");
        rows.push({ parentId, file });
      },
    };
    const uploads = new ImageUploads(dir, db);
    const up = (buffer: Buffer) => ({ buffer, size: buffer.length });

    // Der Client behauptet nichts, was zählt: die Endung kommt aus dem Inhalt.
    const name = await uploads.add("p1", up(png));
    assert.match(name, FILE_PATTERN);
    assert(name.endsWith(".png"));

    await assert.rejects(uploads.add("p1", up(Buffer.from("<svg onload=alert(1)>"))), /Nur JPEG/);
    await assert.rejects(uploads.add("p1", undefined), /Kein Bild/);

    // DB scheitert: keine Datei bleibt liegen.
    failNext = true;
    await assert.rejects(uploads.add("p1", up(jpg)), /connection lost/);
    await assert.rejects(uploads.add("unknown", up(jpg)), /nicht gefunden/);
    assert.deepEqual(await readdir(dir), [name]);

    await uploads.add("p1", up(jpg));
    await uploads.add("p1", up(webp));
    await assert.rejects(uploads.add("p1", up(png)), /Zu viele/);
    assert.equal((await readdir(dir)).length, 3, "auch der abgelehnte vierte Upload hinterlässt nichts");

    await uploads.removeFile("gibt-es-nicht.png"); // ENOENT wird geschluckt

    // Auslieferung
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}/media/`;
    const ok = await fetch(base + name);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal(ok.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await ok.arrayBuffer()).byteLength, png.length);
    for (const bad of ["..%2F..%2Fetc%2Fpasswd", "x.png", randomUUID() + ".png", randomUUID() + ".svg", "%E0%A4%A"]) {
      assert.equal((await fetch(base + bad)).status, 404, bad);
    }
    console.log("ok: Typ aus Magic Bytes, Aufräumen bei DB-Fehler, Höchstzahl, Auslieferung nur nach Namensmuster");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("upload-pruefung-magic-bytes.nestjs.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

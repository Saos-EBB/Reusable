/*
 * Medien über das Backend ausliefern: Stream aus dem Object Storage mit Prüfung des Freigabe-Status
 *
 * Wozu:      Hochgeladene Dateien liegen in einem S3-kompatiblen Bucket (MinIO), der nie öffentlich erreichbar ist.
 *            Das Backend ist die einzige Quelle für Medien und kann deshalb pro Datei entscheiden: freigegebene
 *            sind öffentlich und cachebar, wartende oder abgelehnte sieht nur der Besitzer oder ein Admin, alle
 *            anderen bekommen 404 (nicht 403: so verrät die Antwort nicht, dass die Datei existiert).
 * Ablauf:    1. Route `GET /media/file/<key…>` mit OPTIONALER Anmeldung (ohne Token weiter als Gast).
 *            2. Schlüssel hinter dem Marker aus dem Pfad schneiden und dekodieren.
 *            3. Freigabe-Status und Besitzer zur Datei aus der DB lesen (keine Zeile oder gelöscht -> 404).
 *            4. Erlaubt, wenn freigegeben ODER Besitzer ODER Admin; sonst 404.
 *            5. Objekt als Stream holen (`NoSuchKey` -> 404), Header setzen, in die Antwort pipen.
 *               `Cache-Control`: freigegeben `public, max-age=3600`, sonst `private, no-store`.
 *            6. Bricht der Storage-Stream mittendrin ab: Antwort zerstören statt sie hängen zu lassen.
 * Herkunft:  YourBrand: backend/src/modules/core/media/media.controller.ts (serveFile),
 *            backend/src/modules/core/media/media.service.ts (fileAccess),
 *            backend/src/common/storage/object-storage.helper.ts, Begründung in backend/docs/architecture.md
 * Braucht:   Für die Demo nichts (Node 22, node:http, Storage und DB als Attrappen im Speicher).
 *            Im Original: NestJS 11 + Express, @aws-sdk/client-s3 v3, MinIO, PostgreSQL.
 * Starten:   node media-proxy-mit-freigabestatus.ts
 * Geprüft:   ja, am 2026-11-15 mit node media-proxy-mit-freigabestatus.ts und tsc --noEmit --strict
 *            (das Muster mit node:http; die S3- und NestJS-Stellen in den Kommentaren sind nicht ausgeführt)
 *
 * Warum keine signierten URLs: die hätten ein Ablaufdatum, müssten bei jeder Liste neu erzeugt werden und
 * machen den Bucket von außen erreichbar. `<img>`-Tags schicken aber keinen Token mit. Deshalb: freigegebene
 * Bilder ganz ohne Token, und die wenigen Stellen, die nicht freigegebene zeigen (Moderation, eigenes Profil),
 * laden per `fetch` mit Authorization-Header und zeigen das Ergebnis als Blob-URL (`URL.createObjectURL`).
 *
 * In NestJS sitzt das Muster so (sinngemäß):
 *   @SkipThrottle()              // eine Seite mit 30 Bildern frisst sonst das Rate-Limit pro IP auf
 *   @UseGuards(OptionalJwtGuard) // setzt req.user, wenn ein gültiger Token da ist, lehnt aber nie ab
 *   @Get('file/*')
 *   async serveFile(@Req() req, @Res() res) { … }
 *   Den Schlüssel aus `req.path` schneiden statt per `@Param`: die Wildcard-Syntax von path-to-regexp
 *   ändert sich zwischen Express-Versionen, ein String-Schnitt nicht.
 *
 * Der S3-Client für MinIO:
 *   new S3Client({ endpoint: process.env.S3_ENDPOINT, region: 'auto', credentials: {…},
 *                  forcePathStyle: true })
 *   - forcePathStyle: MinIO kennt keine `bucket.host`-Adressen, nur `host/bucket`.
 *   - Der AWS-SDK lehnt Hostnamen mit Unterstrich ab (z. B. Docker-Compose-Dienst `object_storage`):
 *     Dienst mit Bindestrich benennen.
 *   - Stream holen: `const r = await client.send(new GetObjectCommand({ Bucket, Key }))`, dann
 *     `{ body: r.Body as Readable, etag: r.ETag, length: r.ContentLength }`. Fehlt der Schlüssel,
 *     wirft der SDK einen Fehler mit `name === 'NoSuchKey'`.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import assert from "node:assert/strict";

// ---- Nahtstellen: im echten Projekt S3-Helfer, DB-Abfrage und JWT-Prüfung ----
interface ObjectStore {
  /** Wirft einen Fehler mit name 'NoSuchKey', wenn es den Schlüssel nicht gibt. */
  stream(key: string): Promise<{ body: Readable; etag?: string; length?: number }>;
}
type FileAccess = { public: boolean; ownerId: string };
interface MediaIndex {
  // SQL im Original (eine Datei kann mehrere Zeilen haben, eine freigegebene genügt):
  //   SELECT uploaded_by, moderation_status = 'approved' AS approved FROM media_uploads
  //   WHERE file_url = $1 AND deleted_at IS NULL
  //   ORDER BY moderation_status = 'approved' DESC LIMIT 1
  // Braucht einen Index auf file_url, sonst läuft bei jedem Bild ein Tabellenscan.
  access(key: string): Promise<FileAccess | null>;
}
type User = { id: string; role: "user" | "admin" };
type Authenticate = (req: IncomingMessage) => User | undefined;

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg",
};
// Typ aus der Endung des Schlüssels, den der Server beim Upload selbst vergeben hat (nie vom Client).
// Voraussetzung: der Upload vergibt die Endung passend zum geprüften Inhalt.
function contentTypeFor(key: string): string {
  return MIME_BY_EXT[key.slice(key.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";
}

const MARKER = "/media/file/";

function extractKey(path: string): string | null {
  const idx = path.indexOf(MARKER);
  if (idx < 0) return null;
  try {
    const key = decodeURIComponent(path.slice(idx + MARKER.length));
    // Leere Schlüssel und alles, was nach Pfadtricks aussieht, gar nicht erst nachschlagen.
    // ".." nur als ganzes Segment ablehnen: `a..b.jpg` ist ein erlaubter Dateiname, `x/../y` nicht.
    if (!key || key.split(/[/\\]/).includes("..") || key.startsWith("/") || key.includes("\0")) return null;
    return key;
  } catch {
    return null; // kaputte %-Kodierung: decodeURIComponent wirft, das soll 404 werden, nicht 500
  }
}

export function mediaHandler(store: ObjectStore, index: MediaIndex, authenticate: Authenticate) {
  const notFound = (res: ServerResponse) => {
    res.writeHead(404, { "content-type": "application/json" }).end('{"message":"Datei nicht gefunden"}');
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const key = extractKey(new URL(req.url ?? "/", "http://localhost").pathname);
    if (!key) return notFound(res);

    const access = await index.access(key);
    const user = authenticate(req);
    const allowed = access && (access.public || (user && (user.id === access.ownerId || user.role === "admin")));
    // Unbekannt, gelöscht und "nicht für dich" sehen von außen gleich aus.
    if (!access || !allowed) return notFound(res);

    let object: Awaited<ReturnType<ObjectStore["stream"]>>;
    try {
      object = await store.stream(key);
    } catch (err) {
      // DB-Zeile da, Objekt fehlt: für den Client eine fehlende Datei. Alles andere ist ein echter Fehler.
      if ((err as { name?: string }).name === "NoSuchKey") return notFound(res);
      throw err;
    }

    res.setHeader("Content-Type", contentTypeFor(key));
    // Falls doch einmal ein falscher Typ gespeichert ist: der Browser soll nicht selbst raten.
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Nicht freigegebene Dateien dürfen in keinem geteilten Cache landen (Proxy, CDN), sonst liefert der
    // sie später ohne Prüfung aus. Freigegebene nur begrenzt cachen: die Freigabe kann zurückgenommen werden.
    res.setHeader("Cache-Control", access.public ? "public, max-age=3600" : "private, no-store");
    if (object.etag) res.setHeader("ETag", object.etag);
    if (object.length !== undefined) res.setHeader("Content-Length", String(object.length));

    // pipe() reicht Fehler der Quelle NICHT weiter. Ohne diesen Handler bleibt die Antwort offen (oder der
    // unbehandelte 'error' beendet den Prozess). Die Header sind schon raus, ein sauberes 500 geht nicht mehr:
    // Verbindung kappen, dann merkt der Client den Abbruch an der fehlenden Länge.
    object.body.on("error", () => res.destroy());
    // Umgekehrt: bricht der Client ab, den Storage-Stream schließen, sonst bleibt die S3-Verbindung offen.
    res.on("close", () => object.body.destroy());
    object.body.pipe(res);
  };
}

// ---------------------------------------------------------------- Demo
async function demo(): Promise<void> {
  const files = new Map<string, Buffer>([
    ["profiles/approved.png", Buffer.from("PNG-APPROVED")],
    ["profiles/pending.webp", Buffer.from("WEBP-PENDING")],
    ["profiles/broken.jpg", Buffer.from("JPG-BROKEN")],
    ["profiles/a..b.png", Buffer.from("PNG-DOTS")],
  ]);
  const store: ObjectStore = {
    async stream(key) {
      const data = files.get(key);
      if (!data) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
      if (key.endsWith("broken.jpg")) {
        // Storage reißt nach den ersten Bytes ab.
        const body = new Readable({ read() {} });
        body.push(data.subarray(0, 3));
        setTimeout(() => body.destroy(new Error("storage connection lost")), 20);
        return { body, length: data.length };
      }
      return { body: Readable.from([data]), etag: '"abc"', length: data.length };
    },
  };
  const rows = new Map<string, FileAccess>([
    ["profiles/approved.png", { public: true, ownerId: "u1" }],
    ["profiles/pending.webp", { public: false, ownerId: "u1" }],
    ["profiles/broken.jpg", { public: true, ownerId: "u1" }],
    ["profiles/orphan.png", { public: true, ownerId: "u1" }], // Zeile ohne Objekt
    ["profiles/a..b.png", { public: true, ownerId: "u1" }],
  ]);
  const index: MediaIndex = { access: async (key) => rows.get(key) ?? null };
  // Attrappe statt JWT: "Bearer <id>:<rolle>". Ungültig oder fehlend -> Gast, nie eine Ablehnung.
  const authenticate: Authenticate = (req) => {
    const m = /^Bearer (\w+):(user|admin)$/.exec(req.headers.authorization ?? "");
    return m ? { id: m[1], role: m[2] as User["role"] } : undefined;
  };

  const handler = mediaHandler(store, index, authenticate);
  const server = createServer((req, res) => {
    handler(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const get = (path: string, token?: string) =>
    fetch(`http://127.0.0.1:${addr.port}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  try {
    const pub = await get("/media/file/profiles/approved.png");
    assert.equal(pub.status, 200);
    assert.equal(pub.headers.get("content-type"), "image/png");
    assert.equal(pub.headers.get("cache-control"), "public, max-age=3600");
    assert.equal(await pub.text(), "PNG-APPROVED");

    assert.equal((await get("/media/file/profiles/pending.webp")).status, 404, "Gast");
    assert.equal((await get("/media/file/profiles/pending.webp", "u2:user")).status, 404, "fremder Nutzer");
    for (const token of ["u1:user", "u9:admin"]) {
      const res = await get("/media/file/profiles/pending.webp", token);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      await res.arrayBuffer();
    }

    assert.equal((await get("/media/file/profiles/unknown.png")).status, 404);
    assert.equal((await get("/media/file/profiles/orphan.png")).status, 404, "Zeile da, Objekt fehlt");
    assert.equal((await get("/media/file/%E0%A4%A")).status, 404, "kaputte Kodierung");
    assert.equal((await get("/media/file/profiles%2F..%2Fsecret")).status, 404);
    assert.equal((await get("/media/file/profiles%2F..%5Csecret")).status, 404, "Rückwärtsstrich");
    const dots = await get("/media/file/profiles/a..b.png");   // vorher fälschlich 404
    assert.equal(dots.status, 200);
    assert.equal(await dots.text(), "PNG-DOTS");

    // Abriss mitten im Stream: der Client bekommt einen Fehler statt ewig zu warten.
    const broken = await get("/media/file/profiles/broken.jpg");
    assert.equal(broken.status, 200);
    await assert.rejects(broken.arrayBuffer());
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log("ok: öffentlich+cachebar, privat nur Besitzer/Admin, 404 sonst, Stream-Abriss beendet die Antwort");
}

if (process.argv[1]?.endsWith("media-proxy-mit-freigabestatus.ts")) {
  demo().catch((e) => { console.error(e); process.exit(1); });
}

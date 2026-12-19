/*
 * Großes 3D-Modell als kompaktes Binärformat: Int16, Delta-Kodierung, gzip, Entpacken im Browser
 * Wozu:      Ein Modell mit zehntausenden Eckpunkten als JS-Modul voller Zahlen ist groß, und der Browser muss
 *            es als Code parsen. Als Binärdatei mit kleinen Ganzzahlen, Differenzen statt absoluter Werte und
 *            gzip wird es ein Bruchteil davon und ist mit ein paar Typed Arrays gelesen.
 * Ablauf:    Schreiben (einmal, im Build-Skript):
 *            1. Kopf: Uint32 Anzahl Eckpunkte, Uint32 Anzahl Dreiecke.
 *            2. Positionen in Tausendstel runden, als Int16 x,y,z.
 *            3. Dreiecks-Indizes als Uint16.
 *            4. Jeden Wert durch die Differenz zum Vorgänger ersetzen (Positionen je Achse, also 3 zurück).
 *            5. Das Ganze gzippen und mit eigener Endung (.gzbin) ablegen.
 *            Lesen (im Browser):
 *            6. fetch, Body durch DecompressionStream("gzip") leiten, als ArrayBuffer einsammeln.
 *            7. Typed Arrays direkt auf den Puffer legen, Differenzen als Präfixsumme in place zurückrechnen.
 *            8. Das Promise cachen; bei Fehler den Cache leeren, damit ein neuer Versuch möglich ist.
 * Herkunft:  eigenes Projekt (privat): src/skull/cranium.ts; eigenes Projekt (privat): src/projects/widgets/renderer-models/cranium.ts
 *            (einfacheres Format ohne Delta: eigenes Projekt (privat): src/aggressive/models.ts)
 * Braucht:   Lesen: nur Web-Standards (fetch, DecompressionStream; in Browsern und in Node ab 18 vorhanden).
 *            Schreiben: node:zlib. Geprüft mit node v22, tsc 6.
 * Starten:   node binaeres-modellformat-delta-gzip.ts
 * Geprüft:   ja, am 2026-11-15 mit node binaeres-modellformat-delta-gzip.ts und tsc --noEmit --strict
 *            (Lader mit nachgebautem fetch geprüft, nicht im Browser)
 *
 * Grenzen des Formats, die man kennen muss:
 * - Int16 in Tausendsteln: Koordinaten nur von -32.768 bis 32.767. Das Modell vorher passend skalieren.
 * - Uint16-Indizes: höchstens 65.536 Eckpunkte.
 * - Typed Arrays lesen in der Byte-Reihenfolge der Maschine. Praktisch ist das überall Little Endian; wer
 *   sichergehen muss, liest mit DataView und gibt die Reihenfolge an.
 * - Beim Lesen kommt der Kopf aus dem Netz und wird nicht geglaubt: Anzahl Eckpunkte/Dreiecke begrenzt, die Dateilänge
 *   muss genau zum Kopf passen, die entpackte Größe ist begrenzt (Zip-Bombe), jeder Dreiecksindex muss auf einen Eckpunkt zeigen.
 *   Beim Schreiben werden NaN/Unendlich und Indizes außerhalb abgelehnt.
 * - Warum Differenzen: Nachbarn in der Liste liegen meist nah beieinander. Die Differenzen sind kleine Zahlen
 *   mit vielen gleichen Bytes, und genau das komprimiert gzip gut.
 */
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

export interface Model {
  vertices: { x: number; y: number; z: number }[];
  triangles: number[][]; // je drei Indizes in vertices
}

const HEADER_BYTES = 8;
const SCALE = 1000;
// Grenzen, die das Format selbst hat; beim Schreiben UND beim Lesen geprüft. Die Datei kommt aus dem Netz:
// ihr Kopf darf nicht bestimmen, wie viel Speicher der Leser anlegt oder wie weit er über den Puffer hinaus liest.
const MAX_VERTICES = 65536;
const MAX_TRIANGLES = 1 << 20;
const MAX_DECODED_BYTES = HEADER_BYTES + MAX_VERTICES * 6 + MAX_TRIANGLES * 6;

// ---- Schreiben (Build-Skript) ----
export function encodeModel(model: Model): Uint8Array {
  const vertexCount = model.vertices.length;
  const triangleCount = model.triangles.length;
  if (vertexCount > MAX_VERTICES) throw new RangeError("Uint16-Indizes reichen nur für 65536 Eckpunkte");
  if (triangleCount > MAX_TRIANGLES) throw new RangeError("zu viele Dreiecke");
  // Indizes prüfen: ein Uint16Array schneidet 70000 oder -1 still zu 4464 bzw. 65535 ab.
  for (const t of model.triangles) {
    if (t.length !== 3 || !t.every((i) => Number.isInteger(i) && i >= 0 && i < vertexCount)) {
      throw new RangeError("Dreiecksindex außerhalb der Eckpunkte");
    }
  }

  const buffer = new ArrayBuffer(HEADER_BYTES + vertexCount * 6 + triangleCount * 6);
  new Uint32Array(buffer, 0, 2).set([vertexCount, triangleCount]);
  const positions = new Int16Array(buffer, HEADER_BYTES, vertexCount * 3);
  const indices = new Uint16Array(buffer, HEADER_BYTES + vertexCount * 6, triangleCount * 3);

  model.vertices.forEach((v, i) => {
    [v.x, v.y, v.z].forEach((value, axis) => {
      const scaled = Math.round(value * SCALE);
      // Ein Typed Array wirft bei Überlauf nicht, es schneidet still ab, und NaN wird zu 0. Alle Vergleiche mit
      // NaN sind false, ein reiner Bereichstest ließe es durch: darum zuerst isFinite.
      if (!Number.isFinite(scaled) || scaled < -32768 || scaled > 32767) throw new RangeError(`Koordinate ${value} passt nicht in Int16`);
      positions[i * 3 + axis] = scaled;
    });
  });
  model.triangles.forEach((t, i) => indices.set(t, i * 3));

  // Von hinten nach vorn: so steht beim Abziehen links noch der unveränderte Vorgänger.
  // Positionen: 3 zurück, damit x mit x verglichen wird und nicht mit dem z des Vorgängers.
  for (let i = positions.length - 1; i >= 3; i--) positions[i]! -= positions[i - 3]!;
  // Eine Differenz kann außerhalb von Int16/Uint16 liegen (z. B. 0 - 5 bei Uint16). Das Array speichert sie
  // modulo 65536, und beim Aufsummieren kommt wegen desselben Überlaufs wieder der richtige Wert heraus.
  for (let i = indices.length - 1; i >= 1; i--) indices[i]! -= indices[i - 1]!;

  return gzipSync(new Uint8Array(buffer), { level: 9 });
}

// ---- Lesen (Browser) ----
export async function decodeModel(compressed: ReadableStream<Uint8Array>): Promise<Model> {
  // Response ist hier nur das bequemste Mittel, einen Stream zu einem ArrayBuffer einzusammeln.
  // Der Cast ist nötig, weil die Typen von DecompressionStream in manchen lib-Versionen enger sind.
  const gunzip = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  // Selbst einsammeln und mitzählen: eine kleine gzip-Datei kann sich zu Gigabytes entpacken (Zip-Bombe).
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = compressed.pipeThrough(gunzip).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_DECODED_BYTES) {
      await reader.cancel();
      throw new RangeError("Modell entpackt größer als das Format erlaubt");
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) { bytes.set(part, at); at += part.length; }
  const buffer = bytes.buffer;

  // Kopf und Längen gegen die tatsächliche Puffergröße prüfen, bevor Typed Arrays darauf gelegt werden.
  if (buffer.byteLength < HEADER_BYTES) throw new RangeError("Modelldatei zu kurz");
  const [vertexCount, triangleCount] = new Uint32Array(buffer, 0, 2) as unknown as [number, number];
  if (vertexCount > MAX_VERTICES || triangleCount > MAX_TRIANGLES) throw new RangeError("Modelldatei: unplausible Anzahl");
  if (buffer.byteLength !== HEADER_BYTES + vertexCount * 6 + triangleCount * 6) throw new RangeError("Modelldatei: Länge passt nicht zum Kopf");
  // Ein Typed Array auf einem Puffer ist eine Sicht, keine Kopie. Der Offset muss ein Vielfaches der
  // Elementgröße sein: 8 und 8 + n*6 sind gerade, das passt für 16-Bit-Werte.
  const positions = new Int16Array(buffer, HEADER_BYTES, vertexCount * 3);
  const indices = new Uint16Array(buffer, HEADER_BYTES + vertexCount * 6, triangleCount * 3);

  // Präfixsumme in place, diesmal von vorn: links steht schon der fertige Wert.
  for (let i = 3; i < positions.length; i++) positions[i]! += positions[i - 3]!;
  for (let i = 1; i < indices.length; i++) indices[i]! += indices[i - 1]!;
  if (indices.some((index) => index >= vertexCount)) throw new RangeError("Modelldatei: Dreiecksindex außerhalb der Eckpunkte");

  const vertices = Array.from({ length: vertexCount }, (_, i) => ({
    x: positions[i * 3]! / SCALE,
    y: positions[i * 3 + 1]! / SCALE,
    z: positions[i * 3 + 2]! / SCALE,
  }));
  const triangles = Array.from({ length: triangleCount }, (_, i) => [...indices.subarray(i * 3, i * 3 + 3)]);
  return { vertices, triangles };
}

/** Lader mit Cache. fetchFn ist nur für die Demo austauschbar; im Browser bleibt es beim globalen fetch. */
export function createModelLoader(url: string, fetchFn: typeof fetch = fetch) {
  let cached: Promise<Model> | null = null;

  async function load(): Promise<Model> {
    const response = await fetchFn(url);
    // Den Server NICHT selbst gzippen lassen (Content-Encoding), sondern eine fertig gezippte Datei mit
    // eigener Endung ausliefern: viele Hoster komprimieren unbekannte Binärtypen gar nicht. Umgekehrt darf
    // der Server die Datei dann nicht noch einmal als "gzip" kennzeichnen, sonst entpackt der Browser sie
    // schon selbst, und DecompressionStream scheitert an den entpackten Daten.
    if (!response.ok || !response.body) throw new Error(`${url}: ${response.status}`);
    return decodeModel(response.body);
  }

  return function loadModel(): Promise<Model> {
    // Das Promise cachen, nicht das Ergebnis: zwei Aufrufer kurz nacheinander lösen so nur EINEN Abruf aus.
    // Ein abgelehntes Promise bliebe aber für immer im Cache. Deshalb bei Fehler leeren und weiterwerfen.
    cached ??= load().catch((error: unknown) => {
      cached = null;
      throw error;
    });
    return cached;
  };
}

// ---- Demo ----
async function demo(): Promise<void> {
  // Ein Gitter aus 40 x 40 Punkten, als Dreiecke verbunden.
  const size = 40;
  const model: Model = { vertices: [], triangles: [] };
  for (let y = 0; y < size; y++) {
    // Die Werte entstehen als ganze Tausendstel geteilt durch 1000, genau wie beim Lesen. Mit x * 0.025 - 0.5
    // wären sie um eine letzte Gleitkommastelle daneben, und der genaue Vergleich unten schlüge fehl.
    for (let x = 0; x < size; x++) model.vertices.push({ x: (x * 25 - 500) / 1000, y: (y * 25 - 500) / 1000, z: Math.round(Math.sin(x / 5) * 100) / 1000 });
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const a = y * size + x;
      model.triangles.push([a, a + 1, a + size], [a + 1, a + size + 1, a + size]);
    }
  }

  const file = encodeModel(model);
  const asStream = () => new Blob([file as BlobPart]).stream() as ReadableStream<Uint8Array>;
  assert.deepEqual(await decodeModel(asStream()), model); // hin und zurück ohne Verlust (Werte liegen auf Tausendsteln)

  const asJson = JSON.stringify(model).length;
  assert.ok(file.length < asJson / 10, `${file.length} Bytes gegen ${asJson} als JSON`);
  assert.throws(() => encodeModel({ vertices: [{ x: 40, y: 0, z: 0 }], triangles: [] }), RangeError);
  // NaN, Dreiecksindizes außerhalb und kaputte/gefälschte Dateien werden laut abgelehnt.
  const v = (x: number) => ({ x, y: 0, z: 0 });
  assert.throws(() => encodeModel({ vertices: [v(NaN), v(0), v(0)], triangles: [[0, 1, 2]] }), RangeError);
  assert.throws(() => encodeModel({ vertices: [v(0), v(0), v(0)], triangles: [[9, 70000, -1]] }), RangeError);
  const stream = (bytes: Uint8Array) => new Blob([bytes as BlobPart]).stream() as ReadableStream<Uint8Array>;
  const lie = new Uint32Array([5, 0]); // Kopf behauptet 5 Eckpunkte, Datei hat keine
  await assert.rejects(decodeModel(stream(gzipSync(new Uint8Array(lie.buffer)))), /Länge passt nicht/);
  await assert.rejects(decodeModel(stream(gzipSync(new Uint8Array(3)))), /zu kurz/);
  await assert.rejects(decodeModel(stream(gzipSync(new Uint8Array(MAX_DECODED_BYTES + 1)))), /entpackt größer/);
  const badIndex = new Uint8Array(HEADER_BYTES + 6 + 6); // 1 Eckpunkt, 1 Dreieck mit Index 7
  new Uint32Array(badIndex.buffer, 0, 2).set([1, 1]);
  new Uint16Array(badIndex.buffer, HEADER_BYTES + 6, 3).set([7, 0, 0]);
  await assert.rejects(decodeModel(stream(gzipSync(badIndex))), /außerhalb der Eckpunkte/);

  // Lader: erster Abruf scheitert, zweiter gelingt. Gleichzeitige Aufrufe teilen sich einen Abruf.
  let calls = 0;
  const fakeFetch = (async () => {
    calls++;
    return calls === 1 ? new Response(null, { status: 503 }) : new Response(asStream());
  }) as typeof fetch;
  const loadModel = createModelLoader("/models/demo.gzbin", fakeFetch);

  await assert.rejects(loadModel(), /503/);
  const [first, second] = await Promise.all([loadModel(), loadModel()]); // Fehlversuch war nicht gecacht
  assert.equal(first, second);
  assert.equal(calls, 2);
  assert.equal(first.triangles.length, model.triangles.length);
  console.log("ok");
}

demo().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

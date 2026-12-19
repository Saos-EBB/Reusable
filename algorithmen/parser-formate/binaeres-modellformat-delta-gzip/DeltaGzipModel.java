/*
 * Großes 3D-Modell als kompaktes Binärformat: Int16, Delta-Kodierung, gzip
 * Wozu:      Ein Modell mit zehntausenden Eckpunkten als Textdatei voller Zahlen ist groß und langsam zu lesen.
 *            Als Binärdatei mit kleinen Ganzzahlen, Differenzen statt absoluter Werte und gzip wird es ein
 *            Bruchteil davon.
 * Ablauf:    1. Kopf: uint32 Anzahl Eckpunkte, uint32 Anzahl Dreiecke (Little Endian).
 *            2. Positionen in Tausendstel runden, als int16 x,y,z.
 *            3. Dreiecks-Indizes als uint16.
 *            4. Jeden Wert durch die Differenz zum Vorgänger ersetzen (Positionen je Achse, also 3 zurück).
 *            5. gzippen. Lesen läuft umgekehrt: entpacken, Differenzen aufsummieren, durch 1000 teilen.
 * Herkunft:  eigenes Projekt (privat): src/skull/cranium.ts; eigenes Projekt (privat): src/projects/widgets/renderer-models/cranium.ts
 *            (dort TypeScript, nur der Leser)
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   java DeltaGzipModel.java
 * Geprüft:   ja, am 2026-11-15 mit java DeltaGzipModel.java
 *
 * Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
 * Beim Lesen wird der Kopf nicht geglaubt: Anzahlen begrenzt, Länge muss genau zum Kopf passen, entpackte Größe begrenzt
 * (Zip-Bombe), jeder Dreiecksindex muss auf einen Eckpunkt zeigen. Beim Schreiben: NaN/Unendlich und Indizes außerhalb abgelehnt.
 */
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

public class DeltaGzipModel {
    static final int SCALE = 1000;
    static final int MAX_VERTICES = 65536;
    static final int MAX_TRIANGLES = 1 << 20;
    static final int MAX_DECODED_BYTES = 8 + MAX_VERTICES * 6 + MAX_TRIANGLES * 6;

    /** positions: x,y,z hintereinander; indices: je drei pro Dreieck. */
    record Model(float[] positions, int[] indices) {}

    static byte[] encode(Model model) throws IOException {
        int vertexCount = model.positions().length / 3;
        if (vertexCount > MAX_VERTICES) throw new IllegalArgumentException("uint16-Indizes reichen nur für 65536 Eckpunkte");
        if (model.indices().length % 3 != 0 || model.indices().length / 3 > MAX_TRIANGLES) throw new IllegalArgumentException("Indizes: je drei pro Dreieck, höchstens 1 Mio. Dreiecke");
        // (short) schneidet 70000 oder -1 still ab; ein Index muss auf einen Eckpunkt zeigen.
        for (int index : model.indices()) {
            if (index < 0 || index >= vertexCount) throw new IllegalArgumentException("Dreiecksindex außerhalb der Eckpunkte");
        }

        // ByteBuffer schreibt ohne Angabe Big Endian. Browser und fast alle Maschinen lesen Little Endian.
        ByteBuffer buffer = ByteBuffer.allocate(8 + model.positions().length * 2 + model.indices().length * 2)
            .order(ByteOrder.LITTLE_ENDIAN);
        buffer.putInt(vertexCount).putInt(model.indices().length / 3);

        int[] previous = new int[3];  // letzter Wert je Achse: x wird mit x verglichen, nicht mit dem z davor
        for (int i = 0; i < model.positions().length; i++) {
            // Math.round(NaN) ergibt 0: NaN würde still zu einer Koordinate 0. Darum vorher prüfen.
            if (!Float.isFinite(model.positions()[i])) throw new IllegalArgumentException("NaN oder Unendlich als Koordinate");
            int scaled = Math.round(model.positions()[i] * SCALE);
            // Der Cast auf short unten schneidet still ab. Deshalb hier selbst prüfen.
            if (scaled < Short.MIN_VALUE || scaled > Short.MAX_VALUE) throw new IllegalArgumentException("Koordinate passt nicht in int16");
            // Die Differenz kann außerhalb von int16 liegen. (short) speichert sie modulo 65536, und beim
            // Aufsummieren mit demselben Überlauf kommt wieder der richtige Wert heraus.
            buffer.putShort((short) (scaled - previous[i % 3]));
            previous[i % 3] = scaled;
        }
        int last = 0;
        for (int index : model.indices()) {
            buffer.putShort((short) (index - last));
            last = index;
        }

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(out)) {  // try-with-resources: erst close() schreibt das Ende
            gzip.write(buffer.array());
        }
        return out.toByteArray();
    }

    static Model decode(byte[] data) throws IOException {
        ByteBuffer buffer;
        try (GZIPInputStream gzip = new GZIPInputStream(new ByteArrayInputStream(data))) {
            // Begrenzt lesen: eine kleine gzip-Datei kann sich zu Gigabytes entpacken (Zip-Bombe).
            byte[] raw = gzip.readNBytes(MAX_DECODED_BYTES + 1);
            if (raw.length > MAX_DECODED_BYTES) throw new IllegalArgumentException("Modell entpackt größer als das Format erlaubt");
            buffer = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN);
        }
        if (buffer.remaining() < 8) throw new IllegalArgumentException("Modelldatei zu kurz");
        int vertexCount = buffer.getInt();
        int triangleCount = buffer.getInt();
        // Der Kopf kommt aus der Datei: Anzahlen begrenzen (auch negative Werte aus uint32) und gegen die Länge prüfen.
        if (vertexCount < 0 || vertexCount > MAX_VERTICES || triangleCount < 0 || triangleCount > MAX_TRIANGLES) {
            throw new IllegalArgumentException("Modelldatei: unplausible Anzahl");
        }
        if (buffer.remaining() != vertexCount * 6 + triangleCount * 6) throw new IllegalArgumentException("Modelldatei: Länge passt nicht zum Kopf");

        float[] positions = new float[vertexCount * 3];
        short[] sum = new short[3];
        for (int i = 0; i < positions.length; i++) {
            sum[i % 3] += buffer.getShort();  // += auf short rechnet mit Überlauf, genau wie beim Schreiben
            positions[i] = sum[i % 3] / (float) SCALE;
        }
        int[] indices = new int[triangleCount * 3];
        short running = 0;
        for (int i = 0; i < indices.length; i++) {
            running += buffer.getShort();
            // Java kennt kein vorzeichenloses short: ohne die Maske würde Index 40000 zu -25536.
            indices[i] = running & 0xFFFF;
            if (indices[i] >= vertexCount) throw new IllegalArgumentException("Modelldatei: Dreiecksindex außerhalb der Eckpunkte");
        }
        return new Model(positions, indices);
    }

    public static void main(String[] args) throws IOException {
        int size = 40;  // Gitter aus 40 x 40 Punkten, als Dreiecke verbunden
        float[] positions = new float[size * size * 3];
        for (int y = 0; y < size; y++) {
            for (int x = 0; x < size; x++) {
                int at = (y * size + x) * 3;
                positions[at] = x * 0.025f - 0.5f;
                positions[at + 1] = y * 0.025f - 0.5f;
                positions[at + 2] = Math.round(Math.sin(x / 5.0) * 100) / 1000f;
            }
        }
        int[] indices = new int[(size - 1) * (size - 1) * 6];
        int n = 0;
        for (int y = 0; y < size - 1; y++) {
            for (int x = 0; x < size - 1; x++) {
                int a = y * size + x;
                for (int index : new int[] {a, a + 1, a + size, a + 1, a + size + 1, a + size}) indices[n++] = index;
            }
        }

        byte[] file = encode(new Model(positions, indices));
        Model back = decode(file);
        check(Arrays.equals(back.indices(), indices));
        for (int i = 0; i < positions.length; i++) check(Math.abs(back.positions()[i] - positions[i]) < 1e-6);
        int rawBytes = positions.length * 4 + indices.length * 4;  // dasselbe als float32 und int32
        check(file.length < rawBytes / 10);

        // Überlauf bei den Differenzen und Indizes über 32767
        Model wide = decode(encode(new Model(new float[65536 * 3], new int[] {65535, 0, 40000})));
        check(Arrays.equals(wide.indices(), new int[] {65535, 0, 40000}));
        try {
            encode(new Model(new float[] {40f, 0f, 0f}, new int[0]));
            check(false);
        } catch (IllegalArgumentException expected) {
            // gewollt: 40.0 passt nicht in int16-Tausendstel
        }
        // NaN, Indizes außerhalb und kaputte/gefälschte Dateien werden laut abgelehnt.
        expectRejected(() -> encode(new Model(new float[] {Float.NaN, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f}, new int[] {0, 1, 2})));
        expectRejected(() -> encode(new Model(new float[9], new int[] {9, 70000, -1})));
        expectRejected(() -> decode(gzip(ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putInt(5).putInt(0).array())));
        expectRejected(() -> decode(gzip(new byte[3])));
        expectRejected(() -> decode(gzip(new byte[MAX_DECODED_BYTES + 1])));
        expectRejected(() -> decode(gzip(ByteBuffer.allocate(8 + 6 + 6).order(ByteOrder.LITTLE_ENDIAN)
                .putInt(1).putInt(1).put(new byte[6]).putShort((short) 7).putShort((short) 0).putShort((short) 0).array())));
        System.out.println("ok");
    }

    interface Action { void run() throws IOException; }

    static void expectRejected(Action action) throws IOException {
        try {
            action.run();
        } catch (IllegalArgumentException expected) {
            return;
        }
        throw new AssertionError("hätte abgelehnt werden müssen");
    }

    static byte[] gzip(byte[] raw) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(out)) { gzip.write(raw); }
        return out.toByteArray();
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

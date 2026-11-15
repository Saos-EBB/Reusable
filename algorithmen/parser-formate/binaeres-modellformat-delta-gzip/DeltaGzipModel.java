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
 * Herkunft:  horror: src/skull/cranium.ts; kev.dev: src/projects/widgets/renderer-models/cranium.ts
 *            (dort TypeScript, nur der Leser)
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   java DeltaGzipModel.java
 * Geprüft:   ja, am 2026-11-15 mit java DeltaGzipModel.java
 *
 * Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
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

    /** positions: x,y,z hintereinander; indices: je drei pro Dreieck. */
    record Model(float[] positions, int[] indices) {}

    static byte[] encode(Model model) throws IOException {
        int vertexCount = model.positions().length / 3;
        if (vertexCount > 65536) throw new IllegalArgumentException("uint16-Indizes reichen nur für 65536 Eckpunkte");

        // ByteBuffer schreibt ohne Angabe Big Endian. Browser und fast alle Maschinen lesen Little Endian.
        ByteBuffer buffer = ByteBuffer.allocate(8 + model.positions().length * 2 + model.indices().length * 2)
            .order(ByteOrder.LITTLE_ENDIAN);
        buffer.putInt(vertexCount).putInt(model.indices().length / 3);

        int[] previous = new int[3];  // letzter Wert je Achse: x wird mit x verglichen, nicht mit dem z davor
        for (int i = 0; i < model.positions().length; i++) {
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
            buffer = ByteBuffer.wrap(gzip.readAllBytes()).order(ByteOrder.LITTLE_ENDIAN);
        }
        int vertexCount = buffer.getInt();
        int triangleCount = buffer.getInt();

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
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

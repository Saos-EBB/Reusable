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
 * Braucht:   .NET 8 oder neuer, sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   ja, am 2026-11-25 mit dotnet 8 (dotnet run in einem Konsolenprojekt)
 *
 * Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
 * Beim Lesen wird der Kopf nicht geglaubt: Anzahlen begrenzt, Länge muss genau zum Kopf passen, entpackte Größe begrenzt
 * (Zip-Bombe), jeder Dreiecksindex muss auf einen Eckpunkt zeigen. Beim Schreiben: NaN/Unendlich und Indizes außerhalb abgelehnt.
 */
using System;
using System.IO;
using System.IO.Compression;
using System.Linq;

// ---- Demo ----
const int size = 40; // Gitter aus 40 x 40 Punkten, als Dreiecke verbunden
var positions = new float[size * size * 3];
for (var y = 0; y < size; y++)
for (var x = 0; x < size; x++)
{
    var at = (y * size + x) * 3;
    positions[at] = x * 0.025f - 0.5f;
    positions[at + 1] = y * 0.025f - 0.5f;
    positions[at + 2] = MathF.Round(MathF.Sin(x / 5f) * 100) / 1000f;
}
var indices = new int[(size - 1) * (size - 1) * 6];
var n = 0;
for (var y = 0; y < size - 1; y++)
for (var x = 0; x < size - 1; x++)
{
    var a = y * size + x;
    foreach (var index in new[] { a, a + 1, a + size, a + 1, a + size + 1, a + size }) indices[n++] = index;
}

var file = ModelCodec.Encode(new Model(positions, indices));
var back = ModelCodec.Decode(file);
Check(back.Indices.SequenceEqual(indices));
Check(back.Positions.Zip(positions, (a, b) => MathF.Abs(a - b) < 1e-6f).All(ok => ok));
Check(file.Length < (positions.Length * 4 + indices.Length * 4) / 10); // gegenüber float32 und int32

// Überlauf bei den Differenzen und Indizes über 32767
var wide = ModelCodec.Decode(ModelCodec.Encode(new Model(new float[65536 * 3], new[] { 65535, 0, 40000 })));
Check(wide.Indices.SequenceEqual(new[] { 65535, 0, 40000 }));
try
{
    ModelCodec.Encode(new Model(new[] { 40f, 0f, 0f }, Array.Empty<int>()));
    Check(false);
}
catch (ArgumentOutOfRangeException)
{
    // gewollt: 40.0 passt nicht in int16-Tausendstel
}
// NaN, Indizes außerhalb und kaputte/gefälschte Dateien werden laut abgelehnt.
ExpectRejected(() => ModelCodec.Encode(new Model(new[] { float.NaN, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f }, new[] { 0, 1, 2 })));
ExpectRejected(() => ModelCodec.Encode(new Model(new float[9], new[] { 9, 70000, -1 })));
ExpectRejected(() => ModelCodec.Decode(Gzip(new byte[] { 5, 0, 0, 0, 0, 0, 0, 0 })));
ExpectRejected(() => ModelCodec.Decode(Gzip(new byte[3])));
ExpectRejected(() => ModelCodec.Decode(Gzip(new byte[9_000_000])));
ExpectRejected(() => ModelCodec.Decode(Gzip(new byte[] { 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0 })));
Console.WriteLine("ok");

static byte[] Gzip(byte[] raw)
{
    using var output = new MemoryStream();
    using (var gz = new GZipStream(output, CompressionLevel.SmallestSize, leaveOpen: true)) gz.Write(raw);
    return output.ToArray();
}

static void ExpectRejected(Action action)
{
    try { action(); }
    catch (Exception e) when (e is ArgumentOutOfRangeException or InvalidDataException) { return; }
    throw new InvalidOperationException("hätte abgelehnt werden müssen");
}

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

/// <summary>Positions: x,y,z hintereinander. Indices: je drei pro Dreieck.</summary>
public sealed record Model(float[] Positions, int[] Indices);

public static class ModelCodec
{
    private const int Scale = 1000;
    private const int MaxVertices = 65536;
    private const int MaxTriangles = 1 << 20;
    private const int MaxDecodedBytes = 8 + MaxVertices * 6 + MaxTriangles * 6;

    public static byte[] Encode(Model model)
    {
        var vertexCount = model.Positions.Length / 3;
        if (vertexCount > MaxVertices) throw new ArgumentOutOfRangeException(nameof(model), "uint16-Indizes reichen nur für 65536 Eckpunkte");
        if (model.Indices.Length % 3 != 0 || model.Indices.Length / 3 > MaxTriangles)
            throw new ArgumentOutOfRangeException(nameof(model), "Indizes: je drei pro Dreieck, höchstens 1 Mio. Dreiecke");
        // unchecked((ushort)...) schneidet 70000 oder -1 still ab; ein Index muss auf einen Eckpunkt zeigen.
        if (model.Indices.Any(index => index < 0 || index >= vertexCount))
            throw new ArgumentOutOfRangeException(nameof(model), "Dreiecksindex außerhalb der Eckpunkte");

        using var output = new MemoryStream();
        // CompressionLevel.SmallestSize: die Datei wird einmal gebaut und oft geladen.
        using (var gzip = new GZipStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
        using (var writer = new BinaryWriter(gzip)) // BinaryWriter schreibt immer Little Endian
        {
            writer.Write((uint)vertexCount);
            writer.Write((uint)(model.Indices.Length / 3));

            var previous = new int[3]; // letzter Wert je Achse: x wird mit x verglichen, nicht mit dem z davor
            for (var i = 0; i < model.Positions.Length; i++)
            {
                // (int)NaN ist in C# nicht definiert (meist int.MinValue oder 0): vorher prüfen.
                if (!float.IsFinite(model.Positions[i])) throw new ArgumentOutOfRangeException(nameof(model), "NaN oder Unendlich als Koordinate");
                var scaled = (int)MathF.Round(model.Positions[i] * Scale);
                if (scaled < short.MinValue || scaled > short.MaxValue)
                    throw new ArgumentOutOfRangeException(nameof(model), "Koordinate passt nicht in int16");
                // Die Differenz kann außerhalb von int16 liegen. unchecked speichert sie modulo 65536, und beim
                // Aufsummieren mit demselben Überlauf kommt der richtige Wert heraus. Ausdrücklich unchecked,
                // weil ein Projekt mit <CheckForOverflowUnderflow> hier sonst eine Exception würfe.
                writer.Write(unchecked((short)(scaled - previous[i % 3])));
                previous[i % 3] = scaled;
            }
            var last = 0;
            foreach (var index in model.Indices)
            {
                writer.Write(unchecked((ushort)(index - last)));
                last = index;
            }
        } // erst das Schließen des GZipStream schreibt das Ende der Datei; vorher ist output unvollständig
        return output.ToArray();
    }

    public static Model Decode(byte[] data)
    {
        using var gzip = new GZipStream(new MemoryStream(data), CompressionMode.Decompress);
        // Erst ganz entpacken (GZipStream.Read darf weniger Bytes liefern als verlangt), aber begrenzt: eine kleine
        // gzip-Datei kann sich zu Gigabytes entpacken (Zip-Bombe).
        using var raw = new MemoryStream();
        var chunk = new byte[16 * 1024];
        int got;
        while ((got = gzip.Read(chunk, 0, chunk.Length)) > 0)
        {
            if (raw.Length + got > MaxDecodedBytes) throw new InvalidDataException("Modell entpackt größer als das Format erlaubt");
            raw.Write(chunk, 0, got);
        }
        if (raw.Length < 8) throw new InvalidDataException("Modelldatei zu kurz");
        raw.Position = 0;
        using var reader = new BinaryReader(raw);

        var vertexCount = (long)reader.ReadUInt32();
        var triangleCount = (long)reader.ReadUInt32();
        // Der Kopf kommt aus der Datei: Anzahlen begrenzen und gegen die Länge prüfen.
        if (vertexCount > MaxVertices || triangleCount > MaxTriangles) throw new InvalidDataException("Modelldatei: unplausible Anzahl");
        if (raw.Length != 8 + vertexCount * 6 + triangleCount * 6) throw new InvalidDataException("Modelldatei: Länge passt nicht zum Kopf");

        var positions = new float[vertexCount * 3];
        var sum = new short[3];
        for (var i = 0; i < positions.Length; i++)
        {
            sum[i % 3] = unchecked((short)(sum[i % 3] + reader.ReadInt16()));
            positions[i] = sum[i % 3] / (float)Scale;
        }
        var indices = new int[triangleCount * 3];
        ushort running = 0;
        for (var i = 0; i < indices.Length; i++)
        {
            running = unchecked((ushort)(running + reader.ReadUInt16()));
            indices[i] = running;
            if (running >= vertexCount) throw new InvalidDataException("Modelldatei: Dreiecksindex außerhalb der Eckpunkte");
        }
        return new Model(positions, indices);
    }
}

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
 * Braucht:   .NET 8 oder neuer, sonst nichts
 * Starten:   in einem leeren Ordner `dotnet new console`, Datei als Program.cs ablegen, `dotnet run`
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 *
 * Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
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
Console.WriteLine("ok");

static void Check(bool condition)
{
    if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen");
}

/// <summary>Positions: x,y,z hintereinander. Indices: je drei pro Dreieck.</summary>
public sealed record Model(float[] Positions, int[] Indices);

public static class ModelCodec
{
    private const int Scale = 1000;

    public static byte[] Encode(Model model)
    {
        var vertexCount = model.Positions.Length / 3;
        if (vertexCount > 65536) throw new ArgumentOutOfRangeException(nameof(model), "uint16-Indizes reichen nur für 65536 Eckpunkte");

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
        // Erst ganz entpacken: GZipStream.Read darf weniger Bytes liefern als verlangt.
        using var raw = new MemoryStream();
        gzip.CopyTo(raw);
        raw.Position = 0;
        using var reader = new BinaryReader(raw);

        var vertexCount = (int)reader.ReadUInt32();
        var triangleCount = (int)reader.ReadUInt32();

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
        }
        return new Model(positions, indices);
    }
}

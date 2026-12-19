/*
 * Mesh verkleinern durch Vertex-Clustering auf einem Gitter
 * Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering legt ein
 *            Würfelgitter über das Modell und fasst alle Eckpunkte in derselben Zelle zu einem zusammen.
 *            Schnell (ein Durchlauf, O(n)), dafür ohne Rücksicht auf Details.
 * Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck) -> float[], 9 Werte je Dreieck.
 *            2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / grid.
 *            3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
 *            4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
 *            5. Als binäres STL zurückschreiben.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js (JavaScript, hier nach C# übertragen)
 * Braucht:   .NET 8 (Top-Level-Statements, BinaryPrimitives)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;
using System.Text;

float[] mesh = VertexClustering.MakeTestMesh(40, 1);        // 3200 Dreiecke, 1681 Eckpunkte, Ausdehnung 10
Mesh small = VertexClustering.Decimate(mesh, 8);            // Zellgröße 1.25
Check(small.CellSize == 1.25, "Zellgröße");
Check(small.VertexCount == 81, "9 x 9 Zellen");
Check(small.FaceCount == 128, "128 Dreiecke");
for (int f = 0; f < small.Indices.Length; f += 3)
{
    int a = small.Indices[f], b = small.Indices[f + 1], c = small.Indices[f + 2];
    Check(a != b && b != c && a != c, "kein entartetes Dreieck");
}

// Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
Check(VertexClustering.Decimate(VertexClustering.MakeTestMesh(40, 1024), 8).Indices.SequenceEqual(small.Indices), "unabhängig von der Einheit");
// Feineres Gitter -> mehr bleibt übrig.
Check(VertexClustering.Decimate(mesh, 20).VertexCount > small.VertexCount, "feiner = mehr");

// Schreiben und wieder lesen.
byte[] stl = VertexClustering.WriteBinaryStl(small, "demo");
Check(stl.Length == 84 + 128 * 50, "Dateigröße");
Check(VertexClustering.ReadBinaryStl(stl).Length == 128 * 9, "wieder gelesen");
try { VertexClustering.ReadBinaryStl(stl.AsSpan(0, stl.Length - 1)); Check(false, "muss werfen"); }
catch (FormatException) { }
Console.WriteLine($"ok: 3200 -> {small.FaceCount} Dreiecke, 1681 -> {small.VertexCount} Vertices");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

/// Indiziertes Netz: jede Ecke einmal in Positions (x,y,z hintereinander), Dreiecke als Index-Tripel.
public sealed record Mesh(float[] Positions, int[] Indices, double CellSize)
{
    public int VertexCount => Positions.Length / 3;
    public int FaceCount => Indices.Length / 3;
}

public static class VertexClustering
{
    private sealed class Cell
    {
        public double SumX, SumY, SumZ;
        public int Count;
        public int VertexIndex = -1;
    }

    /// Dem Kopf ist nicht zu trauen; verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
    public static float[] ReadBinaryStl(ReadOnlySpan<byte> data)
    {
        // BinaryPrimitives liest ausdrücklich Little-Endian, egal auf welcher Maschine. BitConverter nähme die
        // Byte-Reihenfolge der Maschine.
        long count = data.Length >= 84 ? (long)BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(80)) : -1L;
        if (data.Length != 84 + count * 50)
            throw new FormatException($"kein gültiges Binär-STL: {data.Length} Byte, Kopf meldet {count} Dreiecke");
        var corners = new float[count * 9];
        for (int t = 0; t < count; t++)
        {
            int start = 84 + t * 50 + 12;   // +12: Normale überspringen
            for (int k = 0; k < 9; k++)
                corners[t * 9 + k] = BinaryPrimitives.ReadSingleLittleEndian(data.Slice(start + k * 4));
        }
        return corners;
    }

    /// Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse.
    /// Die Zellgröße kommt aus der eigenen Ausdehnung des Netzes, darum bedeutet grid = 64 bei jedem Modell dasselbe,
    /// egal in welcher Einheit die Datei vorliegt. Vorher NICHT zentrieren oder skalieren.
    /// Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
    public static Mesh Decimate(float[] corners, double grid)
    {
        double[] lo = { double.PositiveInfinity, double.PositiveInfinity, double.PositiveInfinity };
        double[] hi = { double.NegativeInfinity, double.NegativeInfinity, double.NegativeInfinity };
        for (int i = 0; i < corners.Length; i++)
        {
            lo[i % 3] = Math.Min(lo[i % 3], corners[i]);
            hi[i % 3] = Math.Max(hi[i % 3], corners[i]);
        }
        double extent = Math.Max(hi[0] - lo[0], Math.Max(hi[1] - lo[1], hi[2] - lo[2]));
        if (!(extent > 0)) throw new ArgumentException("alle Ecken liegen auf einem Punkt (oder das Netz ist leer)");
        double cellSize = extent / grid;

        // Durchlauf 1: Ecken je Zelle aufsummieren und sich pro Ecke die Zelle merken.
        // Ein ValueTuple hat Gleichheit und Hashcode nach Inhalt und taugt direkt als Dictionary-Schlüssel.
        var cells = new Dictionary<(long, long, long), Cell>();
        var cellOfCorner = new Cell[corners.Length / 3];
        for (int c = 0; c < cellOfCorner.Length; c++)
        {
            float x = corners[c * 3], y = corners[c * 3 + 1], z = corners[c * 3 + 2];
            // Die Ecke genau am oberen Rand landet in Zelle "grid" statt "grid - 1"; im Dictionary stört das nicht.
            var key = ((long)Math.Floor((x - lo[0]) / cellSize),
                       (long)Math.Floor((y - lo[1]) / cellSize),
                       (long)Math.Floor((z - lo[2]) / cellSize));
            if (!cells.TryGetValue(key, out Cell? cell)) cells[key] = cell = new Cell();
            cell.SumX += x;
            cell.SumY += y;
            cell.SumZ += z;
            cell.Count++;
            cellOfCorner[c] = cell;
        }

        // Durchlauf 2: Dreiecke neu aufbauen. Zwei Ecken in derselben Zelle -> Dreieck entfällt (das ist die Verkleinerung).
        var vertices = new List<Cell>();
        var indices = new List<int>();
        for (int t = 0; t + 2 < cellOfCorner.Length; t += 3)
        {
            Cell a = cellOfCorner[t], b = cellOfCorner[t + 1], c = cellOfCorner[t + 2];
            if (ReferenceEquals(a, b) || ReferenceEquals(b, c) || ReferenceEquals(a, c)) continue;
            foreach (Cell cell in new[] { a, b, c })
            {
                if (cell.VertexIndex < 0)
                {
                    cell.VertexIndex = vertices.Count;
                    vertices.Add(cell);
                }
                indices.Add(cell.VertexIndex);
            }
        }
        if (indices.Count == 0) throw new ArgumentException($"grid = {grid} ist zu grob: alle Dreiecke sind zusammengefallen");

        var positions = new float[vertices.Count * 3];
        for (int v = 0; v < vertices.Count; v++)
        {
            // Stellvertreter = MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche.
            positions[v * 3] = (float)(vertices[v].SumX / vertices[v].Count);
            positions[v * 3 + 1] = (float)(vertices[v].SumY / vertices[v].Count);
            positions[v * 3 + 2] = (float)(vertices[v].SumZ / vertices[v].Count);
        }
        return new Mesh(positions, indices.ToArray(), cellSize);
    }

    /// Normale und Attribut bleiben 0 (ein neues byte[] ist genullt).
    public static byte[] WriteBinaryStl(Mesh mesh, string header)
    {
        var bytes = new byte[84 + mesh.FaceCount * 50];
        byte[] head = Encoding.ASCII.GetBytes(header);
        Array.Copy(head, bytes, Math.Min(head.Length, 80));
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(80), (uint)mesh.FaceCount);
        for (int f = 0; f < mesh.FaceCount; f++)
        {
            int start = 84 + f * 50 + 12;
            for (int c = 0; c < 3; c++)
            {
                int v = mesh.Indices[f * 3 + c] * 3;
                for (int k = 0; k < 3; k++)
                    BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(start + (c * 3 + k) * 4), mesh.Positions[v + k]);
            }
        }
        return bytes;
    }

    /// Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge.
    public static float[] MakeTestMesh(int n, float scale)
    {
        (int, int)[] offsets = { (0, 0), (1, 0), (1, 1), (0, 0), (1, 1), (0, 1) };
        var result = new List<float>(n * n * 18);
        for (int i = 0; i < n; i++)
            for (int j = 0; j < n; j++)
                foreach (var (di, dj) in offsets)
                {
                    int a = i + di, b = j + dj;
                    result.Add(a * 0.25f * scale);
                    result.Add(b * 0.25f * scale);
                    result.Add((a * 7 + b * 3) % 5 * 0.1f * scale);
                }
        return result.ToArray();
    }
}

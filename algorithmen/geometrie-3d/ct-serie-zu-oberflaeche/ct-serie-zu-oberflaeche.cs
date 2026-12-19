/*
 * CT-Volumen per Schwellwert in eine STL-Oberfläche wandeln (Kern des Verfahrens, ohne DICOM-Leser)
 * Wozu:      Ein CT ist ein Stapel Graustufenbilder, kein 3D-Modell. Alles, was dichter ist als ein Schwellwert
 *            (z. B. Knochen ab etwa 300 Hounsfield), wird zum Körper, dessen Hülle als Dreiecksnetz in ein STL geht.
 *            Diese Fassung zeigt die drei Rechenschritte auf einem Volumen im Speicher. Das Einlesen der
 *            DICOM-Dateien steht nur in der Python-Fassung (ct-serie-zu-oberflaeche.py).
 * Ablauf:    1. Volumen = Schichten gleicher Größe mit Rohwerten; Schwelle roh = (HU - Intercept) / Slope.
 *            2. Optional nur die größte zusammenhängende Struktur behalten (Flutfüllung, 6 Nachbarn), damit
 *               Tisch und Kopfstütze wegfallen.
 *            3. Marching Tetrahedra: jede Gitterzelle in 6 Tetraeder teilen, pro Tetraeder die Schnittfläche bilden.
 *            4. Binäres STL erzeugen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/dcm2stl.py (Python, hier nach C# übertragen)
 * Braucht:   .NET 8 (Top-Level-Statements, record struct)
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 *
 * Grenzen:   Nur CT (kalibrierte Skala), nicht MR. Die Dreiecke sind nicht einheitlich orientiert und tragen
 *            keine Normalen.
 */
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Linq;

const float intercept = -1024, slope = 1;
float threshold = (300 - intercept) / slope;   // einmal die Schwelle umrechnen statt jedes Voxel
float air = (-1000 - intercept) / slope;
Check(threshold == 1324, "Schwelle in Rohwerten");

Volume vol = CtSurface.MakeTestVolume();
List<Triangle> withTable = CtSurface.MarchingTetrahedra(vol, threshold);
Check(withTable.Count == 10680, $"mit Tisch: {withTable.Count}");

var (parts, kept) = CtSurface.KeepLargestComponent(vol, threshold, air);
Check(parts == 2 && kept == 1791, "zwei Strukturen, Kugel = 1791 Voxel");
List<Triangle> triangles = CtSurface.MarchingTetrahedra(vol, threshold);
Check(triangles.Count == 6336, $"ohne Tisch: {triangles.Count}");
Check(CtSurface.IsClosed(triangles) && CtSurface.IsClosed(withTable), "Fläche ist geschlossen");
Check(triangles.Max(t => Math.Max(t.A.Z, Math.Max(t.B.Z, t.C.Z))) < 17 * 1.5, "die Platte bei z = 27 mm ist weg");

Check(CtSurface.ToBinaryStl(triangles).Length == 84 + 50 * 6336, "STL-Größe");
Console.WriteLine($"ok: {triangles.Count} Dreiecke (mit Tisch {withTable.Count})");

static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

/// Slices[k][y * Width + x] = Rohwert; Zs = z-Position jeder Schicht in mm (aus der Datei, nicht aus dem Index).
public sealed record Volume(int Width, int Height, float[][] Slices, double[] Zs, double Dx, double Dy);

public readonly record struct Point(double X, double Y, double Z);
public readonly record struct Triangle(Point A, Point B, Point C);

public static class CtSurface
{
    /// Setzt alles über der Schwelle, was nicht zur größten Struktur gehört, auf airValue. Ändert das Volumen.
    /// airValue ist der Rohwert von Luft (-1000 HU), nicht irgendein sehr negativer Wert: er geht in die
    /// Interpolation ein, wenn eine Zelle eine behaltene und eine verworfene Ecke hat.
    public static (int Parts, int Kept) KeepLargestComponent(Volume vol, float threshold, float airValue)
    {
        int w = vol.Width, h = vol.Height, nz = vol.Slices.Length, plane = w * h;
        var label = new int[plane * nz];   // 0 = noch nicht besucht
        var sizes = new List<int> { 0 };
        var stack = new Stack<int>();
        int[] offsets = { -1, 1, -w, w, -plane, plane };

        for (int start = 0; start < label.Length; start++)
        {
            if (label[start] != 0 || vol.Slices[start / plane][start % plane] < threshold) continue;
            int id = sizes.Count, count = 0;
            label[start] = id;
            stack.Push(start);
            // Flutfüllung mit eigenem Stapel statt Rekursion: eine große Struktur sprengt sonst den Aufrufstapel.
            while (stack.Count > 0)
            {
                int i = stack.Pop();
                count++;
                int x = i % w, y = (i / w) % h, k = i / plane;
                bool[] allowed = { x > 0, x < w - 1, y > 0, y < h - 1, k > 0, k < nz - 1 };
                for (int d = 0; d < 6; d++)
                {
                    if (!allowed[d]) continue;
                    int n = i + offsets[d];
                    if (label[n] == 0 && vol.Slices[n / plane][n % plane] >= threshold)
                    {
                        label[n] = id;   // beim EINLEGEN markieren, sonst landet ein Voxel mehrfach im Stapel
                        stack.Push(n);
                    }
                }
            }
            sizes.Add(count);
        }
        if (sizes.Count == 1) return (0, 0);
        int best = sizes.IndexOf(sizes.Max());
        for (int i = 0; i < label.Length; i++)
            if (label[i] != 0 && label[i] != best) vol.Slices[i / plane][i % plane] = airValue;
        return (sizes.Count - 1, sizes[best]);
    }

    // Jeder Würfel wird in 6 Tetraeder zerlegt, die alle die Raumdiagonale 0-6 teilen. Warum nicht Marching Cubes:
    // dort braucht man eine Tabelle mit 256 Fällen, einige davon mehrdeutig (falsch gewählt = Löcher). Ein Tetraeder
    // hat nur drei Fälle. Weil alle Würfel dieselbe Diagonale nehmen, passen Nachbarzellen lückenlos zusammen.
    // Preis: etwa doppelt so viele Dreiecke.
    private static readonly (int X, int Y, int Z)[] CubeCorners =
        { (0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1) };
    private static readonly int[][] Tetrahedra =
    {
        new[] { 0, 1, 2, 6 }, new[] { 0, 2, 3, 6 }, new[] { 0, 3, 7, 6 },
        new[] { 0, 7, 4, 6 }, new[] { 0, 4, 5, 6 }, new[] { 0, 5, 1, 6 },
    };

    public static List<Triangle> MarchingTetrahedra(Volume vol, float threshold)
    {
        int w = vol.Width;
        var result = new List<Triangle>();
        var f = new double[8];
        var pts = new Point[8];

        // Punkt auf der Kante i -> o, an dem der Wert genau die Schwelle trifft. Immer von innen nach außen rechnen:
        // so liefert dieselbe Kante in jeder Nachbarzelle bitgleich denselben Punkt, und die Fläche bleibt dicht.
        Point Cut(int i, int o)
        {
            double t = f[i] / (f[i] - f[o]);
            Point a = pts[i], b = pts[o];
            return new Point(a.X + t * (b.X - a.X), a.Y + t * (b.Y - a.Y), a.Z + t * (b.Z - a.Z));
        }

        // Liegt eine Ecke GENAU auf der Schwelle, fallen Schnittpunkte zusammen. Dreiecke ohne Fläche weglassen.
        void Emit(Point a, Point b, Point c)
        {
            if (a == b || b == c || a == c) return;
            result.Add(new Triangle(a, b, c));
        }

        for (int k = 0; k < vol.Slices.Length - 1; k++)
            for (int y = 0; y < vol.Height - 1; y++)
                for (int x = 0; x < w - 1; x++)
                {
                    int insideCount = 0;
                    for (int c = 0; c < 8; c++)
                    {
                        var o = CubeCorners[c];
                        f[c] = vol.Slices[k + o.Z][(y + o.Y) * w + x + o.X] - threshold;   // >= 0 heißt "drin"
                        if (f[c] >= 0) insideCount++;
                    }
                    if (insideCount == 0 || insideCount == 8) continue;   // keine Fläche in dieser Zelle (der Normalfall)
                    for (int c = 0; c < 8; c++)
                    {
                        var o = CubeCorners[c];
                        pts[c] = new Point((x + o.X) * vol.Dx, (y + o.Y) * vol.Dy, vol.Zs[k + o.Z]);
                    }
                    foreach (int[] tet in Tetrahedra)
                    {
                        int[] inside = tet.Where(i => f[i] >= 0).ToArray();
                        int[] outside = tet.Where(i => f[i] < 0).ToArray();
                        if (inside.Length == 1)
                        {
                            Emit(Cut(inside[0], outside[0]), Cut(inside[0], outside[1]), Cut(inside[0], outside[2]));
                        }
                        else if (inside.Length == 3)
                        {
                            Emit(Cut(inside[0], outside[0]), Cut(inside[1], outside[0]), Cut(inside[2], outside[0]));
                        }
                        else if (inside.Length == 2)   // zwei drin, zwei draußen: Viereck aus zwei Dreiecken
                        {
                            Point q0 = Cut(inside[0], outside[0]), q1 = Cut(inside[0], outside[1]);
                            Point q2 = Cut(inside[1], outside[1]), q3 = Cut(inside[1], outside[0]);
                            Emit(q0, q1, q2);
                            Emit(q0, q2, q3);
                        }
                    }
                }
        return result;
    }

    /// Normale und Attribut bleiben 0. BinaryPrimitives schreibt ausdrücklich Little-Endian.
    public static byte[] ToBinaryStl(List<Triangle> triangles)
    {
        var bytes = new byte[84 + triangles.Count * 50];
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(80), (uint)triangles.Count);
        int p = 84;
        foreach (Triangle t in triangles)
        {
            p += 12;
            foreach (Point v in new[] { t.A, t.B, t.C })
            {
                BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(p), (float)v.X);
                BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(p + 4), (float)v.Y);
                BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(p + 8), (float)v.Z);
                p += 12;
            }
            p += 2;
        }
        return bytes;
    }

    /// Künstlicher "Patient": eine Kugel (Knochen) und darüber eine getrennte Platte (Tisch). Rohwerte wie bei
    /// einem CT mit Intercept -1024: roh = HU + 1024.
    public static Volume MakeTestVolume()
    {
        const int width = 24, height = 24, depth = 20;
        var slices = new float[depth][];
        var zs = new double[depth];
        for (int k = 0; k < depth; k++)
        {
            zs[k] = k * 1.5;
            slices[k] = new float[width * height];
            for (int y = 0; y < height; y++)
                for (int x = 0; x < width; x++)
                {
                    int d2 = (x - 12) * (x - 12) + (y - 12) * (y - 12) + (k - 9) * (k - 9);
                    bool table = k == 18 && x >= 4 && x <= 19 && y >= 4 && y <= 19;
                    slices[k][y * width + x] = table ? 1500 : Math.Max(0, 2000 - 12 * d2);
                }
        }
        return new Volume(width, height, slices, zs, 1, 1);
    }

    /// Geschlossene Fläche: jede Kante gehört zu einer geraden Zahl von Dreiecken (normalerweise genau zwei).
    public static bool IsClosed(List<Triangle> triangles)
    {
        var edges = new Dictionary<(Point, Point), int>();
        foreach (Triangle t in triangles)
        {
            Point[] p = { t.A, t.B, t.C };
            for (int i = 0; i < 3; i++)
            {
                Point a = p[i], b = p[(i + 1) % 3];
                // Kante ohne Richtung: die beiden Enden in eine feste Reihenfolge bringen.
                var key = (a.X, a.Y, a.Z).CompareTo((b.X, b.Y, b.Z)) <= 0 ? (a, b) : (b, a);
                edges[key] = edges.GetValueOrDefault(key) + 1;
            }
        }
        return edges.Values.All(n => n % 2 == 0);
    }
}

/*
 * STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln
 *
 * Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
 *            sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
 *            Mesh: jede Ecke einmal (Vertices), Dreiecke als Indizes darauf (Faces).
 * Ablauf:    1. Datei als byte[] lesen (File.ReadAllBytes, nicht als Text).
 *            2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
 *            3. Dreiecke lesen, Normalen überspringen.
 *            4. Bounding-Box bestimmen, zentrieren, einheitlich skalieren, optional z spiegeln.
 *            5. Ecken auf ein Raster runden und über ein Dictionary auf Indizes abbilden.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js, dort JavaScript (Node)
 * Braucht:   .NET 8 (Konsolenprojekt, Datei als Program.cs)
 * Starten:   dotnet new console -o demo && cp stl-lesen-und-vertices-verschweissen.cs demo/Program.cs && dotnet run --project demo
 * Geprüft:   nein, kein dotnet in der Prüfumgebung
 */
using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

public readonly record struct Vec3(double X, double Y, double Z)
{
    public double this[int axis] => axis switch { 0 => X, 1 => Y, _ => Z };
}

public sealed record Mesh(List<Vec3> Vertices, List<(int A, int B, int C)> Faces);

public static class StlWelder
{
    public const int HeaderBytes = 84;    // 80 Byte Freitext + uint32 Dreieckszahl
    public const int TriangleBytes = 50;  // 12 Floats (Normale + 3 Ecken) + 2 Byte Attribut

    /// <summary>Liefert je Dreieck seine drei Ecken.</summary>
    public static List<Vec3[]> Parse(ReadOnlySpan<byte> data)
    {
        // Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
        // melden eine falsche Dreieckszahl. Verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
        // BinaryPrimitives liest ausdrücklich Little-Endian; BitConverter hinge von der Maschine ab.
        long count = data.Length >= HeaderBytes ? BinaryPrimitives.ReadUInt32LittleEndian(data[80..]) : 0;
        var triangles = new List<Vec3[]>();

        if (data.Length >= HeaderBytes && data.Length == HeaderBytes + count * TriangleBytes)
        {
            for (int i = 0; i < count; i++)
            {
                int p = HeaderBytes + i * TriangleBytes + 12; // +12: Normale überspringen
                var corners = new Vec3[3];
                for (int c = 0; c < 3; c++)
                {
                    ReadOnlySpan<byte> at = data[(p + c * 12)..];
                    corners[c] = new Vec3(
                        BinaryPrimitives.ReadSingleLittleEndian(at),
                        BinaryPrimitives.ReadSingleLittleEndian(at[4..]),
                        BinaryPrimitives.ReadSingleLittleEndian(at[8..]));
                }
                triangles.Add(corners);
            }
        }
        else
        {
            string text = Encoding.UTF8.GetString(data);
            // Lieber abbrechen als still Müll liefern.
            if (!text[..Math.Min(text.Length, 4096)].Contains("facet", StringComparison.Ordinal))
                throw new FormatException($"weder binäres noch ASCII-STL ({data.Length} Byte)");
            // Alle "vertex x y z"-Zeilen sammeln und in Dreierpakete schneiden.
            var corners = new List<Vec3>();
            foreach (string line in text.Split('\n'))
            {
                string[] parts = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length >= 4 && parts[0] == "vertex")
                {
                    // InvariantCulture: mit deutscher Systemsprache würde "1.5" sonst als 15 gelesen.
                    corners.Add(new Vec3(
                        double.Parse(parts[1], CultureInfo.InvariantCulture),
                        double.Parse(parts[2], CultureInfo.InvariantCulture),
                        double.Parse(parts[3], CultureInfo.InvariantCulture)));
                }
            }
            for (int i = 0; i + 2 < corners.Count; i += 3)
                triangles.Add(new[] { corners[i], corners[i + 1], corners[i + 2] });
        }
        if (triangles.Count == 0) throw new FormatException("keine Dreiecke enthalten");
        return triangles;
    }

    /// <param name="size">halbe Ausdehnung des Ergebnisses: 1.2 heißt, das Modell reicht von -1.2 bis +1.2</param>
    /// <param name="flipZ">z spiegeln, falls Exportprogramm und Renderer die Tiefe verschieden herum zählen</param>
    /// <param name="steps">Rasterschritte pro Einheit; 1000 = auf drei Nachkommastellen runden</param>
    public static Mesh Weld(List<Vec3[]> triangles, double size = 1.2, bool flipZ = true, int steps = 1000)
    {
        var mid = new double[3];
        double maxHalf = 0;
        for (int k = 0; k < 3; k++)
        {
            double lo = triangles.Min(t => t.Min(c => c[k]));
            double hi = triangles.Max(t => t.Max(c => c[k]));
            mid[k] = (lo + hi) / 2;
            maxHalf = Math.Max(maxHalf, (hi - lo) / 2);
        }
        // Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
        double scale = maxHalf > 0 ? size / maxHalf : 1;
        double[] sign = { 1, 1, flipZ ? -1 : 1 };

        // Schlüssel sind die ganzzahligen Rasterkoordinaten als Tupel (Wertvergleich eingebaut).
        // Damit entfällt jeder Float-Vergleich mit Toleranz: zwei Ecken sind genau dann gleich,
        // wenn sie im selben Rasterpunkt landen.
        var mesh = new Mesh(new List<Vec3>(), new List<(int, int, int)>());
        var indexByPoint = new Dictionary<(long, long, long), int>();

        int IndexOf(Vec3 corner)
        {
            // MidpointRounding.AwayFromZero: Math.Round rundet sonst .5 zur geraden Zahl.
            long Grid(int k) => (long)Math.Round((corner[k] - mid[k]) * scale * sign[k] * steps, MidpointRounding.AwayFromZero);
            var key = (Grid(0), Grid(1), Grid(2));
            if (!indexByPoint.TryGetValue(key, out int index))
            {
                index = mesh.Vertices.Count;
                indexByPoint[key] = index;
                mesh.Vertices.Add(new Vec3(key.Item1 / (double)steps, key.Item2 / (double)steps, key.Item3 / (double)steps));
            }
            return index;
        }

        foreach (Vec3[] t in triangles) mesh.Faces.Add((IndexOf(t[0]), IndexOf(t[1]), IndexOf(t[2])));
        return mesh;
    }
}

public static class Program
{
    private static void Check(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Prüfung fehlgeschlagen: " + message);
    }

    public static void Main()
    {
        // Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
        Vec3 v0 = new(0, 0, 0), v1 = new(2, 0, 0), v2 = new(0, 2, 0), v3 = new(0, 0, 4);
        Vec3[][] tetra = { new[] { v0, v2, v1 }, new[] { v0, v1, v3 }, new[] { v1, v2, v3 }, new[] { v0, v3, v2 } };

        var binary = new byte[StlWelder.HeaderBytes + tetra.Length * StlWelder.TriangleBytes];
        Encoding.ASCII.GetBytes("solid sieht aus wie ASCII, ist aber binaer").CopyTo(binary, 0); // der Header lügt
        BinaryPrimitives.WriteUInt32LittleEndian(binary.AsSpan(80), (uint)tetra.Length);
        var ascii = new StringBuilder("solid demo\n");
        for (int i = 0; i < tetra.Length; i++)
        {
            ascii.Append("facet normal 0 0 0\nouter loop\n");
            for (int c = 0; c < 3; c++)
            {
                for (int k = 0; k < 3; k++)
                {
                    int offset = StlWelder.HeaderBytes + i * StlWelder.TriangleBytes + 12 + (c * 3 + k) * 4;
                    BinaryPrimitives.WriteSingleLittleEndian(binary.AsSpan(offset), (float)tetra[i][c][k]);
                }
                Vec3 p = tetra[i][c];
                ascii.Append(CultureInfo.InvariantCulture, $"vertex {p.X} {p.Y} {p.Z}\n");
            }
            ascii.Append("endloop\nendfacet\n");
        }
        ascii.Append("endsolid demo\n");

        foreach (byte[] data in new[] { binary, Encoding.UTF8.GetBytes(ascii.ToString()) })
        {
            List<Vec3[]> triangles = StlWelder.Parse(data);
            Check(triangles.Count == 4, "vier Dreiecke gelesen");
            Mesh mesh = StlWelder.Weld(triangles);
            Check(mesh.Vertices.Count == 4, "12 rohe Ecken werden zu 4");
            Check(mesh.Faces.SequenceEqual(new[] { (0, 1, 2), (0, 2, 3), (2, 1, 3), (0, 3, 1) }), "Flächen");
            // Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
            Check(mesh.Vertices[0] == new Vec3(-0.6, -0.6, 1.2), "zentriert, skaliert, gespiegelt");
        }

        bool rejected = false;
        try
        {
            StlWelder.Parse(binary.AsSpan(0, 100)); // abgeschnittene Datei
        }
        catch (FormatException)
        {
            rejected = true;
        }
        Check(rejected, "kaputte Datei wird abgelehnt");
        Console.WriteLine("ok");
    }
}

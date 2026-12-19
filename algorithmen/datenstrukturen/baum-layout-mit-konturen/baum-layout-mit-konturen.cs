/*
 * Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)
 * (C#-Fassung)
 *
 * Wozu:      Ein Baum (Verlauf, Organigramm, Abhängigkeiten) soll als Grafik möglichst schmal werden, ohne
 *            dass sich Knoten oder Beschriftungen überlappen. Eine Zeile je Ebene, x aus der Breite der
 *            Teilbäume. Textbreite geschätzt (Monospace), also ohne Grafik-Bibliothek, z. B. für SVG-Export.
 * Ablauf:    1. Jeder Teilbaum kennt je Zeile, wie weit er links und rechts von seiner Wurzel reicht (Kontur).
 *            2. Kinder von links nach rechts so weit links setzen, wie JEDE gemeinsame Zeile erlaubt.
 *            3. Elternknoten mittig über erstes und letztes Kind, alles darauf verschieben.
 *            4. Eigenen Knoten samt Beschriftung in seine Zeile der Kontur eintragen.
 *            5. Zweiter Durchlauf: relative x zu absoluten Koordinaten, y = Tiefe * Zeilenhöhe.
 * Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/layout-desktop.ts (TypeScript, hier nach C# übertragen)
 * Braucht:   .NET 6 oder neuer, keine Pakete
 * Starten:   in einem Konsolenprojekt (dotnet new console) als Program.cs ablegen, dann dotnet run
 * Geprüft:   nein, kein .NET auf der Prüfmaschine; nur gelesen (am 2026-12-02). Erwartete Ausgabe wie die
 *            anderen Fassungen, vorletzte Zeile: nodes=12 width=436.4
 *
 * Warum Konturen statt "Breite des Teilbaums": Mit nur einer Breite je Teilbaum reserviert eine lange
 * Beschriftung oben ihren Platz auch in allen Zeilen darunter. Mit Konturen dürfen sich Teilbäume
 * ineinanderschieben, solange sich keine Zeile überschneidet.
 */
#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

// Klassen statt records: die Knoten werden über ihre Identität als Schlüssel benutzt (records vergleichen
// nach Inhalt, zwei Blätter "x" wären sonst derselbe Schlüssel).
public sealed class TreeNode
{
    public string Label { get; }
    public List<TreeNode> Children { get; }
    public TreeNode(string label, params TreeNode[] children) { Label = label; Children = children.ToList(); }
}

/// <param name="LabelX">Beginn der Beschriftung</param>
public sealed record Placed(TreeNode Node, double X, double Y, int Depth, double LabelX, double LabelW, Placed? Parent);

/// <param name="Row">Abstand der Ebenen</param>
/// <param name="Radius">halbe Knotenbreite</param>
/// <param name="Gap">Knoten → Beschriftung</param>
/// <param name="Air">nach der Beschriftung, bevor in der Zeile etwas anderes kommt</param>
/// <param name="CharWidth">Breite je Zeichen in em (Monospace: 0.6 ist für viele Schriften richtig)</param>
/// <param name="Side">Rand links/rechts</param>
public sealed record LayoutOptions(double Row = 60, double Radius = 6, double Gap = 6, double Air = 10,
    double FontSize = 12, double CharWidth = 0.6, double Side = 16);

public sealed record Layout(List<Placed> Nodes, double Width, double Height);

public static class ContourTreeLayout
{
    // Geschätzte Textbreite. Mit einer Monospace-Schrift stimmt das exakt; mit Proportionalschrift die Breite
    // lieber messen und hier hineingeben.
    static double TextWidth(string s, LayoutOptions o) => new StringInfo(s).LengthInTextElements * o.FontSize * o.CharWidth;

    /// <summary>Zeile → (links, rechts) relativ zur Wurzel des Teilbaums.</summary>
    static void Add(SortedDictionary<int, (double L, double R)> c, int row, double l, double r) =>
        c[row] = c.TryGetValue(row, out var e) ? (Math.Min(e.L, l), Math.Max(e.R, r)) : (l, r);

    public static Layout LayoutTree(TreeNode root, LayoutOptions o)
    {
        // x relativ zur Wurzel des gerade berechneten Teilbaums (TreeNode ist eine Klasse: Schlüssel = Identität)
        var xs = new Dictionary<TreeNode, double>();

        // Durchlauf 1: Kontur und relative x je Teilbaum.
        (SortedDictionary<int, (double L, double R)> Contour, List<TreeNode> Members) Visit(TreeNode t, int depth)
        {
            var contour = new SortedDictionary<int, (double L, double R)>();
            var members = new List<TreeNode> { t };
            if (t.Children.Count > 0)
            {
                var subs = t.Children.Select(c => Visit(c, depth + 1)).ToList();
                var offs = new List<double>();
                for (int i = 0; i < subs.Count; i++)
                {
                    double off = i > 0 ? offs[i - 1] : 0; // nie links vom vorigen Geschwister (Reihenfolge bleibt)
                    if (i > 0)
                        foreach (var (row, lr) in subs[i].Contour)
                            if (contour.TryGetValue(row, out var e)) off = Math.Max(off, e.R - lr.L);
                    offs.Add(off);
                    foreach (var (row, lr) in subs[i].Contour) Add(contour, row, lr.L + off, lr.R + off);
                }
                // Elternknoten mittig über erstem und letztem Kind: alles um mid nach links schieben.
                double mid = (offs[0] + offs[^1]) / 2;
                foreach (int row in contour.Keys.ToList()) contour[row] = (contour[row].L - mid, contour[row].R - mid);
                for (int i = 0; i < subs.Count; i++)
                    foreach (var n in subs[i].Members)
                    {
                        xs[n] += offs[i] - mid;
                        members.Add(n);
                    }
            }
            xs[t] = 0;
            // Der Knoten selbst: links sein Radius, rechts Radius + Abstand + Beschriftung + Luft.
            Add(contour, depth, -o.Radius - 2, o.Radius + o.Gap + TextWidth(t.Label, o) + o.Air);
            return (contour, members);
        }
        var rootContour = Visit(root, 0).Contour;
        double left = rootContour.Values.Min(e => e.L);
        double right = rootContour.Values.Max(e => e.R);
        double rootX = o.Side - left;

        // Durchlauf 2: absolute Lage.
        var nodes = new List<Placed>();
        void Place(TreeNode t, int depth, Placed? parent)
        {
            double x = rootX + xs[t];
            var p = new Placed(t, x, o.Side + depth * o.Row, depth, x + o.Radius + o.Gap, TextWidth(t.Label, o), parent);
            nodes.Add(p);
            foreach (var c in t.Children) Place(c, depth + 1, p);
        }
        Place(root, 0, null);
        return new Layout(nodes, right - left + 2 * o.Side, 2 * o.Side + nodes.Max(n => n.Depth) * o.Row);
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void Check(bool condition, string what)
    {
        if (!condition) throw new Exception($"Prüfung fehlgeschlagen: {what}");
    }

    static int JsRound(double x) => (int)Math.Floor(x + 0.5); // wie Math.round in JS (Math.Round rundet halb auf gerade)

    public static void Main()
    {
        static TreeNode N(string label, params TreeNode[] children) => new(label, children);
        var tree = N("Start",
            N("Grundlagen mit langer Beschriftung", N("A"), N("B")),
            N("Mitte", N("Teil 1", N("x"), N("y"), N("z")), N("Teil 2")),
            N("Ende", N("fertig")));

        // Eine Zelle der ASCII-Ausgabe = 1 Zeichen = fontSize * charWidth Einheiten. Mit radius 0 und gap/air als
        // Vielfache davon ist die Grafik zeichengenau.
        const double CW = 12 * 0.6;
        var layout = LayoutTree(tree, new LayoutOptions(Radius: 0, Gap: CW, Air: CW, Side: CW, Row: 1));
        var nodes = layout.Nodes;
        int cols = JsRound(layout.Width / CW);
        var lines = Enumerable.Range(0, 4).Select(_ => Enumerable.Repeat(' ', cols).ToArray()).ToArray();
        foreach (var p in nodes)
        {
            var line = lines[p.Depth];
            line[JsRound(p.X / CW)] = 'o';
            int start = JsRound(p.LabelX / CW);
            for (int k = 0; k < p.Node.Label.Length; k++) line[start + k] = p.Node.Label[k];
        }
        foreach (var l in lines) Console.WriteLine(new string(l).TrimEnd());

        // Keine Überlappung in einer Zeile: [Knoten .. Ende der Beschriftung] der Reihe nach.
        for (int d = 0; d < 4; d++)
        {
            var row = nodes.Where(p => p.Depth == d).OrderBy(p => p.X).ToList();
            for (int i = 1; i < row.Count; i++)
                Check(row[i].X >= row[i - 1].LabelX + row[i - 1].LabelW, $"Zeile {d} ohne Überlappung");
        }
        // Eltern mittig über erstem und letztem Kind.
        foreach (var p in nodes)
        {
            var kids = nodes.Where(c => ReferenceEquals(c.Parent, p)).ToList();
            if (kids.Count > 0) Check(Math.Abs(p.X - (kids[0].X + kids[^1].X) / 2) < 1e-9, $"{p.Node.Label} mittig");
        }
        // Dicht: "Mitte" rückt unter die lange Beschriftung von "Grundlagen …" (deren Zeile ist eine andere),
        // ist also links von deren Ende.
        var g = nodes.First(p => p.Node.Label.StartsWith("Grundlagen", StringComparison.Ordinal));
        var m = nodes.First(p => p.Node.Label == "Mitte");
        Check(m.X > g.LabelX + g.LabelW, "Geschwister in derselben Zeile: hinter der Beschriftung");
        var a = nodes.First(p => p.Node.Label == "Teil 1");
        Check(a.X < g.LabelX + g.LabelW, "eine Ebene tiefer darf es unter die lange Beschriftung rücken");
        Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "nodes={0} width={1:F1}", nodes.Count, layout.Width));
        Console.WriteLine("ok");
    }
}

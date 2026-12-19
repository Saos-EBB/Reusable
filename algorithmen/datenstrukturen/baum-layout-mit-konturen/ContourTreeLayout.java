/*
 * Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)
 * (Java-Fassung)
 *
 * Wozu:      Ein Baum (Verlauf, Organigramm, Abhängigkeiten) soll als Grafik möglichst schmal werden, ohne
 *            dass sich Knoten oder Beschriftungen überlappen. Eine Zeile je Ebene, x aus der Breite der
 *            Teilbäume. Textbreite geschätzt (Monospace), also ohne Grafik-Bibliothek, z. B. für SVG-Export.
 * Ablauf:    1. Jeder Teilbaum kennt je Zeile, wie weit er links und rechts von seiner Wurzel reicht (Kontur).
 *            2. Kinder von links nach rechts so weit links setzen, wie JEDE gemeinsame Zeile erlaubt.
 *            3. Elternknoten mittig über erstes und letztes Kind, alles darauf verschieben.
 *            4. Eigenen Knoten samt Beschriftung in seine Zeile der Kontur eintragen.
 *            5. Zweiter Durchlauf: relative x zu absoluten Koordinaten, y = Tiefe * Zeilenhöhe.
 * Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/layout-desktop.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 25)
 * Starten:   java ContourTreeLayout.java
 * Geprüft:   ja, am 2026-12-02 mit java ContourTreeLayout.java (OpenJDK 25); Ausgabe zeichengleich mit der
 *            TypeScript- und Python-Fassung
 *
 * Warum Konturen statt "Breite des Teilbaums": Mit nur einer Breite je Teilbaum reserviert eine lange
 * Beschriftung oben ihren Platz auch in allen Zeilen darunter. Mit Konturen dürfen sich Teilbäume
 * ineinanderschieben, solange sich keine Zeile überschneidet.
 */
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

public class ContourTreeLayout {

    record TreeNode(String label, List<TreeNode> children) {}

    /** labelX: Beginn der Beschriftung. */
    record Placed(TreeNode node, double x, double y, int depth, double labelX, double labelW, Placed parent) {}

    /** row: Abstand der Ebenen; radius: halbe Knotenbreite; gap: Knoten → Beschriftung; air: nach der
     *  Beschriftung; charWidth: Breite je Zeichen in em (Monospace: 0.6); side: Rand links/rechts. */
    record LayoutOptions(double row, double radius, double gap, double air, double fontSize, double charWidth, double side) {
        static final LayoutOptions DEFAULTS = new LayoutOptions(60, 6, 6, 10, 12, 0.6, 16);
    }

    record Layout(List<Placed> nodes, double width, double height) {}

    // Geschätzte Textbreite. Mit einer Monospace-Schrift stimmt das exakt; mit Proportionalschrift die Breite
    // lieber messen und hier hineingeben. Codepunkte zählen, nicht UTF-16-Einheiten.
    static double textWidth(String s, LayoutOptions o) { return s.codePointCount(0, s.length()) * o.fontSize() * o.charWidth(); }

    /** Zeile → [links, rechts] relativ zur Wurzel des Teilbaums. */
    static void add(Map<Integer, double[]> c, int row, double l, double r) {
        double[] e = c.get(row);
        c.put(row, e != null ? new double[] {Math.min(e[0], l), Math.max(e[1], r)} : new double[] {l, r});
    }

    record Sub(Map<Integer, double[]> contour, List<TreeNode> members) {}

    static Layout layoutTree(TreeNode root, LayoutOptions o) {
        Map<TreeNode, Double> xs = new IdentityHashMap<>(); // x relativ zur Wurzel des gerade berechneten Teilbaums

        // Durchlauf 1: Kontur und relative x je Teilbaum.
        class Visitor {
            Sub visit(TreeNode t, int depth) {
                Map<Integer, double[]> contour = new TreeMap<>();
                List<TreeNode> members = new ArrayList<>(List.of(t));
                if (!t.children().isEmpty()) {
                    List<Sub> subs = new ArrayList<>();
                    for (TreeNode c : t.children()) subs.add(visit(c, depth + 1));
                    double[] offs = new double[subs.size()];
                    for (int i = 0; i < subs.size(); i++) {
                        double off = i > 0 ? offs[i - 1] : 0; // nie links vom vorigen Geschwister (Reihenfolge bleibt)
                        if (i > 0) for (var en : subs.get(i).contour().entrySet()) {
                            double[] e = contour.get(en.getKey());
                            if (e != null) off = Math.max(off, e[1] - en.getValue()[0]);
                        }
                        offs[i] = off;
                        for (var en : subs.get(i).contour().entrySet())
                            add(contour, en.getKey(), en.getValue()[0] + off, en.getValue()[1] + off);
                    }
                    // Elternknoten mittig über erstem und letztem Kind: alles um mid nach links schieben.
                    double mid = (offs[0] + offs[offs.length - 1]) / 2;
                    for (double[] lr : contour.values()) { lr[0] -= mid; lr[1] -= mid; }
                    for (int i = 0; i < subs.size(); i++) for (TreeNode n : subs.get(i).members()) {
                        xs.put(n, xs.get(n) + offs[i] - mid);
                        members.add(n);
                    }
                }
                xs.put(t, 0.0);
                // Der Knoten selbst: links sein Radius, rechts Radius + Abstand + Beschriftung + Luft.
                add(contour, depth, -o.radius() - 2, o.radius() + o.gap() + textWidth(t.label(), o) + o.air());
                return new Sub(contour, members);
            }
        }
        Map<Integer, double[]> contour = new Visitor().visit(root, 0).contour();
        double left = contour.values().stream().mapToDouble(e -> e[0]).min().orElseThrow();
        double right = contour.values().stream().mapToDouble(e -> e[1]).max().orElseThrow();
        double rootX = o.side() - left;

        // Durchlauf 2: absolute Lage.
        List<Placed> nodes = new ArrayList<>();
        class Placer {
            void place(TreeNode t, int depth, Placed parent) {
                double x = rootX + xs.get(t);
                Placed p = new Placed(t, x, o.side() + depth * o.row(), depth, x + o.radius() + o.gap(), textWidth(t.label(), o), parent);
                nodes.add(p);
                for (TreeNode c : t.children()) place(c, depth + 1, p);
            }
        }
        new Placer().place(root, 0, null);
        int maxDepth = nodes.stream().mapToInt(Placed::depth).max().orElse(0);
        return new Layout(nodes, right - left + 2 * o.side(), 2 * o.side() + maxDepth * o.row());
    }

    // --- Demo und Prüfungen ----------------------------------------------------------------------------
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }

    static TreeNode n(String label, TreeNode... children) { return new TreeNode(label, List.of(children)); }

    static long jsRound(double x) { return (long) Math.floor(x + 0.5); } // wie Math.round in JS

    public static void main(String[] args) {
        TreeNode tree = n("Start",
                n("Grundlagen mit langer Beschriftung", n("A"), n("B")),
                n("Mitte", n("Teil 1", n("x"), n("y"), n("z")), n("Teil 2")),
                n("Ende", n("fertig")));

        // Eine Zelle der ASCII-Ausgabe = 1 Zeichen = fontSize * charWidth Einheiten. Mit radius 0 und gap/air als
        // Vielfache davon ist die Grafik zeichengenau.
        double CW = 12 * 0.6;
        LayoutOptions d0 = LayoutOptions.DEFAULTS;
        Layout layout = layoutTree(tree, new LayoutOptions(1, 0, CW, CW, d0.fontSize(), d0.charWidth(), CW));
        List<Placed> nodes = layout.nodes();
        int cols = (int) jsRound(layout.width() / CW);
        char[][] lines = new char[4][cols];
        for (char[] l : lines) Arrays.fill(l, ' ');
        for (Placed p : nodes) {
            char[] line = lines[p.depth()];
            line[(int) jsRound(p.x() / CW)] = 'o';
            int start = (int) jsRound(p.labelX() / CW);
            for (int k = 0; k < p.node().label().length(); k++) line[start + k] = p.node().label().charAt(k);
        }
        for (char[] l : lines) System.out.println(new String(l).stripTrailing());

        // Keine Überlappung in einer Zeile: [Knoten .. Ende der Beschriftung] der Reihe nach.
        for (int d = 0; d < 4; d++) {
            final int depth = d;
            List<Placed> row = nodes.stream().filter(p -> p.depth() == depth).sorted(Comparator.comparingDouble(Placed::x)).toList();
            for (int i = 1; i < row.size(); i++)
                check(row.get(i).x() >= row.get(i - 1).labelX() + row.get(i - 1).labelW(), "Zeile " + d + " ohne Überlappung");
        }
        // Eltern mittig über erstem und letztem Kind.
        for (Placed p : nodes) {
            List<Placed> kids = nodes.stream().filter(c -> c.parent() == p).toList();
            if (!kids.isEmpty())
                check(Math.abs(p.x() - (kids.get(0).x() + kids.get(kids.size() - 1).x()) / 2) < 1e-9, p.node().label() + " mittig");
        }
        // Dicht: "Mitte" rückt unter die lange Beschriftung von "Grundlagen …" (deren Zeile ist eine andere),
        // ist also links von deren Ende.
        Placed g = nodes.stream().filter(p -> p.node().label().startsWith("Grundlagen")).findFirst().orElseThrow();
        Placed m = nodes.stream().filter(p -> p.node().label().equals("Mitte")).findFirst().orElseThrow();
        check(m.x() > g.labelX() + g.labelW(), "Geschwister in derselben Zeile: hinter der Beschriftung");
        Placed a = nodes.stream().filter(p -> p.node().label().equals("Teil 1")).findFirst().orElseThrow();
        check(a.x() < g.labelX() + g.labelW(), "eine Ebene tiefer darf es unter die lange Beschriftung rücken");
        System.out.println(String.format(Locale.ROOT, "nodes=%d width=%.1f", nodes.size(), layout.width()));
        System.out.println("ok");
    }
}

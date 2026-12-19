"""
Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)
Wozu:      Ein Baum (Verlauf, Organigramm, Abhängigkeiten) soll als Grafik möglichst schmal werden, ohne
           dass sich Knoten oder Beschriftungen überlappen. Eine Zeile je Ebene, x aus der Breite der
           Teilbäume. Textbreite geschätzt (Monospace), also ohne Grafik-Bibliothek, z. B. für SVG-Export.
Ablauf:    1. Jeder Teilbaum kennt je Zeile, wie weit er links und rechts von seiner Wurzel reicht (Kontur).
           2. Kinder von links nach rechts so weit links setzen, wie JEDE gemeinsame Zeile erlaubt.
           3. Elternknoten mittig über erstes und letztes Kind, alles darauf verschieben.
           4. Eigenen Knoten samt Beschriftung in seine Zeile der Kontur eintragen.
           5. Zweiter Durchlauf: relative x zu absoluten Koordinaten, y = Tiefe * Zeilenhöhe.
Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/layout-desktop.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (Python 3.11+)
Starten:   python3 baum-layout-mit-konturen.py
Geprüft:   ja, am 2026-12-02 mit python3 baum-layout-mit-konturen.py (Python 3.14); Ausgabe gleich der
           TypeScript-Fassung
"""
from dataclasses import dataclass, field


@dataclass
class TreeNode:
    label: str
    children: list["TreeNode"] = field(default_factory=list)


@dataclass
class Placed:
    node: TreeNode
    x: float
    y: float
    depth: int
    label_x: float
    label_w: float
    parent: "Placed | None"


DEFAULTS = dict(row=60, radius=6, gap=6, air=10, font_size=12, char_width=0.6, side=16)


def layout_tree(root: TreeNode, **options):
    o = {**DEFAULTS, **options}
    text_width = lambda s: len(s) * o["font_size"] * o["char_width"]
    xs: dict[int, float] = {}  # id(Knoten) → x relativ zur Wurzel des gerade berechneten Teilbaums

    def add(c: dict, row: int, l: float, r: float) -> None:
        e = c.get(row)
        c[row] = (min(e[0], l), max(e[1], r)) if e else (l, r)

    def visit(t: TreeNode, depth: int):
        contour: dict[int, tuple[float, float]] = {}
        members = [t]
        if t.children:
            subs = [visit(c, depth + 1) for c in t.children]
            offs: list[float] = []
            for i, (sub_contour, _) in enumerate(subs):
                off = offs[i - 1] if i else 0
                if i:
                    for row, (l, _r) in sub_contour.items():
                        if row in contour:
                            off = max(off, contour[row][1] - l)
                offs.append(off)
                for row, (l, r) in sub_contour.items():
                    add(contour, row, l + off, r + off)
            mid = (offs[0] + offs[-1]) / 2
            contour = {row: (l - mid, r - mid) for row, (l, r) in contour.items()}
            for i, (_, sub_members) in enumerate(subs):
                for n in sub_members:
                    xs[id(n)] += offs[i] - mid
                members += sub_members
        xs[id(t)] = 0
        add(contour, depth, -o["radius"] - 2, o["radius"] + o["gap"] + text_width(t.label) + o["air"])
        return contour, members

    contour, _ = visit(root, 0)
    left = min(e[0] for e in contour.values())
    right = max(e[1] for e in contour.values())
    root_x = o["side"] - left

    nodes: list[Placed] = []

    def place(t: TreeNode, depth: int, parent: "Placed | None") -> None:
        x = root_x + xs[id(t)]
        p = Placed(t, x, o["side"] + depth * o["row"], depth, parent=parent,
                   label_x=x + o["radius"] + o["gap"], label_w=text_width(t.label))
        nodes.append(p)
        for c in t.children:
            place(c, depth + 1, p)

    place(root, 0, None)
    return nodes, right - left + 2 * o["side"]


def check(condition: bool, what: str) -> None:
    if not condition:
        raise AssertionError(f"Prüfung fehlgeschlagen: {what}")


if __name__ == "__main__":
    n = lambda label, *children: TreeNode(label, list(children))
    tree = n("Start",
             n("Grundlagen mit langer Beschriftung", n("A"), n("B")),
             n("Mitte", n("Teil 1", n("x"), n("y"), n("z")), n("Teil 2")),
             n("Ende", n("fertig")))

    CW = 12 * 0.6
    nodes, width = layout_tree(tree, radius=0, gap=CW, air=CW, side=CW, row=1)
    cols = round(width / CW)
    lines = [[" "] * cols for _ in range(4)]
    for p in nodes:
        line = lines[p.depth]
        line[round(p.x / CW)] = "o"
        for k, ch in enumerate(p.node.label):
            line[round(p.label_x / CW) + k] = ch
    for line in lines:
        print("".join(line).rstrip())

    for d in range(4):
        row = sorted((p for p in nodes if p.depth == d), key=lambda p: p.x)
        for a, b in zip(row, row[1:]):
            check(b.x >= a.label_x + a.label_w, f"Zeile {d} ohne Überlappung")
    for p in nodes:
        kids = [c for c in nodes if c.parent is p]
        if kids:
            check(abs(p.x - (kids[0].x + kids[-1].x) / 2) < 1e-9, f"{p.node.label} mittig")
    g = next(p for p in nodes if p.node.label.startswith("Grundlagen"))
    m = next(p for p in nodes if p.node.label == "Mitte")
    t1 = next(p for p in nodes if p.node.label == "Teil 1")
    check(m.x > g.label_x + g.label_w, "Geschwister in derselben Zeile: hinter der Beschriftung")
    check(t1.x < g.label_x + g.label_w, "eine Ebene tiefer darf es unter die lange Beschriftung rücken")
    print(f"nodes={len(nodes)} width={width:.1f}")
    print("ok")

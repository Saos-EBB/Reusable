/*
 * Baum zeichnen ohne Bibliothek: Teilbäume per Kontur dicht nebeneinander (vereinfachter Reingold-Tilford)
 * (C++-Fassung)
 *
 * Wozu:      Ein Baum (Verlauf, Organigramm, Abhängigkeiten) soll als Grafik möglichst schmal werden, ohne
 *            dass sich Knoten oder Beschriftungen überlappen. Eine Zeile je Ebene, x aus der Breite der
 *            Teilbäume. Textbreite geschätzt (Monospace), also ohne Grafik-Bibliothek, z. B. für SVG-Export.
 * Ablauf:    1. Jeder Teilbaum kennt je Zeile, wie weit er links und rechts von seiner Wurzel reicht (Kontur).
 *            2. Kinder von links nach rechts so weit links setzen, wie JEDE gemeinsame Zeile erlaubt.
 *            3. Elternknoten mittig über erstes und letztes Kind, alles darauf verschieben.
 *            4. Eigenen Knoten samt Beschriftung in seine Zeile der Kontur eintragen.
 *            5. Zweiter Durchlauf: relative x zu absoluten Koordinaten, y = Tiefe * Zeilenhöhe.
 * Herkunft:  eigenes Projekt (privat): pages/me/journey-tree/layout-desktop.ts (TypeScript, hier nach C++ übertragen)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra baum-layout-mit-konturen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung
 *
 * Warum Konturen statt "Breite des Teilbaums": Mit nur einer Breite je Teilbaum reserviert eine lange
 * Beschriftung oben ihren Platz auch in allen Zeilen darunter. Mit Konturen dürfen sich Teilbäume
 * ineinanderschieben, solange sich keine Zeile überschneidet.
 * Beschriftungen zählen Zeichen, nicht Bytes: ein Umlaut in UTF-8 ist hier zwei Zeichen breit. Für die
 * Demo (nur ASCII) egal; sonst Codepunkte zählen oder die Breite messen und hineingeben.
 */
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iostream>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

struct TreeNode {
    std::string label;
    std::vector<TreeNode> children;
};

struct Placed {
    const TreeNode* node;
    double x, y;
    int depth;
    double labelX; // Beginn der Beschriftung
    double labelW;
    const Placed* parent; // zeigt in Layout::nodes (Platz ist vorab reserviert)
};

struct LayoutOptions {
    double row = 60;       // Abstand der Ebenen
    double radius = 6;     // halbe Knotenbreite
    double gap = 6;        // Knoten → Beschriftung
    double air = 10;       // nach der Beschriftung, bevor in der Zeile etwas anderes kommt
    double fontSize = 12;
    double charWidth = 0.6; // Breite je Zeichen in em (Monospace: 0.6 ist für viele Schriften richtig)
    double side = 16;      // Rand links/rechts
};

struct Layout {
    std::vector<Placed> nodes;
    double width, height;
};

// Geschätzte Textbreite. Mit einer Monospace-Schrift stimmt das exakt; mit Proportionalschrift die Breite
// lieber messen und hier hineingeben.
double textWidth(const std::string& s, const LayoutOptions& o) { return s.size() * o.fontSize * o.charWidth; }

using Contour = std::map<int, std::pair<double, double>>; // Zeile → [links, rechts] relativ zur Wurzel des Teilbaums

void add(Contour& c, int row, double l, double r) {
    auto it = c.find(row);
    if (it == c.end()) c[row] = {l, r};
    else it->second = {std::min(it->second.first, l), std::max(it->second.second, r)};
}

size_t countNodes(const TreeNode& t) {
    size_t n = 1;
    for (const auto& c : t.children) n += countNodes(c);
    return n;
}

Layout layoutTree(const TreeNode& root, const LayoutOptions& o = {}) {
    std::unordered_map<const TreeNode*, double> xs; // x relativ zur Wurzel des gerade berechneten Teilbaums

    struct Sub { Contour contour; std::vector<const TreeNode*> members; };
    // Durchlauf 1: Kontur und relative x je Teilbaum.
    auto visit = [&](auto&& self, const TreeNode& t, int depth) -> Sub {
        Sub out;
        out.members.push_back(&t);
        if (!t.children.empty()) {
            std::vector<Sub> subs;
            for (const auto& c : t.children) subs.push_back(self(self, c, depth + 1));
            std::vector<double> offs;
            for (size_t i = 0; i < subs.size(); i++) {
                double off = i ? offs[i - 1] : 0; // nie links vom vorigen Geschwister (Reihenfolge bleibt)
                if (i)
                    for (const auto& [row, lr] : subs[i].contour) {
                        auto e = out.contour.find(row);
                        if (e != out.contour.end()) off = std::max(off, e->second.second - lr.first);
                    }
                offs.push_back(off);
                for (const auto& [row, lr] : subs[i].contour) add(out.contour, row, lr.first + off, lr.second + off);
            }
            // Elternknoten mittig über erstem und letztem Kind: alles um mid nach links schieben.
            double mid = (offs.front() + offs.back()) / 2;
            for (auto& [row, lr] : out.contour) lr = {lr.first - mid, lr.second - mid};
            for (size_t i = 0; i < subs.size(); i++)
                for (const TreeNode* n : subs[i].members) {
                    xs[n] += offs[i] - mid;
                    out.members.push_back(n);
                }
        }
        xs[&t] = 0;
        // Der Knoten selbst: links sein Radius, rechts Radius + Abstand + Beschriftung + Luft.
        add(out.contour, depth, -o.radius - 2, o.radius + o.gap + textWidth(t.label, o) + o.air);
        return out;
    };
    Contour contour = visit(visit, root, 0).contour;
    double left = contour.begin()->second.first, right = contour.begin()->second.second;
    for (const auto& [row, lr] : contour) { left = std::min(left, lr.first); right = std::max(right, lr.second); }
    double rootX = o.side - left;

    // Durchlauf 2: absolute Lage.
    Layout result{{}, right - left + 2 * o.side, 0};
    result.nodes.reserve(countNodes(root)); // damit parent-Zeiger beim Anhängen gültig bleiben
    auto place = [&](auto&& self, const TreeNode& t, int depth, const Placed* parent) -> void {
        double x = rootX + xs[&t];
        result.nodes.push_back({&t, x, o.side + depth * o.row, depth, x + o.radius + o.gap, textWidth(t.label, o), parent});
        const Placed* p = &result.nodes.back();
        for (const auto& c : t.children) self(self, c, depth + 1, p);
    };
    place(place, root, 0, nullptr);
    int maxDepth = 0;
    for (const auto& n : result.nodes) maxDepth = std::max(maxDepth, n.depth);
    result.height = 2 * o.side + maxDepth * o.row;
    return result;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

long jsRound(double x) { return static_cast<long>(std::floor(x + 0.5)); } // wie Math.round in JS

int main() {
    auto n = [](std::string label, std::vector<TreeNode> children = {}) { return TreeNode{std::move(label), std::move(children)}; };
    TreeNode tree = n("Start", {
        n("Grundlagen mit langer Beschriftung", {n("A"), n("B")}),
        n("Mitte", {n("Teil 1", {n("x"), n("y"), n("z")}), n("Teil 2")}),
        n("Ende", {n("fertig")}),
    });

    // Eine Zelle der ASCII-Ausgabe = 1 Zeichen = fontSize * charWidth Einheiten. Mit radius 0 und gap/air als
    // Vielfache davon ist die Grafik zeichengenau.
    const double CW = 12 * 0.6;
    LayoutOptions opt;
    opt.radius = 0; opt.gap = CW; opt.air = CW; opt.side = CW; opt.row = 1;
    Layout layout = layoutTree(tree, opt);
    const auto& nodes = layout.nodes;
    long cols = jsRound(layout.width / CW);
    std::vector<std::string> lines(4, std::string(cols, ' '));
    for (const auto& p : nodes) {
        std::string& line = lines[p.depth];
        line[jsRound(p.x / CW)] = 'o';
        long start = jsRound(p.labelX / CW);
        for (size_t k = 0; k < p.node->label.size(); k++) line[start + k] = p.node->label[k];
    }
    for (auto l : lines) {
        l.erase(l.find_last_not_of(' ') + 1);
        std::cout << l << "\n";
    }

    // Keine Überlappung in einer Zeile: [Knoten .. Ende der Beschriftung] der Reihe nach.
    for (int d = 0; d < 4; d++) {
        std::vector<const Placed*> row;
        for (const auto& p : nodes) if (p.depth == d) row.push_back(&p);
        std::sort(row.begin(), row.end(), [](const Placed* a, const Placed* b) { return a->x < b->x; });
        for (size_t i = 1; i < row.size(); i++)
            check(row[i]->x >= row[i - 1]->labelX + row[i - 1]->labelW, "Zeile " + std::to_string(d) + " ohne Überlappung");
    }
    // Eltern mittig über erstem und letztem Kind.
    for (const auto& p : nodes) {
        std::vector<const Placed*> kids;
        for (const auto& c : nodes) if (c.parent == &p) kids.push_back(&c);
        if (!kids.empty()) check(std::abs(p.x - (kids.front()->x + kids.back()->x) / 2) < 1e-9, p.node->label + " mittig");
    }
    // Dicht: "Mitte" rückt unter die lange Beschriftung von "Grundlagen …" (deren Zeile ist eine andere),
    // ist also links von deren Ende.
    auto find = [&](auto pred) { return &*std::find_if(nodes.begin(), nodes.end(), pred); };
    const Placed* g = find([](const Placed& p) { return p.node->label.rfind("Grundlagen", 0) == 0; });
    const Placed* m = find([](const Placed& p) { return p.node->label == "Mitte"; });
    check(m->x > g->labelX + g->labelW, "Geschwister in derselben Zeile: hinter der Beschriftung");
    const Placed* a = find([](const Placed& p) { return p.node->label == "Teil 1"; });
    check(a->x < g->labelX + g->labelW, "eine Ebene tiefer darf es unter die lange Beschriftung rücken");
    std::printf("nodes=%zu width=%.1f\n", nodes.size(), layout.width);
    std::cout << "ok\n";
}

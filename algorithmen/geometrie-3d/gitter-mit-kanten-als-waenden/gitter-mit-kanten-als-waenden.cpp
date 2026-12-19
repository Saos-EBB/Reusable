/*
 * Gitterkarte: Wände als Kanten-Set
 * Wozu:      Karte aus Feldern, zwischen denen Wände stehen können (Labyrinth, Dungeon). Die Wand gehört zu
 *            keinem der beiden Felder, sondern zur Kante dazwischen. So gibt es genau eine Stelle, an der sie
 *            steht, und "von A nach B gesperrt, von B nach A offen" kann nicht passieren.
 * Ablauf:    1. Feld = struct Coord{x, y}. Wand = Edge aus zwei Coord, über make_edge() sortiert.
 *            2. Alle Wände liegen in EINEM std::set<Edge>.
 *            3. neighbor(): Nachbarfeld über eine Delta-Tabelle pro Richtung, std::nullopt am Kartenrand.
 *            4. move(): Nachbar holen, Kante nachschlagen, Ergebnis als std::optional (leer = blockiert).
 * Herkunft:  eigenes Projekt (privat): games/text-adventure/newPke/logik/map/grid.ts, logik/map/types.ts (TypeScript; dort sind
 *            Felder Strings "x,y" und Kanten sortierte Strings "a|b")
 * Braucht:   C++20 (operator<=> = default; geprüft mit g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra gitter-mit-kanten-als-waenden.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <array>
#include <cassert>
#include <compare>
#include <cstddef>
#include <iostream>
#include <map>
#include <optional>
#include <queue>
#include <set>
#include <utility>

struct Coord {
    int x = 0, y = 0;
    // Erzeugt ==, <, > usw. nach Feldern. Damit taugt Coord als Schlüssel in std::set und std::map.
    auto operator<=>(const Coord&) const = default;
};

using Edge = std::pair<Coord, Coord>;

// Kante mit sortierten Enden: make_edge(a, b) == make_edge(b, a), darum reicht EIN Eintrag pro Wand.
// Kanten immer hierüber bauen, nie als Edge{a, b} von Hand.
Edge make_edge(Coord a, Coord b) { return a < b ? Edge{a, b} : Edge{b, a}; }

enum class Dir { N, E, S, W };
constexpr std::array<Dir, 4> kAllDirs{Dir::N, Dir::E, Dir::S, Dir::W};

// Delta-Tabelle, über den enum-Wert indiziert. Reihenfolge muss zum enum passen.
constexpr std::array<Coord, 4> kDelta{{{0, 1}, {1, 0}, {0, -1}, {-1, 0}}};

struct MoveResult {
    Coord to;
    bool goal;
};

class GridMap {
public:
    GridMap(int size, Coord goal) : size_(size), goal_(goal) {}

    void add_wall(Coord a, Coord b) { walls_.insert(make_edge(a, b)); }

    std::optional<Coord> neighbor(Coord from, Dir dir) const {
        const Coord d = kDelta[static_cast<std::size_t>(dir)];
        const Coord to{from.x + d.x, from.y + d.y};
        if (to.x < 0 || to.y < 0 || to.x >= size_ || to.y >= size_) return std::nullopt;
        return to;
    }

    bool can_move(Coord from, Dir dir) const {
        const auto to = neighbor(from, dir);
        return to && !walls_.contains(make_edge(from, *to));
    }

    // Leeres optional = blockiert. Keine Exception: gegen die Wand laufen ist ein normaler Spielzug.
    std::optional<MoveResult> move(Dir dir) {
        if (!can_move(pos_, dir)) return std::nullopt;  // Zustand bleibt unverändert
        pos_ = *neighbor(pos_, dir);
        ++steps_;
        return MoveResult{pos_, pos_ == goal_};
    }

    Coord pos() const { return pos_; }
    int steps() const { return steps_; }

private:
    int size_;
    Coord goal_;
    // EINE Wahrheit für Wände: Kanten, keine Booleans pro Feld (die wären pro Wand zwei Einträge, die
    // auseinanderlaufen können).
    std::set<Edge> walls_;
    Coord pos_{0, 0};
    int steps_ = 0;
};

int main() {
    GridMap map(8, {7, 7});
    map.add_wall({2, 0}, {3, 0});
    map.add_wall({3, 1}, {2, 1});  // "falsch herum" angegeben: make_edge sortiert
    map.add_wall({4, 3}, {4, 4});
    map.add_wall({5, 3}, {5, 4});

    assert(make_edge({3, 2}, {4, 2}) == make_edge({4, 2}, {3, 2}));

    assert(!map.move(Dir::S));  // Kartenrand
    map.move(Dir::E);
    map.move(Dir::E);
    assert((map.pos() == Coord{2, 0}));
    assert(!map.move(Dir::E) && map.steps() == 2);  // Wand; blockierter Zug zählt nicht
    assert(!map.can_move({3, 0}, Dir::W));          // dieselbe Wand von der anderen Seite
    assert(!map.can_move({3, 1}, Dir::W));          // Reihenfolge beim Anlegen ist egal

    // Breitensuche über can_move: kürzester Weg zum Ziel trotz Wänden.
    std::map<Coord, int> dist{{Coord{0, 0}, 0}};
    std::queue<Coord> queue;
    queue.push({0, 0});
    while (!queue.empty()) {
        const Coord cur = queue.front();
        queue.pop();
        for (Dir dir : kAllDirs) {
            if (!map.can_move(cur, dir)) continue;
            const Coord next = *map.neighbor(cur, dir);
            if (dist.try_emplace(next, dist[cur] + 1).second) queue.push(next);
        }
    }
    assert(dist.size() == 64);  // jedes Feld erreichbar
    assert((dist[Coord{7, 7}] == 14));
    std::cout << "ok\n";
}

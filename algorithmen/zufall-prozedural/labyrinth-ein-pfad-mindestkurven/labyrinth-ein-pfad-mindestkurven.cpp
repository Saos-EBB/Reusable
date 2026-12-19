/*
 * Zufälliges Labyrinth als ein einziger gewundener Pfad (Mindestlänge, Mindestkurven), Gegenstände an Ecken
 * (C++-Fassung)
 *
 * Wozu:      Ein Level soll jedes Mal anders aussehen, aber man darf sich nicht verirren: genau ein Weg vom
 *            Start zum Ziel, lang und kurvig genug. Nischen von einem Feld Tiefe sehen aus wie Abzweige,
 *            Gegenstände liegen an Ecken mit Abstand zueinander.
 * Ablauf:    1. Raster: Gänge auf ungeraden Zeichen, Wände auf geraden.
 *            2. Zufällige Tiefensuche vom Start, Nachbarn per Fisher-Yates gemischt; am Ziel zählt der Weg nur
 *               mit Mindestlänge und Mindestzahl an Ecken, sonst Rückweg.
 *            3. Schrittdeckel je Versuch, dann neuer Versuch; nach allen Versuchen ein klarer Fehler.
 *            4. Pfad ausschneiden, Gegenstände je 3 bis 7 Ecken nach dem vorigen (gedeckelt).
 *            5. Nischen: Wandstück neben einer Pfadzelle öffnen, wenn dahinter eine ungenutzte Zelle liegt.
 * Herkunft:  eigenes Projekt (privat): src/games/eigenes Projekt (privat)/horror-maze.ts (TypeScript, hier nach C++ übertragen)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra labyrinth-ein-pfad-mindestkurven.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung (gleicher Seed 2024, mulberry32 bitgleich,
 *            gleiche Reihenfolge der Zufallsaufrufe, also gleiches Labyrinth)
 *
 * Nicht std::shuffle oder std::uniform_int_distribution nehmen: deren Ergebnis ist je Standardbibliothek
 * anders, derselbe Seed gäbe ein anderes Labyrinth als die anderen Fassungen.
 */
#include <array>
#include <cmath>
#include <cstdint>
#include <deque>
#include <iostream>
#include <set>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using Cell = std::array<int, 2>; // Zellkoordinate (nicht Zeichen): Zeichen = 2 * c + 1

struct MazeOptions {
    int cols, rows; // Zellen
    Cell start, end;
    int minLength, minTurns;
    std::string items;           // ein Zeichen je Gegenstand, in Reihenfolge entlang des Weges
    std::array<int, 2> turnGap;  // Ecken zwischen zwei Gegenständen
    double nicheChance;
    int attempts, stepCap;
};

// mulberry32: kleiner Generator mit Seed (siehe Eintrag seed-rng-mulberry32). uint32_t rechnet modulo 2^32.
class Mulberry32 {
public:
    explicit Mulberry32(uint32_t seed) : s_(seed) {}
    double operator()() {
        s_ += 0x6d2b79f5u;
        uint32_t t = s_;
        t = (t ^ (t >> 15)) * (t | 1u);
        t ^= t + (t ^ (t >> 7)) * (t | 61u);
        return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
    }

private:
    uint32_t s_;
};

int randInt(Mulberry32& rnd, int n) { return static_cast<int>(std::floor(rnd() * n)); } // 0 .. n-1

// Fisher-Yates mit dem eigenen Generator.
template <typename T>
std::vector<T> shuffle(std::vector<T> a, Mulberry32& rnd) {
    for (int i = static_cast<int>(a.size()) - 1; i > 0; i--) std::swap(a[i], a[randInt(rnd, i + 1)]);
    return a;
}

/** Indizes der Pfadzellen, an denen sich die Richtung ändert. */
std::vector<int> corners(const std::vector<Cell>& p) {
    std::vector<int> out;
    for (size_t i = 1; i + 1 < p.size(); i++) {
        int ax = p[i][0] - p[i - 1][0], az = p[i][1] - p[i - 1][1];
        int bx = p[i + 1][0] - p[i][0], bz = p[i + 1][1] - p[i][1];
        if (ax != bx || az != bz) out.push_back(static_cast<int>(i));
    }
    return out;
}

const std::vector<Cell> STEPS = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};

std::vector<Cell> findPath(const MazeOptions& o, Mulberry32& rnd) {
    auto inside = [&](int x, int z) { return x >= 0 && z >= 0 && x < o.cols && z < o.rows; };
    auto key = [&](int x, int z) { return z * o.cols + x; };
    for (int attempt = 0; attempt < o.attempts; attempt++) {
        std::vector<Cell> path{o.start};
        std::vector<bool> used(o.cols * o.rows, false);
        used[key(o.start[0], o.start[1])] = true;
        int steps = 0;
        auto walk = [&](auto&& self) -> bool {
            if (++steps > o.stepCap) return false; // dieser Versuch hat sich festgefressen
            auto [x, z] = path.back();
            if (x == o.end[0] && z == o.end[1])
                return static_cast<int>(path.size()) >= o.minLength && static_cast<int>(corners(path).size()) >= o.minTurns;
            for (const auto& [dx, dz] : shuffle(STEPS, rnd)) {
                int nx = x + dx, nz = z + dz;
                if (!inside(nx, nz) || used[key(nx, nz)]) continue;
                path.push_back({nx, nz});
                used[key(nx, nz)] = true;
                if (self(self)) return true;
                path.pop_back();
                used[key(nx, nz)] = false;
            }
            return false;
        };
        if (walk(walk)) return path;
    }
    throw std::runtime_error("kein Weg mit Länge >= " + std::to_string(o.minLength) + " und >= " +
                             std::to_string(o.minTurns) + " Ecken nach " + std::to_string(o.attempts) + " Versuchen");
}

std::vector<std::string> carveMaze(const MazeOptions& o, Mulberry32& rnd) {
    const int W = 2 * o.cols + 1, H = 2 * o.rows + 1;
    std::vector<std::string> g(H, std::string(W, '#'));
    std::vector<Cell> path = findPath(o, rnd);

    for (size_t i = 0; i < path.size(); i++) {
        auto [cx, cz] = path[i];
        g[2 * cz + 1][2 * cx + 1] = '.';
        if (i) { // das Wandstück zwischen dieser und der vorigen Zelle
            auto [px, pz] = path[i - 1];
            g[cz + pz + 1][cx + px + 1] = '.';
        }
    }
    g[2 * o.start[1] + 1][2 * o.start[0] + 1] = 'S';
    g[2 * o.end[1] + 1][2 * o.end[0] + 1] = 'Z';

    std::vector<int> turns = corners(path);
    const int nItems = static_cast<int>(o.items.size()), nTurns = static_cast<int>(turns.size());
    if (nTurns < nItems) throw std::runtime_error("zu wenige Ecken für alle Gegenstände");
    int t = 0;
    for (int n = 0; n < nItems; n++) {
        int gap = o.turnGap[0] + randInt(rnd, o.turnGap[1] - o.turnGap[0] + 1);
        t = std::min(t + gap, nTurns - (nItems - 1 - n)); // für die restlichen bleibt eine Ecke je Stück
        auto [cx, cz] = path[turns[t - 1]];
        g[2 * cz + 1][2 * cx + 1] = o.items[n];
    }

    for (const auto& [cx, cz] : path) {
        if (rnd() > o.nicheChance) continue;
        int x = 2 * cx + 1, z = 2 * cz + 1;
        std::vector<Cell> open;
        for (const auto& [dx, dz] : STEPS) {
            int bx = x + 2 * dx, bz = z + 2 * dz;
            if (bx > 0 && bz > 0 && bx < W - 1 && bz < H - 1 && g[bz][bx] == '#' && g[z + dz][x + dx] == '#')
                open.push_back({dx, dz});
        }
        if (!open.empty()) {
            auto [dx, dz] = open[randInt(rnd, static_cast<int>(open.size()))];
            g[z + dz][x + dx] = '.';
        }
    }
    return g;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

int main() {
    const MazeOptions OPTIONS{7, 6, {0, 2}, {6, 3}, 24, 15, "abc", {3, 7}, 0.25, 200, 3000};
    Mulberry32 rng(2024);
    const std::vector<std::string> map = carveMaze(OPTIONS, rng);
    for (const auto& row : map) std::cout << row << "\n";

    // Genau ein Weg: Gangfelder bilden einen Baum ohne Kreis (Kanten = Knoten - 1) und hängen zusammen;
    // Start und Ziel haben je einen Nachbarn, Sackgassen sind höchstens ein Feld tief (Nischen).
    const int H = static_cast<int>(map.size()), W = static_cast<int>(map[0].size());
    auto open = [&](int x, int z) { return x >= 0 && z >= 0 && x < W && z < H && map[z][x] != '#'; };
    int nodes = 0, edges = 0;
    for (int z = 0; z < H; z++)
        for (int x = 0; x < W; x++) {
            if (!open(x, z)) continue;
            nodes++;
            if (open(x + 1, z)) edges++;
            if (open(x, z + 1)) edges++;
        }
    check(edges == nodes - 1, "keine Kreise");
    std::set<std::pair<int, int>> seen{{1, 5}};
    std::deque<std::pair<int, int>> queue{{1, 5}};
    while (!queue.empty()) {
        auto [x, z] = queue.front();
        queue.pop_front();
        for (const auto& [dx, dz] : STEPS)
            if (open(x + dx, z + dz) && seen.insert({x + dx, z + dz}).second) queue.push_back({x + dx, z + dz});
    }
    check(static_cast<int>(seen.size()) == nodes, "alles erreichbar");
    std::string all;
    for (const auto& row : map) all += row;
    check(all.find('a') != std::string::npos && all.find('b') != std::string::npos && all.find('c') != std::string::npos,
          "alle Gegenstände liegen");
    Mulberry32 again(2024);
    check(carveMaze(OPTIONS, again) == map, "gleicher Seed, gleiches Labyrinth");
    bool failed = false;
    MazeOptions impossible = OPTIONS;
    impossible.cols = 3; impossible.rows = 3; impossible.start = {0, 0}; impossible.end = {2, 2}; impossible.attempts = 5;
    try {
        Mulberry32 r1(1);
        carveMaze(impossible, r1);
    } catch (const std::runtime_error&) {
        failed = true;
    }
    check(failed, "unmögliche Vorgaben: Fehler statt leerer Karte");
    std::cout << "open=" << nodes << "\n";
    std::cout << "ok\n";
}

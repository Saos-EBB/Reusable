/*
 * Karten erzeugen nach dem Muster „würfeln, prüfen (Flood-Fill/BFS), sonst neu" (C++-Fassung)
 *
 * Wozu:      Zufällige Karten sollen immer spielbar sein: alles erreichbar, Start frei, Ziel weit genug
 *            weg. Statt einen Generator zu bauen, der das garantiert, würfelt man ein Layout, prüft es
 *            und würfelt bei Problemen neu. Die Regeln stehen an EINER Stelle (der Prüfung).
 * Ablauf:    1. Seed für den Versuch ableiten: mix_seed(name, seed, versuch).
 *            2. Layout aufs Raster würfeln (zufällige Rechteck-Räume bzw. zufällige Wand-Kanten).
 *            3. Prüfen: BFS ab dem Start. Erreichte Felder = alle Bodenfelder? Fernstes Feld weit genug weg?
 *            4. Bei Problem: nächster Versuch, höchstens `tries` Mal.
 *            5. Danach: Notlösung (leere Halle) statt Endlosschleife, und das Problem melden.
 * Herkunft:  AoeGrinder: src/mapgen/grid.ts, src/mapgen/genZone.ts; eigenes Projekt (privat): PainInTextForm/logik/map/gen.ts
 *            (TypeScript-Originale)
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra karten-wuerfeln-pruefen-wiederholen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen; Ausgabe stimmt
 *            zeichengleich mit der TypeScript-, Python- und Java-Fassung überein
 */
#include <array>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <optional>
#include <string>
#include <unordered_set>
#include <vector>

// ---------------------------------------------------------------- Zufall mit Seed
// mulberry32, bitgleich zur JS-Fassung. uint32_t rechnet von selbst modulo 2^32. Die Verteilungen aus
// <random> (uniform_int_distribution) sind NICHT plattformübergreifend festgelegt: derselbe Seed kann
// mit einem anderen Compiler andere Karten geben. Deshalb Generator und Umrechnung selbst schreiben.
class Rng {
public:
    explicit Rng(std::uint32_t seed) : state_(seed) {}

    double next() {  // 0 <= x < 1
        state_ += 0x6d2b79f5u;
        std::uint32_t t = state_;
        t = (t ^ (t >> 15)) * (t | 1u);
        t ^= t + (t ^ (t >> 7)) * (t | 61u);
        return (t ^ (t >> 14)) / 4294967296.0;
    }

    int range(int a, int b) { return static_cast<int>(std::floor(a + next() * (b - a + 1))); }  // a..b inklusive

private:
    std::uint32_t state_;
};

// Aus Name + Seed + Versuchsnummer einen neuen Seed mischen (FNV-1a): derselbe Start-Seed liefert
// dieselbe Karte, auch wenn sie erst im dritten Versuch gelingt.
std::uint32_t mix_seed(const std::string& name, std::uint32_t seed, int attempt) {
    const std::string joined = name + "|" + std::to_string(seed) + "|" + std::to_string(attempt);
    std::uint32_t h = 2166136261u;
    for (unsigned char ch : joined) {
        h ^= ch;
        h *= 16777619u;
    }
    return h;
}

// ---------------------------------------------------------------- Variante A: Zellen-Raster
// Das Raster des Generators muss deckungsgleich mit dem Raster von Kollision und Wegsuche sein
// (gleiche Zellgröße, gleicher Ursprung), sonst steht eine Figur in der Wand.
constexpr int kSize = 20;

struct Rules {
    int tries = 20;
    int rooms = 8;
    int min_exit_steps = 16;
};

struct CaveLayout {
    std::vector<char> floor;  // Index = y * kSize + x; vector<char> statt vector<bool> (das ist ein Sonderfall mit Tücken)
    int spawn = 0;
    int exit = 0;  // von check_cave gesetzt: das vom Start am weitesten entfernte Feld
};

// Schritte vom Start zu jedem Bodenfeld, -1 = unerreichbar. Liefert Erreichbarkeit (Flood-Fill)
// und Abstände in einem Durchlauf.
std::vector<int> bfs_steps(const std::vector<char>& floor, int start) {
    std::vector<int> dist(kSize * kSize, -1);
    if (!floor[static_cast<std::size_t>(start)]) return dist;
    std::vector<int> queue{start};  // Vektor mit Lesezeiger: kein std::queue nötig, nichts wird verschoben
    dist[static_cast<std::size_t>(start)] = 0;
    constexpr std::array<std::array<int, 2>, 4> kDirs{{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}};
    for (std::size_t head = 0; head < queue.size(); ++head) {
        const int k = queue[head];
        const int x = k % kSize, y = k / kSize;
        for (const auto& d : kDirs) {
            const int nx = x + d[0], ny = y + d[1];
            if (nx < 0 || ny < 0 || nx >= kSize || ny >= kSize) continue;  // sonst Zugriff außerhalb des Vektors
            const auto nk = static_cast<std::size_t>(ny * kSize + nx);
            if (floor[nk] && dist[nk] == -1) {
                dist[nk] = dist[static_cast<std::size_t>(k)] + 1;
                queue.push_back(static_cast<int>(nk));
            }
        }
    }
    return dist;
}

// Räume als Rechtecke an zufällige Stellen; ob sie zusammenhängen, ist dem Würfeln egal. Die
// Reihenfolge der Zufallsaufrufe ist Teil des Formats. Achtung C++: die Auswertungsreihenfolge von
// Funktionsargumenten ist nicht festgelegt, also nie f(rng.range(..), rng.range(..)) schreiben,
// sondern jeden Wurf in eine eigene Anweisung.
CaveLayout roll_cave(Rng& rng, const Rules& rules) {
    CaveLayout layout{std::vector<char>(kSize * kSize, 0), 0, 0};
    for (int r = 0; r < rules.rooms; ++r) {
        const int w = rng.range(3, 6);
        const int h = rng.range(3, 6);
        const int x0 = rng.range(1, kSize - 1 - w);  // der Rand bleibt immer Wand
        const int y0 = rng.range(1, kSize - 1 - h);
        for (int y = y0; y < y0 + h; ++y)
            for (int x = x0; x < x0 + w; ++x) layout.floor[static_cast<std::size_t>(y * kSize + x)] = 1;
        if (r == 0) layout.spawn = (y0 + 1) * kSize + (x0 + 1);  // mitten im ersten Raum: 3x3 um den Start ist frei
    }
    layout.exit = layout.spawn;
    return layout;
}

// Gibt den Grund zurück oder nullopt, wenn alles passt (Text statt bool: man sieht, woran es scheitert).
std::optional<std::string> check_cave(CaveLayout& layout, const Rules& rules) {
    const auto dist = bfs_steps(layout.floor, layout.spawn);
    int floor_count = 0, reached = 0;
    auto far = static_cast<std::size_t>(layout.spawn);
    for (std::size_t k = 0; k < dist.size(); ++k) {
        if (layout.floor[k]) ++floor_count;
        if (dist[k] < 0) continue;
        ++reached;
        if (dist[k] > dist[far]) far = k;  // bei Gleichstand bleibt der kleinere Index: eindeutig
    }
    if (reached != floor_count)
        return "Boden nicht verbunden (" + std::to_string(reached) + "/" + std::to_string(floor_count) + ")";
    if (dist[far] < rules.min_exit_steps) return "Ausgang zu nah (" + std::to_string(dist[far]) + " Schritte)";
    layout.exit = static_cast<int>(far);
    return std::nullopt;
}

struct CaveResult {
    CaveLayout layout;
    int tries;
    std::optional<std::string> problem;
};

CaveResult generate_cave(std::uint32_t seed, const Rules& rules = {}) {
    std::optional<std::string> problem;
    for (int n = 0; n < rules.tries; ++n) {
        Rng rng(mix_seed("cave", seed, n));
        CaveLayout layout = roll_cave(rng, rules);
        problem = check_cave(layout, rules);
        if (!problem) return {std::move(layout), n + 1, std::nullopt};
    }
    // Obergrenze erreicht: lieber eine leere Halle als eine Endlosschleife. Das Problem geht mit zurück.
    CaveLayout hall{std::vector<char>(kSize * kSize, 0), kSize + 1, (kSize - 2) * kSize + kSize - 2};
    for (int y = 1; y < kSize - 1; ++y)
        for (int x = 1; x < kSize - 1; ++x) hall.floor[static_cast<std::size_t>(y * kSize + x)] = 1;
    return {std::move(hall), rules.tries, problem};
}

std::string draw_cave(const CaveLayout& l) {
    std::string out;
    for (int y = 0; y < kSize; ++y) {
        if (y > 0) out += '\n';
        for (int x = 0; x < kSize; ++x) {
            const int k = y * kSize + x;
            out += k == l.spawn ? 'S' : k == l.exit ? 'E' : l.floor[static_cast<std::size_t>(k)] ? '.' : '#';
        }
    }
    return out;
}

// ---------------------------------------------------------------- Variante B: Wände als Kanten
// Jedes Feld ist begehbar, Wände stehen ZWISCHEN zwei Feldern: eine Menge von Kanten-Schlüsseln,
// gebildet aus beiden Feldern in fester Reihenfolge. So gibt es genau eine Wahrheit pro Wand.
constexpr int kN = 6;
constexpr double kWallChance = 0.3;

constexpr int edge_key(int a, int b) { return a < b ? a * kN * kN + b : b * kN * kN + a; }
static_assert(edge_key(3, 9) == edge_key(9, 3));  // richtungslos, schon beim Übersetzen geprüft

std::vector<int> neighbors(int k) {
    const int x = k % kN, y = k / kN;
    std::vector<int> out;
    if (x + 1 < kN) out.push_back(k + 1);
    if (x > 0) out.push_back(k - 1);
    if (y + 1 < kN) out.push_back(k + kN);
    if (y > 0) out.push_back(k - kN);
    return out;
}

std::unordered_set<int> roll_walls(Rng& rng) {
    std::unordered_set<int> walls;
    for (int k = 0; k < kN * kN; ++k) {
        // Nur nach Osten und Süden schauen: so kommt jede Kante genau einmal dran.
        if (k % kN + 1 < kN && rng.next() < kWallChance) walls.insert(edge_key(k, k + 1));
        if (k + kN < kN * kN && rng.next() < kWallChance) walls.insert(edge_key(k, k + kN));
    }
    return walls;
}

int reachable_count(const std::unordered_set<int>& walls, int start) {
    std::vector<char> seen(kN * kN, 0);
    std::vector<int> queue{start};
    seen[static_cast<std::size_t>(start)] = 1;
    for (std::size_t head = 0; head < queue.size(); ++head) {
        const int cur = queue[head];
        for (int next : neighbors(cur)) {
            if (seen[static_cast<std::size_t>(next)] || walls.contains(edge_key(cur, next))) continue;
            seen[static_cast<std::size_t>(next)] = 1;
            queue.push_back(next);
        }
    }
    return static_cast<int>(queue.size());
}

struct BoardResult {
    std::unordered_set<int> walls;
    int tries;
};

BoardResult generate_board(std::uint32_t seed, int tries = 100) {
    for (int n = 0; n < tries; ++n) {
        Rng rng(mix_seed("board", seed, n));
        auto walls = roll_walls(rng);
        if (reachable_count(walls, 0) == kN * kN) return {std::move(walls), n + 1};
    }
    return {{}, tries};  // Notlösung: Feld ohne Wände
}

static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

int main() {
    auto cave = generate_cave(3);
    const int steps = bfs_steps(cave.layout.floor, cave.layout.spawn)[static_cast<std::size_t>(cave.layout.exit)];
    std::cout << "cave seed=3 tries=" << cave.tries << " spawn=" << cave.layout.spawn << " exit=" << cave.layout.exit
              << " steps=" << steps << '\n'
              << draw_cave(cave.layout) << '\n';
    check(!cave.problem && cave.tries >= 1 && cave.tries <= Rules{}.tries, "Karte gelingt innerhalb der Versuche");
    check(!check_cave(cave.layout, Rules{}), "Ergebnis besteht die Prüfung");
    check(draw_cave(generate_cave(3).layout) == draw_cave(cave.layout), "gleicher Seed, gleiche Karte");
    check(draw_cave(generate_cave(4).layout) != draw_cave(cave.layout), "anderer Seed, andere Karte");

    const auto hall = generate_cave(3, Rules{3, 8, 999});
    check(hall.problem.has_value() && hall.tries == 3, "unerfüllbare Regel: Notlösung nach 3 Versuchen");

    const auto board = generate_board(3);
    std::cout << "board seed=3 tries=" << board.tries << " walls=" << board.walls.size() << '\n';
    check(reachable_count(board.walls, 0) == kN * kN, "jedes Feld erreichbar");
    std::cout << "ok\n";
}

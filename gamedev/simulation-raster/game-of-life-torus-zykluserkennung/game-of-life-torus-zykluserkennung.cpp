/*
 * Conways Spiel des Lebens mit Rand-Umlauf und Wiederholungserkennung
 *
 * Wozu:      Grundmuster für jeden Zellautomaten und jede Raster-Simulation: aus einem Feld das nächste berechnen,
 *            ohne dass sich Lesen und Schreiben stören, Ränder ohne Sonderfälle behandeln und erkennen, wann sich
 *            die Simulation nur noch wiederholt.
 * Ablauf:    1. Startfeld anlegen (hier: eine Zeichenkette je Feld, '#' = lebt, Zeile für Zeile hintereinander).
 *            2. Für jede Zelle die 8 Nachbarn zählen; über den Rand hinaus geht es auf der anderen Seite weiter (Torus).
 *            3. Regel anwenden und das Ergebnis in ein NEUES Feld schreiben.
 *            4. Jedes Feld mit seiner Generationsnummer in einer Hash-Tabelle merken.
 *            5. Taucht ein Feld wieder auf, wiederholt sich ab hier alles: abbrechen und die Generation nennen.
 * Herkunft:  eigenes Projekt (privat): GameOfLife/GameOfLife.java (Java; hier nach C++ übertragen).
 *            Abweichung: unordered_map vom Feld auf die Generation statt Vergleich mit der ganzen Historie;
 *            ein zusammenhängender Puffer statt Feld von Feldern.
 * Braucht:   nichts (C++20). Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra game-of-life-torus-zykluserkennung.cpp -o life && ./life
 *            ./life watch    (zufälliges Feld als Animation im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen), Demo und kurzer Lauf mit "watch"
 */

#include <chrono>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <vector>

// Einstellwerte an einer Stelle oben.
constexpr int kRows = 20;
constexpr int kCols = 50;
constexpr int kMaxGenerations = 1000;
constexpr double kAliveProbability = 0.2;
constexpr auto kFrame = std::chrono::milliseconds(120);

// Ein Feld als EIN zusammenhängender String statt vector<vector<bool>>: eine Speicheranforderung statt einer je Zeile,
// und der String taugt ohne weiteren Code als Schlüssel für die Hash-Tabelle (std::hash<std::string> gibt es schon).
struct Grid {
    int rows = 0, cols = 0;
    std::string cells;                                  // '#' = lebt, '.' = tot

    bool alive(int x, int y) const { return cells[static_cast<std::size_t>(x * cols + y)] == '#'; }
    bool operator==(const Grid&) const = default;
};

// Nachbarn zählen mit Umlauf am Rand.
// (x + dx + rows) % rows: das "+ rows" ist nötig, weil -1 % rows in C++ -1 ergibt und nicht rows - 1.
int count_neighbors(const Grid& g, int x, int y) {
    int count = 0;
    for (int dx = -1; dx <= 1; dx++) {
        for (int dy = -1; dy <= 1; dy++) {
            if (dx == 0 && dy == 0) continue;           // die Zelle selbst ist kein Nachbar
            if (g.alive((x + dx + g.rows) % g.rows, (y + dy + g.cols) % g.cols)) count++;
        }
    }
    return count;
}

// Conways Regeln in einer Zeile: Geburt bei genau 3 Nachbarn, Überleben bei 2 oder 3.
constexpr bool rule(bool alive, int neighbors) { return neighbors == 3 || (alive && neighbors == 2); }

// Immer in ein neues Feld schreiben; `g` ist const und bleibt unberührt. Ändert man das gelesene Feld,
// zählen die Zellen weiter unten schon mit den neuen Nachbarn oben.
Grid next_generation(const Grid& g) {
    Grid next{g.rows, g.cols, std::string(g.cells.size(), '.')};
    for (int x = 0; x < g.rows; x++)
        for (int y = 0; y < g.cols; y++)
            if (rule(g.alive(x, y), count_neighbors(g, x, y))) next.cells[static_cast<std::size_t>(x * g.cols + y)] = '#';
    return next;
}

struct Result {
    int generations = 0;
    std::optional<int> repeats_generation;              // leer = keine Wiederholung gefunden
    bool operator==(const Result&) const = default;
};

// Rechnet, bis sich ein Feld wiederholt oder max_generations erreicht ist. on_frame bekommt jede Generation.
Result run(Grid current, int max_generations, const std::function<void(const Grid&)>& on_frame = {}) {
    // Schlüssel ist nur `cells`: rows/cols ändern sich innerhalb eines Laufs nicht.
    std::unordered_map<std::string, int> seen;
    for (int generation = 0; generation < max_generations; generation++) {
        seen.emplace(current.cells, generation);
        if (on_frame) on_frame(current);
        Grid next = next_generation(current);
        // Der Automat ist deterministisch: gleiches Feld -> gleiche Zukunft. Ein Treffer heißt Endlosschleife.
        if (const auto it = seen.find(next.cells); it != seen.end()) return {generation + 1, it->second};
        current = std::move(next);                      // verschieben statt kopieren
    }
    return {max_generations, std::nullopt};
}

Grid parse(const std::vector<std::string_view>& lines) {
    Grid g{static_cast<int>(lines.size()), static_cast<int>(lines.front().size()), {}};
    for (auto line : lines) g.cells += line;
    return g;
}

std::string render(const Grid& g) {
    std::string out;
    for (int x = 0; x < g.rows; x++) out += g.cells.substr(static_cast<std::size_t>(x * g.cols), static_cast<std::size_t>(g.cols)) + '\n';
    return out;
}

Grid random_grid(int rows, int cols, double alive_probability) {
    std::mt19937 engine{std::random_device{}()};
    std::bernoulli_distribution alive(alive_probability);
    Grid g{rows, cols, std::string(static_cast<std::size_t>(rows * cols), '.')};
    for (char& c : g.cells) if (alive(engine)) c = '#';
    return g;
}

// ------------------------------------------------------------ Demo
// Eigenes Makro statt assert(): assert verschwindet mit -DNDEBUG, die Demo soll immer prüfen.
#define REQUIRE(cond) do { if (!(cond)) { std::cerr << "fehlgeschlagen: " #cond "\n"; std::exit(1); } } while (false)

int main(int argc, char** argv) {
    if (argc > 1 && std::string_view(argv[1]) == "watch") {
        const Result r = run(random_grid(kRows, kCols, kAliveProbability), kMaxGenerations, [](const Grid& g) {
            std::cout << "\x1b[2J\x1b[H" << render(g) << std::flush;   // flush: sonst erscheint das Bild erst, wenn der Puffer voll ist
            std::this_thread::sleep_for(kFrame);
        });
        if (r.repeats_generation) std::cout << "Generation " << r.generations << " gleicht Generation " << *r.repeats_generation << "\n";
        else std::cout << "Keine Wiederholung in " << r.generations << " Generationen\n";
        return 0;
    }

    // Blinker: wechselt zwischen waagrecht und senkrecht, Periode 2.
    const Grid blinker = parse({".....", ".....", ".###.", ".....", "....."});
    REQUIRE(render(next_generation(blinker)) == ".....\n..#..\n..#..\n..#..\n.....\n");
    REQUIRE((run(blinker, 100) == Result{2, 0}));

    // Block: Stillleben, schon die nächste Generation ist gleich.
    REQUIRE((run(parse({"....", ".##.", ".##.", "...."}), 100) == Result{1, 0}));

    // Umlauf: der Blinker liegt über dem Rand (Spalten 4, 0, 1) und verhält sich wie in der Mitte.
    const Grid wrapped = parse({".....", ".....", "##..#", ".....", "....."});
    REQUIRE(count_neighbors(wrapped, 2, 0) == 2);
    REQUIRE(render(next_generation(wrapped)) == ".....\n#....\n#....\n#....\n.....\n");

    // Gleiter auf einem 6x6-Torus: wandert je 4 Generationen ein Feld diagonal, nach 24 ist er wieder am Start.
    const Grid glider = parse({".#....", "..#...", "###...", "......", "......", "......"});
    REQUIRE((run(glider, 100) == Result{24, 0}));
    REQUIRE((run(glider, 3) == Result{3, std::nullopt}));    // Obergrenze greift

    std::cout << "demo ok: Blinker, Block, Umlauf und Gleiter geprüft\n";
}

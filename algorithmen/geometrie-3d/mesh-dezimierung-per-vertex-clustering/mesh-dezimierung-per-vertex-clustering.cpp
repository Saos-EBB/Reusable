/*
 * Mesh verkleinern durch Vertex-Clustering auf einem Gitter
 * Wozu:      Ein Dreiecksnetz (STL) hat zu viele Eckpunkte für den Renderer. Vertex-Clustering legt ein
 *            Würfelgitter über das Modell und fasst alle Eckpunkte in derselben Zelle zu einem zusammen.
 *            Schnell (ein Durchlauf, O(n)), dafür ohne Rücksicht auf Details.
 * Ablauf:    1. Binäres STL lesen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 *            2. Bounding-Box bestimmen; Zellgröße = längste Ausdehnung / grid.
 *            3. Jede Ecke ihrer Zelle zuordnen; Stellvertreter der Zelle = Mittel aller Ecken darin.
 *            4. Dreiecke neu aufbauen; wo zwei oder drei Ecken in derselben Zelle liegen, entfällt das Dreieck.
 *            5. Als binäres STL zurückschreiben.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/cutInHalf.js (JavaScript, hier nach C++ übertragen)
 * Braucht:   C++20 (geprüft mit g++ 13). Setzt eine Little-Endian-Maschine voraus (x86, ARM), siehe read_le.
 * Starten:   g++ -std=c++20 -Wall -Wextra mesh-dezimierung-per-vertex-clustering.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <algorithm>
#include <array>
#include <bit>
#include <cassert>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

static_assert(std::endian::native == std::endian::little, "STL ist Little-Endian; hier fehlt ein Byte-Tausch");

using Point = std::array<float, 3>;

struct Mesh {
    std::vector<Point> vertices;
    std::vector<std::array<std::uint32_t, 3>> faces;  // Indizes in vertices
    double cell_size = 0;
};

// Werte per memcpy aus dem Bytestrom holen. Ein reinterpret_cast<float*>(bytes + p) wäre undefiniertes
// Verhalten (Aliasing) und auf manchen Plattformen ein Absturz, weil die Stelle nicht ausgerichtet ist.
template <typename T>
T read_le(const std::vector<std::uint8_t>& bytes, std::size_t pos) {
    T value;
    std::memcpy(&value, bytes.data() + pos, sizeof(T));
    return value;
}

template <typename T>
void write_le(std::vector<std::uint8_t>& bytes, std::size_t pos, T value) {
    std::memcpy(bytes.data() + pos, &value, sizeof(T));
}

// Dem Kopf ist nicht zu trauen; verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
// Ergebnis: Ecken hintereinander, je drei bilden ein Dreieck.
std::vector<Point> read_binary_stl(const std::vector<std::uint8_t>& bytes) {
    if (bytes.size() < 84) throw std::runtime_error("kein gültiges Binär-STL: zu kurz");
    const std::uint64_t count = read_le<std::uint32_t>(bytes, 80);  // 64 Bit: count * 50 darf nicht überlaufen
    if (bytes.size() != 84 + count * 50)
        throw std::runtime_error("kein gültiges Binär-STL: " + std::to_string(bytes.size()) + " Byte, Kopf meldet " +
                                 std::to_string(count) + " Dreiecke");
    std::vector<Point> corners;
    corners.reserve(count * 3);
    for (std::uint64_t t = 0; t < count; ++t) {
        const std::size_t base = 84 + t * 50 + 12;  // +12: Normale überspringen
        for (std::size_t c = 0; c < 3; ++c)
            corners.push_back({read_le<float>(bytes, base + c * 12), read_le<float>(bytes, base + c * 12 + 4),
                               read_le<float>(bytes, base + c * 12 + 8)});
    }
    return corners;
}

// Kern des Musters. grid = Zellen entlang der LÄNGSTEN Achse.
// Die Zellgröße kommt aus der eigenen Ausdehnung des Netzes, darum bedeutet grid = 64 bei jedem Modell dasselbe,
// egal in welcher Einheit die Datei vorliegt. Vorher NICHT zentrieren oder skalieren.
// Es gibt keinen Zielwert für die Vertex-Zahl: grid wählen, Ergebnis ansehen, nachstellen.
Mesh decimate(const std::vector<Point>& corners, double grid) {
    std::array<double, 3> lo, hi;
    lo.fill(std::numeric_limits<double>::infinity());
    hi.fill(-std::numeric_limits<double>::infinity());
    for (const Point& v : corners)
        for (std::size_t k = 0; k < 3; ++k) {
            lo[k] = std::min<double>(lo[k], v[k]);
            hi[k] = std::max<double>(hi[k], v[k]);
        }
    const double extent = std::max({hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]});
    if (!(extent > 0)) throw std::runtime_error("alle Ecken liegen auf einem Punkt (oder das Netz ist leer)");
    const double cell_size = extent / grid;

    struct Cell {
        double sum[3] = {0, 0, 0};
        int count = 0;
        std::int64_t vertex_index = -1;
    };
    using Key = std::array<std::int64_t, 3>;
    // std::map, weil std::array ab Werk vergleichbar, aber nicht hashbar ist. Für sehr große Netze lohnt
    // std::unordered_map mit eigener Hashfunktion.
    std::map<Key, Cell> cells;

    // Durchlauf 1: Ecken je Zelle aufsummieren und sich pro Ecke die Zelle merken. Zeiger auf Map-Elemente
    // bleiben bei std::map auch nach weiteren Einfügungen gültig (bei std::vector wäre das nicht so).
    std::vector<Cell*> cell_of_corner;
    cell_of_corner.reserve(corners.size());
    for (const Point& v : corners) {
        // Die Ecke genau am oberen Rand landet in Zelle "grid" statt "grid - 1"; in einer Map stört das nicht.
        Key key;
        for (std::size_t k = 0; k < 3; ++k) key[k] = static_cast<std::int64_t>(std::floor((v[k] - lo[k]) / cell_size));
        Cell& cell = cells[key];
        for (std::size_t k = 0; k < 3; ++k) cell.sum[k] += v[k];
        ++cell.count;
        cell_of_corner.push_back(&cell);
    }

    // Durchlauf 2: Dreiecke neu aufbauen. Zwei Ecken in derselben Zelle -> Dreieck entfällt (das ist die Verkleinerung).
    Mesh mesh;
    mesh.cell_size = cell_size;
    for (std::size_t t = 0; t + 2 < cell_of_corner.size(); t += 3) {
        Cell* tri[3] = {cell_of_corner[t], cell_of_corner[t + 1], cell_of_corner[t + 2]};
        if (tri[0] == tri[1] || tri[1] == tri[2] || tri[0] == tri[2]) continue;
        std::array<std::uint32_t, 3> face{};
        for (std::size_t c = 0; c < 3; ++c) {
            Cell& cell = *tri[c];
            if (cell.vertex_index < 0) {
                cell.vertex_index = static_cast<std::int64_t>(mesh.vertices.size());
                // Stellvertreter = MITTEL der Ecken, nicht die Zellmitte: das Mittel liegt an der echten Oberfläche.
                mesh.vertices.push_back({static_cast<float>(cell.sum[0] / cell.count), static_cast<float>(cell.sum[1] / cell.count),
                                         static_cast<float>(cell.sum[2] / cell.count)});
            }
            face[c] = static_cast<std::uint32_t>(cell.vertex_index);
        }
        mesh.faces.push_back(face);
    }
    if (mesh.faces.empty()) throw std::runtime_error("grid ist zu grob: alle Dreiecke sind zusammengefallen");
    return mesh;
}

// Normale und Attribut bleiben 0 (der vector wird genullt angelegt).
std::vector<std::uint8_t> write_binary_stl(const Mesh& mesh, const std::string& header) {
    std::vector<std::uint8_t> bytes(84 + mesh.faces.size() * 50, 0);
    std::memcpy(bytes.data(), header.data(), std::min<std::size_t>(header.size(), 80));
    write_le(bytes, 80, static_cast<std::uint32_t>(mesh.faces.size()));
    for (std::size_t f = 0; f < mesh.faces.size(); ++f) {
        const std::size_t base = 84 + f * 50 + 12;
        for (std::size_t c = 0; c < 3; ++c)
            for (std::size_t k = 0; k < 3; ++k) write_le(bytes, base + (c * 3 + k) * 4, mesh.vertices[mesh.faces[f][c]][k]);
    }
    return bytes;
}

// ---- Demo ----
// Gewellte Fläche aus n x n Quadraten (je zwei Dreiecke), 0.25 Einheiten Kantenlänge.
std::vector<Point> make_test_mesh(int n, float scale) {
    const int offsets[6][2] = {{0, 0}, {1, 0}, {1, 1}, {0, 0}, {1, 1}, {0, 1}};
    std::vector<Point> corners;
    for (int i = 0; i < n; ++i)
        for (int j = 0; j < n; ++j)
            for (const auto& o : offsets) {
                const int a = i + o[0], b = j + o[1];
                corners.push_back({a * 0.25f * scale, b * 0.25f * scale, ((a * 7 + b * 3) % 5) * 0.1f * scale});
            }
    return corners;
}

int main() {
    const auto mesh = make_test_mesh(40, 1);  // 3200 Dreiecke, 1681 Eckpunkte, Ausdehnung 10
    const Mesh small = decimate(mesh, 8);     // Zellgröße 1.25
    assert(small.cell_size == 1.25);
    assert(small.vertices.size() == 81);      // 9 x 9 Zellen
    assert(small.faces.size() == 128);
    for (const auto& f : small.faces) assert(f[0] != f[1] && f[1] != f[2] && f[0] != f[2]);  // nichts Entartetes

    // Dasselbe Modell in anderer Einheit (x 1024) ergibt dieselbe Zerlegung.
    assert(decimate(make_test_mesh(40, 1024), 8).faces == small.faces);
    // Feineres Gitter -> mehr bleibt übrig.
    assert(decimate(mesh, 20).vertices.size() > small.vertices.size());

    // Schreiben und wieder lesen.
    auto stl = write_binary_stl(small, "demo");
    assert(stl.size() == 84 + 128 * 50);
    assert(read_binary_stl(stl).size() == 128 * 3);
    stl.pop_back();  // abgeschnittene Datei
    bool thrown = false;
    try { read_binary_stl(stl); } catch (const std::runtime_error&) { thrown = true; }
    assert(thrown);
    std::cout << "ok: 3200 -> " << small.faces.size() << " Dreiecke, 1681 -> " << small.vertices.size() << " Vertices\n";
}

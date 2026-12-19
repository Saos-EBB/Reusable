/*
 * STL (binär und ASCII) lesen und in ein indiziertes Mesh umwandeln
 *
 * Wozu:      Eine .stl speichert jedes Dreieck als drei rohe Koordinaten-Tripel. Eine Ecke, an der
 *            sechs Dreiecke hängen, steht sechsmal in der Datei. Renderer wollen ein indiziertes
 *            Mesh: jede Ecke einmal (vertices), Dreiecke als Indizes darauf (faces).
 * Ablauf:    1. Datei binär lesen (std::ios::binary).
 *            2. Binär oder ASCII? Über die Dateigröße entscheiden, nicht über den Header.
 *            3. Dreiecke lesen, Normalen überspringen.
 *            4. Bounding-Box bestimmen, zentrieren, einheitlich skalieren, optional z spiegeln.
 *            5. Ecken auf ein Raster runden und über eine Map auf Indizes abbilden.
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/stl2model.js, dort JavaScript (Node)
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o stl stl-lesen-und-vertices-verschweissen.cpp && ./stl [datei.stl]
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

using Vec3 = std::array<double, 3>;
using Triangle = std::array<Vec3, 3>;

struct Mesh {
    std::vector<Vec3> vertices;
    std::vector<std::array<int, 3>> faces;
};

constexpr size_t kHeaderBytes = 84;   // 80 Byte Freitext + uint32 Dreieckszahl
constexpr size_t kTriangleBytes = 50; // 12 Floats (Normale + 3 Ecken) + 2 Byte Attribut

// memcpy statt Zeiger-Cast (*(float*)p): der Cast verletzt die Aliasing-Regeln und scheitert auf
// Plattformen, die ausgerichtete Zugriffe verlangen. Setzt eine Little-Endian-Maschine voraus
// (x86, ARM im Normalbetrieb), denn STL ist Little-Endian.
template <typename T>
static T read_le(const std::string& data, size_t offset) {
    T value;
    std::memcpy(&value, data.data() + offset, sizeof value);
    return value;
}

std::vector<Triangle> parse_stl(const std::string& data) {
    // Dem Header ist nicht zu trauen: auch binäre Dateien beginnen oft mit "solid", und manche
    // melden eine falsche Dreieckszahl. Verlässlich ist nur 84 + 50 * Anzahl == Dateigröße.
    uint64_t count = data.size() >= kHeaderBytes ? read_le<uint32_t>(data, 80) : 0;
    std::vector<Triangle> triangles;

    if (data.size() >= kHeaderBytes && data.size() == kHeaderBytes + count * kTriangleBytes) {
        triangles.resize(count);
        for (size_t i = 0; i < count; ++i) {
            size_t p = kHeaderBytes + i * kTriangleBytes + 12; // +12: Normale überspringen
            for (size_t j = 0; j < 9; ++j) triangles[i][j / 3][j % 3] = read_le<float>(data, p + j * 4);
        }
    } else if (data.substr(0, 4096).find("facet") != std::string::npos) {
        // Alle "vertex x y z"-Zeilen sammeln und in Dreierpakete schneiden.
        std::vector<Vec3> corners;
        std::istringstream lines(data);
        for (std::string line; std::getline(lines, line);) {
            std::istringstream fields(line);
            std::string keyword;
            Vec3 corner;
            if (fields >> keyword && keyword == "vertex" && fields >> corner[0] >> corner[1] >> corner[2]) {
                corners.push_back(corner);
            }
        }
        for (size_t i = 0; i + 2 < corners.size(); i += 3) triangles.push_back({corners[i], corners[i + 1], corners[i + 2]});
    } else {
        // Lieber abbrechen als still Müll liefern.
        throw std::runtime_error("weder binäres noch ASCII-STL");
    }
    if (triangles.empty()) throw std::runtime_error("keine Dreiecke enthalten");
    return triangles;
}

// size:  halbe Ausdehnung des Ergebnisses (1.2 = Modell reicht von -1.2 bis +1.2)
// steps: Rasterschritte pro Einheit; 1000 = auf drei Nachkommastellen runden
Mesh weld(const std::vector<Triangle>& triangles, double size = 1.2, bool flip_z = true, int steps = 1000) {
    Vec3 lo{INFINITY, INFINITY, INFINITY}, hi{-INFINITY, -INFINITY, -INFINITY};
    for (const Triangle& triangle : triangles) {
        for (const Vec3& corner : triangle) {
            for (size_t k = 0; k < 3; ++k) {
                lo[k] = std::min(lo[k], corner[k]);
                hi[k] = std::max(hi[k], corner[k]);
            }
        }
    }
    Vec3 mid;
    double max_half = 0;
    for (size_t k = 0; k < 3; ++k) {
        mid[k] = (lo[k] + hi[k]) / 2;
        max_half = std::max(max_half, (hi[k] - lo[k]) / 2);
    }
    // Ein einziger Faktor für alle Achsen, sonst würde das Modell verzerrt.
    double scale = max_half > 0 ? size / max_half : 1;
    Vec3 sign{1, 1, flip_z ? -1.0 : 1.0};

    // Schlüssel sind die ganzzahligen Rasterkoordinaten. Damit entfällt jeder Float-Vergleich mit
    // Toleranz. std::map, weil std::array von Haus aus "<" kann; für std::unordered_map müsste
    // man erst eine Hash-Funktion schreiben. Bei Millionen Ecken lohnt sich das.
    Mesh mesh;
    std::map<std::array<int64_t, 3>, int> index_by_point;
    for (const Triangle& triangle : triangles) {
        std::array<int, 3> face{};
        for (size_t c = 0; c < 3; ++c) {
            std::array<int64_t, 3> grid{};
            for (size_t k = 0; k < 3; ++k) grid[k] = std::llround((triangle[c][k] - mid[k]) * scale * sign[k] * steps);
            // try_emplace fügt nur ein, wenn der Schlüssel neu ist, und sagt, ob es das getan hat.
            auto [it, inserted] = index_by_point.try_emplace(grid, static_cast<int>(mesh.vertices.size()));
            if (inserted) {
                mesh.vertices.push_back({double(grid[0]) / steps, double(grid[1]) / steps, double(grid[2]) / steps});
            }
            face[c] = it->second;
        }
        mesh.faces.push_back(face);
    }
    return mesh;
}

int main(int argc, char** argv) {
    if (argc > 1) {
        // std::ios::binary: sonst werden unter Windows Zeilenenden umgeschrieben und die Floats zerstört.
        std::ifstream file(argv[1], std::ios::binary);
        std::string data((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        Mesh mesh = weld(parse_stl(data));
        std::cout << mesh.faces.size() * 3 << " rohe Ecken -> " << mesh.vertices.size() << "\n";
        return 0;
    }

    // Tetraeder: 4 Dreiecke, 12 rohe Ecken, aber nur 4 verschiedene.
    const Vec3 v0{0, 0, 0}, v1{2, 0, 0}, v2{0, 2, 0}, v3{0, 0, 4};
    const std::vector<Triangle> tetra{{v0, v2, v1}, {v0, v1, v3}, {v1, v2, v3}, {v0, v3, v2}};

    std::string binary(kHeaderBytes + tetra.size() * kTriangleBytes, '\0');
    binary.replace(0, 5, "solid"); // der Header lügt absichtlich: sieht aus wie ASCII
    uint32_t count = static_cast<uint32_t>(tetra.size());
    std::memcpy(binary.data() + 80, &count, 4);
    std::ostringstream ascii;
    ascii << "solid demo\n";
    for (size_t i = 0; i < tetra.size(); ++i) {
        ascii << "facet normal 0 0 0\nouter loop\n";
        for (size_t c = 0; c < 3; ++c) {
            for (size_t k = 0; k < 3; ++k) {
                float value = static_cast<float>(tetra[i][c][k]);
                std::memcpy(binary.data() + kHeaderBytes + i * kTriangleBytes + 12 + (c * 3 + k) * 4, &value, 4);
            }
            ascii << "vertex " << tetra[i][c][0] << ' ' << tetra[i][c][1] << ' ' << tetra[i][c][2] << "\n";
        }
        ascii << "endloop\nendfacet\n";
    }
    ascii << "endsolid demo\n";

    for (const std::string& data : {binary, ascii.str()}) {
        auto triangles = parse_stl(data);
        assert(triangles.size() == 4);
        Mesh mesh = weld(triangles);
        assert(mesh.vertices.size() == 4); // 12 rohe Ecken werden zu 4
        assert((mesh.faces == std::vector<std::array<int, 3>>{{0, 1, 2}, {0, 2, 3}, {2, 1, 3}, {0, 3, 1}}));
        // Mitte (1,1,2), größte halbe Ausdehnung 2 -> Faktor 0.6; z gespiegelt.
        assert((mesh.vertices[0] == Vec3{-0.6, -0.6, 1.2}));
    }

    bool rejected = false;
    try {
        parse_stl(binary.substr(0, 100)); // abgeschnittene Datei
    } catch (const std::runtime_error&) {
        rejected = true;
    }
    assert(rejected);
    std::cout << "ok\n";
}

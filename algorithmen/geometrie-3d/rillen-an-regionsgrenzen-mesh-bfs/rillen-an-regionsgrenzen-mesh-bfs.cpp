/*
 * Rillen entlang von Regionsgrenzen auf einem Mesh: Abstand per BFS über die Kanten, Profil cos² (C++-Fassung)
 *
 * Wozu:      Ein Modell ist in Regionen eingeteilt (Bausatz-Teile, Länder, Zonen). Die Grenzen sollen als
 *            weiche Rille sichtbar werden, die genau der Grenze folgt. Dazu braucht jeder Eckpunkt seinen
 *            Abstand zur nächsten Grenze, gemessen über die Fläche.
 * Ablauf:    1. Nachbarliste je Eckpunkt aus den Dreiecken.
 *            2. Saat: Eckpunkte mit einem Nachbarn anderer Region (Abstand 0).
 *            3. Multi-source BFS, nur in der eigenen Region, nur bis `width` Kanten.
 *            4. Entlang der negativen Normale eindrücken: Tiefe * cos²(d / (width + 1) * π/2).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript mit three.js, hier nach C++ übertragen)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra rillen-an-regionsgrenzen-mesh-bfs.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung
 *
 * Abstand in Kanten statt in Metern: bei gleichmäßigem Netz reicht das, ohne Prioritätswarteschlange.
 * Bei sehr ungleichen Kantenlängen Dijkstra nehmen. Das Netz muss verschweißt sein (gemeinsame Ecken).
 */
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <limits>
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

constexpr double INF = std::numeric_limits<double>::infinity();
const double PI = std::acos(-1.0);

struct RegionMesh {
    std::vector<double> positions; // x, y, z je Eckpunkt (wird verändert)
    std::vector<int> indices;
    std::vector<int> region; // Region je Eckpunkt
};

/** Flächengewichtete Eckpunkt-Normalen (Summe der Dreiecks-Kreuzprodukte, dann normiert). */
std::vector<double> vertexNormals(const std::vector<double>& p, const std::vector<int>& indices) {
    std::vector<double> n(p.size(), 0.0);
    for (size_t t = 0; t + 2 < indices.size(); t += 3) {
        size_t a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
        double ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
        double vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
        double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        for (size_t i : {a, b, c}) { n[i] += cx; n[i + 1] += cy; n[i + 2] += cz; }
    }
    for (size_t i = 0; i < n.size(); i += 3) {
        double len = std::sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]);
        if (len == 0) len = 1;
        n[i] /= len; n[i + 1] /= len; n[i + 2] /= len;
    }
    return n;
}

/** Abstand jedes Eckpunkts zur nächsten Regionsgrenze in Kanten; INF = weiter als width. */
std::vector<double> borderDistance(const RegionMesh& mesh, int width) {
    size_t count = mesh.positions.size() / 3;
    std::vector<std::vector<int>> adj(count);
    for (size_t t = 0; t + 2 < mesh.indices.size(); t += 3) {
        int a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
        adj[a].insert(adj[a].end(), {b, c}); // Doppelte stören nicht
        adj[b].insert(adj[b].end(), {a, c});
        adj[c].insert(adj[c].end(), {a, b});
    }
    std::vector<double> dist(count, INF);
    std::vector<int> queue;
    for (size_t a = 0; a < count; a++) {
        bool border = std::any_of(adj[a].begin(), adj[a].end(), [&](int b) { return mesh.region[b] != mesh.region[a]; });
        if (border) { dist[a] = 0; queue.push_back(static_cast<int>(a)); }
    }
    // vector als Warteschlange mit Lesezeiger (std::queue ginge auch).
    for (size_t head = 0; head < queue.size(); head++) {
        int a = queue[head];
        if (dist[a] >= width) continue;
        for (int b : adj[a]) {
            // Nur in der eigenen Region weiter: jede Seite der Grenze bekommt ihre eigene Rillenhälfte.
            if (mesh.region[b] == mesh.region[a] && dist[b] > dist[a] + 1) { dist[b] = dist[a] + 1; queue.push_back(b); }
        }
    }
    return dist;
}

/** Rillen eindrücken; liefert den Abstand je Eckpunkt. */
std::vector<double> carveSeams(RegionMesh& mesh, double depth, int width) {
    std::vector<double> dist = borderDistance(mesh, width);
    std::vector<double> nrm = vertexNormals(mesh.positions, mesh.indices); // Normalen VOR dem Eindrücken
    auto& p = mesh.positions;
    for (size_t i = 0; i < dist.size(); i++) {
        if (!(dist[i] <= width)) continue;
        double c = std::cos(dist[i] / (width + 1) * PI / 2);
        double s = depth * c * c;
        p[i * 3] -= nrm[i * 3] * s;
        p[i * 3 + 1] -= nrm[i * 3 + 1] * s;
        p[i * 3 + 2] -= nrm[i * 3 + 2] * s;
    }
    return dist;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

int main() {
    // Ebene aus N x N Eckpunkten (Normale +z). Region: drei Streifen, die Grenze dazwischen verläuft schräg.
    const int N = 24;
    RegionMesh mesh;
    mesh.positions.assign(N * N * 3, 0.0);
    mesh.region.assign(N * N, 0);
    for (int y = 0; y < N; y++)
        for (int x = 0; x < N; x++) {
            int i = y * N + x;
            mesh.positions[i * 3] = x;
            mesh.positions[i * 3 + 1] = y;
            double k = x + y / 2.0;
            mesh.region[i] = k < 9 ? 0 : k < 20 ? 1 : 2;
        }
    for (int y = 0; y < N - 1; y++)
        for (int x = 0; x < N - 1; x++) {
            int i = y * N + x;
            mesh.indices.insert(mesh.indices.end(), {i, i + 1, i + N + 1, i, i + N + 1, i + N}); // gegen den Uhrzeigersinn: Normale +z
        }
    const int WIDTH = 3;
    const double DEPTH = 1;
    std::vector<double> dist = carveSeams(mesh, DEPTH, WIDTH);
    const auto& positions = mesh.positions;

    const std::string shades = "@%#*+=-:. ";
    for (int y = 0; y < N; y += 2) {
        std::string row;
        for (int x = 0; x < N; x++) {
            double z = positions[(y * N + x) * 3 + 2];
            row += shades[std::min(9, static_cast<int>(std::floor((z + DEPTH) * 9.99)))];
        }
        std::cout << row << "\n";
    }

    int seeds = 0, touched = 0;
    for (int i = 0; i < N * N; i++) {
        double z = positions[i * 3 + 2];
        if (dist[i] == 0) { seeds++; check(std::abs(z + DEPTH) < 1e-12, "an der Grenze volle Tiefe"); }
        if (dist[i] > WIDTH) check(z == 0, "außerhalb der Breite unverändert");
        if (z != 0) touched++;
    }
    // Profil: Abstand 0..3 ergibt Tiefen 1, cos²(π/8), cos²(π/4), cos²(3π/8), danach 0. Streng fallend.
    std::array<double, 4> profile{};
    for (int d = 0; d < 4; d++) {
        double c = std::cos(static_cast<double>(d) / (WIDTH + 1) * PI / 2);
        profile[d] = c * c;
    }
    std::array<int, 4> perDistance{};
    for (int i = 0; i < N * N; i++) {
        double d = dist[i];
        if (d <= WIDTH) {
            int di = static_cast<int>(d);
            perDistance[di]++;
            check(std::abs(-positions[i * 3 + 2] - profile[di]) < 1e-12, "cos²-Profil");
        }
    }
    check(std::all_of(perDistance.begin(), perDistance.end(), [](int c) { return c > 0; }) && profile[0] > profile[1] &&
              profile[2] > profile[3],
          "alle Abstände kommen vor, weich auslaufend");
    // Jede Seite hat ihre eigene Rillenhälfte: Saaten in beiden Regionen einer Grenze.
    std::set<int> seedRegions;
    for (int i = 0; i < N * N; i++)
        if (dist[i] == 0) seedRegions.insert(mesh.region[i]);
    check(seedRegions.size() == 3, "Saaten in allen Regionen");
    std::cout << "seeds=" << seeds << " touched=" << touched << " perDistance=" << perDistance[0] << ","
              << perDistance[1] << "," << perDistance[2] << "," << perDistance[3] << "\n";
    std::cout << "ok\n";
}

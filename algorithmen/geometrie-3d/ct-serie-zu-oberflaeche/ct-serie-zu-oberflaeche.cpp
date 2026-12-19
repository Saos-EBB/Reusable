/*
 * CT-Volumen per Schwellwert in eine STL-Oberfläche wandeln (Kern des Verfahrens, ohne DICOM-Leser)
 * Wozu:      Ein CT ist ein Stapel Graustufenbilder, kein 3D-Modell. Alles, was dichter ist als ein Schwellwert
 *            (z. B. Knochen ab etwa 300 Hounsfield), wird zum Körper, dessen Hülle als Dreiecksnetz in ein STL geht.
 *            Diese Fassung zeigt die drei Rechenschritte auf einem Volumen im Speicher. Das Einlesen der
 *            DICOM-Dateien steht nur in der Python-Fassung (ct-serie-zu-oberflaeche.py).
 * Ablauf:    1. Volumen = Schichten gleicher Größe mit Rohwerten; Schwelle roh = (HU - Intercept) / Slope.
 *            2. Optional nur die größte zusammenhängende Struktur behalten (Flutfüllung, 6 Nachbarn), damit
 *               Tisch und Kopfstütze wegfallen.
 *            3. Marching Tetrahedra: jede Gitterzelle in 6 Tetraeder teilen, pro Tetraeder die Schnittfläche bilden.
 *            4. Binäres STL erzeugen (80 Byte Kopf, uint32 Anzahl, 50 Byte je Dreieck).
 * Herkunft:  eigenes Projekt (privat): .idea/html5canvasAnimations/2model/dcm2stl.py (Python, hier nach C++ übertragen)
 * Braucht:   C++20 (geprüft mit g++ 13); Little-Endian-Maschine
 * Starten:   g++ -std=c++20 -Wall -Wextra ct-serie-zu-oberflaeche.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo (künstliches Volumen)
 *
 * Grenzen:   Nur CT (kalibrierte Skala), nicht MR. Die Dreiecke sind nicht einheitlich orientiert und tragen
 *            keine Normalen.
 */
#include <algorithm>
#include <array>
#include <bit>
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <map>
#include <utility>
#include <vector>

static_assert(std::endian::native == std::endian::little, "STL ist Little-Endian; hier fehlt ein Byte-Tausch");

struct Volume {
    std::size_t width = 0, height = 0, depth = 0;
    std::vector<float> values;  // alle Schichten hintereinander: values[(k * height + y) * width + x]
    std::vector<double> zs;     // z-Position jeder Schicht in mm (aus der Datei, nicht aus dem Index)
    double dx = 1, dy = 1;      // Voxelbreite in mm

    float at(std::size_t x, std::size_t y, std::size_t k) const { return values[(k * height + y) * width + x]; }
};

using Point = std::array<double, 3>;
using Triangle = std::array<Point, 3>;

struct ComponentStats {
    std::size_t parts = 0, kept = 0;
};

// Setzt alles über der Schwelle, was nicht zur größten Struktur gehört, auf air_value. Ändert das Volumen.
// air_value ist der Rohwert von Luft (-1000 HU), nicht irgendein sehr negativer Wert: er geht in die
// Interpolation ein, wenn eine Zelle eine behaltene und eine verworfene Ecke hat.
ComponentStats keep_largest_component(Volume& vol, float threshold, float air_value) {
    const std::size_t w = vol.width, h = vol.height, nz = vol.depth, plane = w * h;
    std::vector<std::uint32_t> label(vol.values.size(), 0);  // 0 = noch nicht besucht
    std::vector<std::size_t> sizes{0};
    std::vector<std::size_t> stack;

    for (std::size_t start = 0; start < label.size(); ++start) {
        if (label[start] != 0 || vol.values[start] < threshold) continue;
        const auto id = static_cast<std::uint32_t>(sizes.size());
        std::size_t count = 0;
        label[start] = id;
        stack.push_back(start);
        // Flutfüllung mit eigenem Stapel statt Rekursion: eine große Struktur sprengt sonst den Aufrufstapel.
        while (!stack.empty()) {
            const std::size_t i = stack.back();
            stack.pop_back();
            ++count;
            const std::size_t x = i % w, y = (i / w) % h, k = i / plane;
            auto visit = [&](std::size_t n) {
                if (label[n] == 0 && vol.values[n] >= threshold) {
                    label[n] = id;  // beim EINLEGEN markieren, sonst landet ein Voxel mehrfach im Stapel
                    stack.push_back(n);
                }
            };
            // Die Randprüfung muss VOR dem Rechnen stehen: i - 1 bei i == 0 liefe bei size_t auf einen Riesenwert über.
            if (x > 0) visit(i - 1);
            if (x + 1 < w) visit(i + 1);
            if (y > 0) visit(i - w);
            if (y + 1 < h) visit(i + w);
            if (k > 0) visit(i - plane);
            if (k + 1 < nz) visit(i + plane);
        }
        sizes.push_back(count);
    }
    if (sizes.size() == 1) return {};
    const auto best = static_cast<std::uint32_t>(std::max_element(sizes.begin(), sizes.end()) - sizes.begin());
    for (std::size_t i = 0; i < label.size(); ++i)
        if (label[i] != 0 && label[i] != best) vol.values[i] = air_value;
    return {sizes.size() - 1, sizes[best]};
}

// Jeder Würfel wird in 6 Tetraeder zerlegt, die alle die Raumdiagonale 0-6 teilen. Warum nicht Marching Cubes:
// dort braucht man eine Tabelle mit 256 Fällen, einige davon mehrdeutig (falsch gewählt = Löcher). Ein Tetraeder
// hat nur drei Fälle. Weil alle Würfel dieselbe Diagonale nehmen, passen Nachbarzellen lückenlos zusammen.
// Preis: etwa doppelt so viele Dreiecke.
constexpr std::size_t kCubeCorners[8][3] = {{0, 0, 0}, {1, 0, 0}, {1, 1, 0}, {0, 1, 0}, {0, 0, 1}, {1, 0, 1}, {1, 1, 1}, {0, 1, 1}};
constexpr std::size_t kTetrahedra[6][4] = {{0, 1, 2, 6}, {0, 2, 3, 6}, {0, 3, 7, 6}, {0, 7, 4, 6}, {0, 4, 5, 6}, {0, 5, 1, 6}};

std::vector<Triangle> marching_tetrahedra(const Volume& vol, float threshold) {
    std::vector<Triangle> out;
    std::array<double, 8> f{};
    std::array<Point, 8> pts{};

    // Punkt auf der Kante i -> o, an dem der Wert genau die Schwelle trifft. Immer von innen nach außen rechnen:
    // so liefert dieselbe Kante in jeder Nachbarzelle bitgleich denselben Punkt, und die Fläche bleibt dicht.
    auto cut = [&](std::size_t i, std::size_t o) -> Point {
        const double t = f[i] / (f[i] - f[o]);
        const Point &a = pts[i], &b = pts[o];
        return {a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])};
    };
    // Liegt eine Ecke GENAU auf der Schwelle, fallen Schnittpunkte zusammen. Dreiecke ohne Fläche weglassen.
    auto emit = [&](const Point& a, const Point& b, const Point& c) {
        if (a == b || b == c || a == c) return;
        out.push_back({a, b, c});
    };

    for (std::size_t k = 0; k + 1 < vol.depth; ++k)
        for (std::size_t y = 0; y + 1 < vol.height; ++y)
            for (std::size_t x = 0; x + 1 < vol.width; ++x) {
                int inside_count = 0;
                for (std::size_t c = 0; c < 8; ++c) {
                    const auto& o = kCubeCorners[c];
                    f[c] = vol.at(x + o[0], y + o[1], k + o[2]) - threshold;  // >= 0 heißt "drin"
                    if (f[c] >= 0) ++inside_count;
                }
                if (inside_count == 0 || inside_count == 8) continue;  // keine Fläche in dieser Zelle (der Normalfall)
                for (std::size_t c = 0; c < 8; ++c) {
                    const auto& o = kCubeCorners[c];
                    pts[c] = {static_cast<double>(x + o[0]) * vol.dx, static_cast<double>(y + o[1]) * vol.dy, vol.zs[k + o[2]]};
                }
                for (const auto& tet : kTetrahedra) {
                    std::size_t in[4], ex[4], n_in = 0, n_ex = 0;
                    for (std::size_t i : tet) (f[i] >= 0 ? in[n_in++] : ex[n_ex++]) = i;
                    if (n_in == 1) {
                        emit(cut(in[0], ex[0]), cut(in[0], ex[1]), cut(in[0], ex[2]));
                    } else if (n_in == 3) {
                        emit(cut(in[0], ex[0]), cut(in[1], ex[0]), cut(in[2], ex[0]));
                    } else if (n_in == 2) {  // zwei drin, zwei draußen: Viereck aus zwei Dreiecken
                        const Point q0 = cut(in[0], ex[0]), q1 = cut(in[0], ex[1]);
                        const Point q2 = cut(in[1], ex[1]), q3 = cut(in[1], ex[0]);
                        emit(q0, q1, q2);
                        emit(q0, q2, q3);
                    }
                }
            }
    return out;
}

// Normale und Attribut bleiben 0. Werte per memcpy in den Bytestrom legen (kein Zeiger-Cast, der wäre wegen
// Aliasing und Ausrichtung undefiniertes Verhalten).
std::vector<std::uint8_t> to_binary_stl(const std::vector<Triangle>& triangles) {
    std::vector<std::uint8_t> bytes(84 + triangles.size() * 50, 0);
    const auto count = static_cast<std::uint32_t>(triangles.size());
    std::memcpy(bytes.data() + 80, &count, 4);
    std::size_t p = 84;
    for (const Triangle& t : triangles) {
        p += 12;
        for (const Point& v : t)
            for (double coord : v) {
                const auto value = static_cast<float>(coord);
                std::memcpy(bytes.data() + p, &value, 4);
                p += 4;
            }
        p += 2;
    }
    return bytes;
}

// ---- Demo ----
// Künstlicher "Patient": eine Kugel (Knochen) und darüber eine getrennte Platte (Tisch). Rohwerte wie bei einem
// CT mit Intercept -1024: roh = HU + 1024.
Volume make_test_volume() {
    Volume vol;
    vol.width = 24, vol.height = 24, vol.depth = 20;
    for (int k = 0; k < 20; ++k) {
        vol.zs.push_back(k * 1.5);
        for (int y = 0; y < 24; ++y)
            for (int x = 0; x < 24; ++x) {
                const int d2 = (x - 12) * (x - 12) + (y - 12) * (y - 12) + (k - 9) * (k - 9);
                const bool table = k == 18 && x >= 4 && x <= 19 && y >= 4 && y <= 19;
                vol.values.push_back(table ? 1500.f : static_cast<float>(std::max(0, 2000 - 12 * d2)));
            }
    }
    return vol;
}

// Geschlossene Fläche: jede Kante gehört zu einer geraden Zahl von Dreiecken (normalerweise genau zwei).
bool is_closed(const std::vector<Triangle>& triangles) {
    std::map<std::pair<Point, Point>, int> edges;
    for (const Triangle& t : triangles)
        for (std::size_t i = 0; i < 3; ++i) ++edges[std::minmax(t[i], t[(i + 1) % 3])];
    return std::all_of(edges.begin(), edges.end(), [](const auto& e) { return e.second % 2 == 0; });
}

int main() {
    const float intercept = -1024, slope = 1;
    const float threshold = (300 - intercept) / slope;  // einmal die Schwelle umrechnen statt jedes Voxel
    const float air = (-1000 - intercept) / slope;
    assert(threshold == 1324);

    Volume vol = make_test_volume();
    const auto with_table = marching_tetrahedra(vol, threshold);
    assert(with_table.size() == 10680);

    const ComponentStats stats = keep_largest_component(vol, threshold, air);
    assert(stats.parts == 2 && stats.kept == 1791);
    const auto triangles = marching_tetrahedra(vol, threshold);
    assert(triangles.size() == 6336);
    assert(is_closed(triangles) && is_closed(with_table));
    double z_max = 0;
    for (const Triangle& t : triangles)
        for (const Point& p : t) z_max = std::max(z_max, p[2]);
    assert(z_max < 17 * 1.5);  // die Platte bei z = 27 mm ist weg

    assert(to_binary_stl(triangles).size() == 84 + 50 * 6336);
    std::cout << "ok: " << triangles.size() << " Dreiecke (mit Tisch " << with_table.size() << ")\n";
}

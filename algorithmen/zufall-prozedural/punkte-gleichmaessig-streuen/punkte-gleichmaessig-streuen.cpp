/*
 * Punkte gleichmäßig auf einer Mesh-Oberfläche verteilen (Mindestabstand, fester Seed)
 *
 * Wozu:      Eine Oberfläche als Punktwolke zeichnen (oder Gras, Bäume, Partikel darauf setzen). Rein
 *            zufällige Punkte klumpen und lassen Löcher. Mit Mindestabstand ("Dart Throwing", ergibt
 *            eine Poisson-Disk-Verteilung) wirkt die Fläche gleichmäßig; mit festem Seed sitzen die
 *            Punkte bei jedem Lauf an derselben Stelle.
 * Ablauf:    1. Fläche jedes Dreiecks ausrechnen und aufsummieren (kumulierte Flächen).
 *            2. Pro Wurf: Dreieck proportional zur Fläche wählen (std::lower_bound in den kumulierten Flächen).
 *            3. Gleichverteilten Punkt im Dreieck bestimmen (baryzentrische Gewichte mit Wurzel-Trick).
 *            4. Im Gitter (Zellgröße = Abstand) die 27 Nachbarzellen absuchen: liegt schon ein Punkt
 *               näher als spacing auf derselben Seite der Fläche, wird der Wurf verworfen.
 *            5. Sonst behalten und ins Gitter eintragen. Ende bei Obergrenze der Punkte oder der Würfe.
 * Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (mulberry, scatter), Nutzung src/ct/skull.ts
 *            (dort TypeScript mit interpolierten Vertex-Normalen; hier genügt die Dreiecks-Normale)
 * Braucht:   nichts außer der Standardbibliothek (geprüft mit g++ 13, C++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra punkte-gleichmaessig-streuen.cpp -o scatter && ./scatter
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen; Ausgabezeile stimmt
 *            mit der TypeScript-, Java- und Python-Fassung überein
 *
 * Zum Zeichnen (nicht Teil dieser Datei): Das Mesh zusätzlich NUR in den Tiefenpuffer zeichnen
 * (glColorMask aus), dann verdeckt die Vorderwand die Punkte der Rückwand. Farbe je Region als
 * Uniform, dann ist ein Highlight nur ein Uniform-Update. Ausgeführt (three.js, mit polygonOffset, Schnitt
 * und mitwanderndem Okkluder) in gamedev/partikel-shader/punktwolke-schnitt-und-tiefen-okkluder.
 */

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <limits>
#include <unordered_map>
#include <vector>

struct Mesh {
    std::vector<double> positions; // x, y, z je Vertex
    std::vector<int> indices;      // drei Vertex-Nummern je Dreieck
};

struct Dot {
    double x, y, z;
    double nx, ny, nz; // Normale der Fläche an dieser Stelle (Länge 1)
    int triangle;
    bool operator==(const Dot&) const = default;
};

// mulberry32 (siehe Eintrag seed-rng-mulberry32). std::mt19937 hätte auch einen Seed, aber die
// Verteilungen (std::uniform_real_distribution) dürfen je Compiler andere Zahlen liefern. uint32_t
// läuft definiert über, genau das braucht der Algorithmus.
class Mulberry32 {
public:
    explicit Mulberry32(std::uint32_t seed) : state_(seed) {}
    double operator()() {
        state_ += 0x6d2b79f5u;
        std::uint32_t t = state_;
        t = (t ^ (t >> 15)) * (t | 1u);
        t ^= t + (t ^ (t >> 7)) * (t | 61u);
        return (t ^ (t >> 14)) / 4294967296.0;
    }

private:
    std::uint32_t state_;
};

// Drei Zellnummern in 64 Bit packen (je 21 Bit). Reicht für rund ±1 Million Zellen je Achse; darüber
// teilen sich weit entfernte Zellen einen Schlüssel, was nur ein paar überflüssige Vergleiche kostet.
static std::uint64_t cell_key(std::int64_t ix, std::int64_t iy, std::int64_t iz) {
    const std::uint64_t mask = 0x1FFFFF;
    return ((static_cast<std::uint64_t>(ix) & mask) << 42) | ((static_cast<std::uint64_t>(iy) & mask) << 21) |
           (static_cast<std::uint64_t>(iz) & mask);
}

std::vector<Dot> scatter(const Mesh& mesh, double spacing, const std::function<double()>& rand) {
    const auto& pos = mesh.positions;
    const auto& indices = mesh.indices;
    const std::size_t tri_count = indices.size() / 3;
    std::vector<double> cumulative(tri_count); // Fläche aller Dreiecke bis einschließlich t
    std::vector<double> normals(tri_count * 3, 0.0);
    double area = 0;
    for (std::size_t t = 0; t < tri_count; t++) {
        const std::size_t a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
        const double ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
        const double vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        // Kreuzprodukt: seine Länge ist die doppelte Dreiecksfläche, seine Richtung die Normale.
        const double cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
        const double len = std::sqrt(cx * cx + cy * cy + cz * cz);
        area += len / 2;
        cumulative[t] = area;
        if (len > 0) {
            normals[t * 3] = cx / len;
            normals[t * 3 + 1] = cy / len;
            normals[t * 3 + 2] = cz / len;
        }
    }
    std::vector<Dot> dots;
    if (!(area > 0) || !(spacing > 0)) return dots; // auch NaN landet hier

    // Obergrenzen, damit die Schleife sicher endet: Auf eine Fläche passen etwa area / spacing² Punkte;
    // gegen Ende trifft fast jeder Wurf einen belegten Platz, deshalb ist nach 4 Würfen je Platz Schluss.
    const auto cap = static_cast<std::size_t>(std::ceil(1.2 * area / (spacing * spacing))) + 1;
    const std::size_t max_throws = cap * 4;
    dots.reserve(cap);

    // Gitter mit Zellen so breit wie der Abstand: Ein störender Nachbar kann dann nur in der eigenen
    // oder einer der 26 angrenzenden Zellen liegen. Ohne Gitter müsste jeder Wurf gegen ALLE Punkte
    // geprüft werden (quadratisch). Gespeichert werden Nummern, keine Zeiger: Zeiger in einen
    // wachsenden vector würden ungültig.
    std::unordered_map<std::uint64_t, std::vector<std::size_t>> grid;
    const double min_dist2 = spacing * spacing; // Quadrate vergleichen spart die Wurzel

    for (std::size_t i = 0; i < max_throws && dots.size() < cap; i++) {
        // Die Reihenfolge der drei rand()-Aufrufe ist fest: sie zu ändern, verschiebt alle Punkte. Deshalb
        // stehen sie in eigenen Anweisungen (in EINEM Ausdruck wäre die Auswertungsreihenfolge offen).
        // Dreieck wählen: große Dreiecke öfter. lower_bound = erstes t mit cumulative[t] >= target.
        const double target = rand() * area;
        const std::size_t tri = std::min<std::size_t>(
            std::lower_bound(cumulative.begin(), cumulative.end(), target) - cumulative.begin(), tri_count - 1);
        // Punkt im Dreieck. Die WURZEL ist nötig: ohne sie würden sich die Punkte an der Ecke a häufen.
        const double s = std::sqrt(rand());
        const double q = rand();
        const double wa = 1 - s, wb = s * (1 - q), wc = s * q; // drei Gewichte, Summe 1
        const std::size_t a = indices[tri * 3] * 3, b = indices[tri * 3 + 1] * 3, c = indices[tri * 3 + 2] * 3;
        const double x = pos[a] * wa + pos[b] * wb + pos[c] * wc;
        const double y = pos[a + 1] * wa + pos[b + 1] * wb + pos[c + 1] * wc;
        const double z = pos[a + 2] * wa + pos[b + 2] * wb + pos[c + 2] * wc;
        const double nx = normals[tri * 3], ny = normals[tri * 3 + 1], nz = normals[tri * 3 + 2];

        // std::floor, nicht static_cast: der Cast schneidet zur Null hin ab, bei negativen Koordinaten
        // wären die Zellen um 0 sonst doppelt so breit.
        const auto ix = static_cast<std::int64_t>(std::floor(x / spacing));
        const auto iy = static_cast<std::int64_t>(std::floor(y / spacing));
        const auto iz = static_cast<std::int64_t>(std::floor(z / spacing));
        bool free = true;
        for (int dx = -1; dx <= 1 && free; dx++)
            for (int dy = -1; dy <= 1 && free; dy++)
                for (int dz = -1; dz <= 1 && free; dz++) {
                    const auto cell = grid.find(cell_key(ix + dx, iy + dy, iz + dz));
                    if (cell == grid.end()) continue;
                    for (const std::size_t j : cell->second) {
                        const Dot& d = dots[j];
                        const double ex = d.x - x, ey = d.y - y, ez = d.z - z;
                        // Nur Punkte auf DERSELBEN Seite zählen (Normalen zeigen in dieselbe Halbkugel). Bei
                        // einer dünnen Wand lägen Vorder- und Rückseite sonst näher als spacing und eine
                        // Seite bliebe fast leer.
                        if (ex * ex + ey * ey + ez * ez < min_dist2 && d.nx * nx + d.ny * ny + d.nz * nz > 0) {
                            free = false;
                            break;
                        }
                    }
                }
        if (!free) continue;

        grid[cell_key(ix, iy, iz)].push_back(dots.size());
        dots.push_back({x, y, z, nx, ny, nz, static_cast<int>(tri)});
    }
    return dots;
}

// Eigene Prüfung statt assert(): assert verschwindet mit -DNDEBUG.
static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "Prüfung fehlgeschlagen: " << what << "\n";
        std::exit(1);
    }
}

// --- Demo: eine dünne Wand, 2 x 2 groß, Vorderseite bei z = 0, Rückseite bei z = -0.05 ---
int main() {
    const Mesh wall{
        {0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, /* Rückseite */ 0, 0, -0.05, 2, 0, -0.05, 2, 2, -0.05, 0, 2, -0.05},
        // Umlaufsinn bestimmt die Normale: vorne gegen den Uhrzeigersinn (+z), hinten andersherum (-z).
        {0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6}};
    const double spacing = 0.2;

    const std::vector<Dot> dots = scatter(wall, spacing, Mulberry32(42));
    const auto front = std::count_if(dots.begin(), dots.end(), [](const Dot& d) { return d.nz > 0; });
    const auto back = static_cast<long long>(dots.size()) - front;
    // Ganzzahlige Prüfsumme (auf Tausendstel), damit sich die Sprachfassungen vergleichen lassen.
    long long checksum = 0;
    for (const Dot& d : dots) checksum += static_cast<long long>(std::floor(d.x * 1000)) + static_cast<long long>(std::floor(d.y * 1000));
    std::cout << "dots=" << dots.size() << " front=" << front << " back=" << back << " checksum=" << checksum << "\n";

    double closest_same_side = std::numeric_limits<double>::max(), closest_other_side = closest_same_side;
    for (std::size_t i = 0; i < dots.size(); i++)
        for (std::size_t j = i + 1; j < dots.size(); j++) {
            const Dot &a = dots[i], &b = dots[j];
            const double dist = std::hypot(a.x - b.x, a.y - b.y, a.z - b.z);
            if (a.nz * b.nz > 0) closest_same_side = std::min(closest_same_side, dist);
            else closest_other_side = std::min(closest_other_side, dist);
        }
    check(closest_same_side >= spacing, "Mindestabstand auf derselben Seite eingehalten");
    check(closest_other_side < spacing, "Vorder- und Rückseite behindern sich nicht");
    // 4 Flächeneinheiten je Seite: bei Abstand 0.2 passen grob 60 bis 100 Punkte auf jede.
    check(front > 50 && back > 50 && dots.size() <= 241, "plausible Anzahl");
    check(std::all_of(dots.begin(), dots.end(), [](const Dot& d) { return d.x >= 0 && d.x <= 2 && d.y >= 0 && d.y <= 2; }),
          "alle Punkte liegen auf der Fläche");

    check(scatter(wall, spacing, Mulberry32(42)) == dots, "gleicher Seed, gleiche Punkte");
    check(scatter(wall, spacing, Mulberry32(43)).front().x != dots.front().x, "anderer Seed, andere Punkte");
    check(scatter({{0, 0, 0, 1, 0, 0, 2, 0, 0}, {0, 1, 2}}, spacing, Mulberry32(1)).empty(), "entartetes Dreieck: nichts");
    std::cout << "ok\n";
}

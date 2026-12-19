/*
 * Aus einer 2D-Maske eine aufgeblasene Folie: Distanzfeld, Poisson-Höhe und Nähte per Jump Flooding
 * (C++-Fassung)
 *
 * Wozu:      Ein Umriss (Buchstabe, Logo, Fläche) soll aussehen wie eine aufgeblasene Folie: in der Mitte
 *            gewölbt, am Rand verschweißt, mit Falten, die von der Naht nach innen laufen. Daraus wird
 *            eine Höhen- und eine Faltentextur für einen Shader (oder ein Relief für den 3D-Druck).
 * Ablauf:    1. Exaktes euklidisches Distanzfeld (Felzenszwalb/Huttenlocher, zwei 1D-Durchläufe über
 *               untere Parabel-Hüllen, O(n)); damit die Maske um `grow` Pixel verbreitern (Schweißnaht).
 *            2. Höhe: Poisson-Gleichung Δh = -1 in der Maske, h = 0 außerhalb, Gauß-Seidel mit
 *               Überrelaxation (SOR, omega 1.88).
 *            3. Nächster Randpunkt je Pixel per Jump Flooding (Schritte N/2, N/4 … 1, je 8 Nachbarn).
 *            4. Falten: Rauschen am Randpunkt lesen, so bleibt der Wert entlang Rand → innen konstant.
 * Herkunft:  eigenes Projekt (privat): src/intro/balloon-field.worker.ts (TypeScript im Web Worker, hier nach C++ übertragen)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra folie-aus-maske-distanzfeld-poisson-jfa.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung
 *
 * Höhe und Falten liegen wie im Original in float (Float32Array): gerechnet wird in double, gespeichert
 * gerundet. Deshalb steht in den Formeln unten überall ein double-Zwischenwert; float + float würde in float
 * rechnen und andere Zahlen geben als die anderen Fassungen.
 * Grenze: JFA ist nicht immer exakt (selten ein Pixel daneben, bei sehr schmalen Formen). Für Falten egal;
 * wer exakte Randpunkte braucht, nimmt einen zweiten JFA-Lauf mit Schritt 1 ("JFA+1") oder Brute Force.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

using Mask = std::vector<uint8_t>;
constexpr double INF = 1e20;

// --- 1. Distanzfeld (Felzenszwalb) ---------------------------------------------------------------------
// f: Kosten je Stelle (0 = Saat, INF = keine). d bekommt min_q' ((q - q')² + f[q']).
// v: Stellen der Parabeln in der unteren Hülle, z: Grenzen zwischen ihnen. Puffer kommen von außen,
// damit die Zeilen- und Spaltendurchläufe nichts neu anlegen.
void edt1d(const std::vector<double>& f, int n, std::vector<double>& d, std::vector<int>& v, std::vector<double>& z) {
    int k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (int q = 1; q < n; q++) {
        double s;
        // Schnittpunkt der neuen Parabel mit der obersten der Hülle; liegt er links von deren Beginn,
        // ist die oberste ganz verdeckt und fliegt raus.
        for (;;) {
            int r = v[k];
            s = (f[q] + static_cast<double>(q) * q - (f[r] + static_cast<double>(r) * r)) / (2.0 * q - 2.0 * r);
            if (s > z[k] || k == 0) break;
            k--;
        }
        if (s <= z[k]) { // k == 0 und trotzdem verdeckt: die neue Parabel ersetzt die erste
            v[0] = q; z[0] = -INF; z[1] = INF;
            continue;
        }
        k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (int q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        int r = v[k];
        d[q] = static_cast<double>(q - r) * (q - r) + f[r];
    }
}

/** Quadrierter Abstand jedes Pixels zum nächsten Saat-Pixel (seed[i] = 1). Erst Spalten, dann Zeilen. */
std::vector<double> distanceSquared(const Mask& seed, int W, int H) {
    std::vector<double> grid(W * H);
    for (int i = 0; i < W * H; i++) grid[i] = seed[i] ? 0 : INF;
    int m = std::max(W, H);
    std::vector<double> f(m), d(m), z(m + 1);
    std::vector<int> v(m);
    for (int x = 0; x < W; x++) {
        for (int y = 0; y < H; y++) f[y] = grid[y * W + x];
        edt1d(f, H, d, v, z);
        for (int y = 0; y < H; y++) grid[y * W + x] = d[y];
    }
    for (int y = 0; y < H; y++) {
        for (int x = 0; x < W; x++) f[x] = grid[y * W + x];
        edt1d(f, W, d, v, z);
        for (int x = 0; x < W; x++) grid[y * W + x] = d[x];
    }
    return grid;
}

/** Maske um grow Pixel verbreitern (runde Ecken, nicht quadratisch wie bei einem Box-Filter). */
Mask dilate(const Mask& mask, int W, int H, double grow) {
    std::vector<double> d = distanceSquared(mask, W, H);
    Mask out(W * H);
    for (int i = 0; i < W * H; i++) out[i] = d[i] <= grow * grow ? 1 : 0;
    return out;
}

// --- 2. Poisson-Höhe per SOR ---------------------------------------------------------------------------
/** Löst Δh = -1 in der Maske (Rand und Außen bleiben 0) und normiert auf Maximum 1. */
std::vector<float> poissonHeight(const Mask& mask, int W, int H, int sweeps, double omega = 1.88) {
    std::vector<float> h(W * H, 0.0f);
    for (int it = 0; it < sweeps; it++) {
        // Der äußerste Bildrand wird nie angefasst: dort gilt h = 0, auch wenn die Maske bis an den Rand geht.
        for (int y = 1; y < H - 1; y++) {
            for (int x = 1; x < W - 1; x++) {
                int i = y * W + x;
                if (!mask[i]) continue;
                // Gauß-Seidel-Wert (Mittel der Nachbarn + Quelle/4), omega > 1 schießt bewusst darüber hinaus.
                double gs = (static_cast<double>(h[i - 1]) + h[i + 1] + h[i - W] + h[i + W] + 1) / 4;
                double hi = h[i];
                h[i] = static_cast<float>(hi + omega * (gs - hi));
            }
        }
    }
    double top = 0;
    for (int i = 0; i < W * H; i++) if (h[i] > top) top = h[i];
    if (top > 0) for (int i = 0; i < W * H; i++) h[i] = static_cast<float>(h[i] / top);
    return h;
}

// --- 3. Nächster Randpunkt per Jump Flooding -----------------------------------------------------------
/** Randpixel: in der Maske, aber mindestens ein 4-Nachbar außerhalb (oder am Bildrand). */
bool isRim(const Mask& mask, int W, int H, int x, int y) {
    int i = y * W + x;
    if (!mask[i]) return false;
    if (x == 0 || y == 0 || x == W - 1 || y == H - 1) return true;
    return !(mask[i - 1] && mask[i + 1] && mask[i - W] && mask[i + W]);
}

struct Rim {
    std::vector<int> rx, ry;
};

/** Für jedes Maskenpixel die Koordinate seines (fast) nächsten Randpixels; -1 außerhalb der Maske. */
Rim nearestRim(const Mask& mask, int W, int H) {
    Rim rim{std::vector<int>(W * H, -1), std::vector<int>(W * H, -1)};
    auto& rx = rim.rx;
    auto& ry = rim.ry;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++)
            if (isRim(mask, W, H, x, y)) { rx[y * W + x] = x; ry[y * W + x] = y; }
    int step = 1;
    while (step * 2 < std::max(W, H)) step *= 2; // erster Schritt: halbe Bildgröße (aufgerundet auf 2^k)
    const int dirs[8][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, -1}, {1, -1}, {-1, 1}};
    for (; step >= 1; step >>= 1) {
        // In place (Quelle macht es auch so): Werte aus diesem Durchlauf dürfen schon weitergereicht werden,
        // das beschleunigt eher, als dass es schadet.
        for (int y = 0; y < H; y++)
            for (int x = 0; x < W; x++) {
                int i = y * W + x;
                if (!mask[i]) continue;
                int bx = rx[i], by = ry[i];
                long best = bx < 0 ? std::numeric_limits<long>::max() : static_cast<long>(bx - x) * (bx - x) + static_cast<long>(by - y) * (by - y);
                for (const auto& dir : dirs) {
                    int a = x + dir[0] * step, b = y + dir[1] * step;
                    if (a < 0 || b < 0 || a >= W || b >= H) continue;
                    int o = b * W + a;
                    if (rx[o] < 0) continue;
                    long dist = static_cast<long>(rx[o] - x) * (rx[o] - x) + static_cast<long>(ry[o] - y) * (ry[o] - y);
                    if (dist < best) { best = dist; bx = rx[o]; by = ry[o]; }
                }
                rx[i] = bx; ry[i] = by;
            }
    }
    return rim;
}

// --- 4. Falten: Rauschen am Randpunkt lesen ------------------------------------------------------------
double hashNoise(double i, double salt) {
    double v = std::sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    return v - std::floor(v);
}

double valueNoise(double x, double y) {
    double i = std::floor(x), j = std::floor(y), f = x - i, g = y - j;
    double u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
    auto h = [](double a, double b) { return hashNoise(a * 57 + b * 131, 9); };
    return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}

/** 0..1 je Maskenpixel: schmale Grate (1 - |2a-1|) aus feinem Rauschen, gewichtet mit grobem Rauschen. */
std::vector<float> creases(const Mask& mask, int W, int H, const Rim& rim, double scale = 1) {
    std::vector<float> out(W * H, 0.0f);
    for (int i = 0; i < W * H; i++) {
        int x = rim.rx[i], y = rim.ry[i];
        if (!mask[i] || x < 0) continue;
        double a = valueNoise(x * 0.13 / scale, y * 0.13 / scale);
        double b = valueNoise(x * 0.045 / scale + 3, y * 0.045 / scale);
        out[i] = static_cast<float>((1 - std::abs(2 * a - 1)) * (0.35 + 0.65 * b));
    }
    return out;
}

struct Foil {
    Mask mask;
    std::vector<float> height;
    Rim rim;
    std::vector<float> crease;
};

/** Alles zusammen: Glyphenmaske rein, Höhe und Falten raus (je 0..1). */
Foil foilFromMask(const Mask& glyph, int W, int H, double grow, int sweeps) {
    Foil foil;
    foil.mask = dilate(glyph, W, H, grow);
    foil.height = poissonHeight(foil.mask, W, H, sweeps);
    foil.rim = nearestRim(foil.mask, W, H);
    foil.crease = creases(foil.mask, W, H, foil.rim);
    return foil;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

int main() {
    // Ein "L" als Glyphe, 48 x 32 Pixel.
    const int W = 48, H = 32;
    Mask glyph(W * H, 0);
    for (int y = 6; y < 26; y++) for (int x = 8; x < 16; x++) glyph[y * W + x] = 1;
    for (int y = 18; y < 26; y++) for (int x = 8; x < 38; x++) glyph[y * W + x] = 1;

    Foil foil = foilFromMask(glyph, W, H, 2, 300);
    const std::string shades = " .:-=+*#%@";
    for (int y = 0; y < H; y += 2) {
        std::string row;
        for (int x = 0; x < W; x++)
            row += foil.mask[y * W + x] ? shades[std::min(9, static_cast<int>(std::floor(foil.height[y * W + x] * 9.99)))] : ' ';
        row.erase(row.find_last_not_of(' ') + 1);
        std::cout << row << "\n";
    }

    // EDT gegen Brute Force auf zufälliger Maske (fester Seed, damit alle Fassungen dieselbe Maske bauen).
    int64_t seed = 7;
    auto rnd = [&]() { seed = (seed * 16807) % 2147483647; return static_cast<double>(seed) / 2147483647; }; // Park-Miller
    const int RW = 23, RH = 17;
    Mask pts(RW * RH);
    for (int i = 0; i < RW * RH; i++) pts[i] = rnd() < 0.04 ? 1 : 0;
    pts[5] = 1; // mindestens eine Saat
    std::vector<double> edt = distanceSquared(pts, RW, RH);
    bool edtOk = true;
    for (int y = 0; y < RH; y++)
        for (int x = 0; x < RW; x++) {
            double best = std::numeric_limits<double>::infinity();
            for (int i = 0; i < RW * RH; i++)
                if (pts[i]) best = std::min(best, static_cast<double>((i % RW - x) * (i % RW - x) + (i / RW - y) * (i / RW - y)));
            if (edt[y * RW + x] != best) edtOk = false;
        }
    check(edtOk, "Distanzfeld exakt wie Brute Force");

    // JFA gegen Brute Force: Abstand zum gefundenen Randpunkt vs. echter kleinster Abstand.
    int exact = 0, inside = 0;
    double worst = 0;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            int i = y * W + x;
            if (!foil.mask[i]) continue;
            inside++;
            int best = std::numeric_limits<int>::max();
            for (int b = 0; b < H; b++)
                for (int a = 0; a < W; a++)
                    if (isRim(foil.mask, W, H, a, b)) best = std::min(best, (a - x) * (a - x) + (b - y) * (b - y));
            int dx = foil.rim.rx[i] - x, dy = foil.rim.ry[i] - y;
            int got = dx * dx + dy * dy;
            if (got == best) exact++;
            worst = std::max(worst, std::sqrt(got) - std::sqrt(best));
        }
    check(static_cast<double>(exact) / inside > 0.98 && worst < 1.5, "Jump Flooding fast exakt");

    // Poisson: außen 0, innen > 0, das Maximum liegt in der Ecke des L (dort ist die Form am breitesten).
    int peak = 0;
    for (int i = 1; i < W * H; i++) if (foil.height[i] > foil.height[peak]) peak = i;
    check(foil.height[0] == 0 && foil.height[peak] == 1, "Höhe normiert, außen 0");
    check(peak % W < 20 && peak / W > 14, "höchste Stelle in der Ecke des L");
    double creaseSum = 0;
    for (int i = 0; i < W * H; i++) creaseSum += foil.crease[i];
    check(creaseSum > 0, "Falten vorhanden");
    std::printf("inside=%d jfaExact=%d peak=%d,%d creaseSum=%.2f\n", inside, exact, peak % W, peak / W, creaseSum);
    std::cout << "ok\n";
}

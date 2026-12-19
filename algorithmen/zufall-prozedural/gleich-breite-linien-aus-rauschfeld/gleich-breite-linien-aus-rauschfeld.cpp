/*
 * Gleich breite, gewundene Linien aus einem Rauschfeld: Wert durch Gradientenbetrag teilen (C++-Fassung)
 *
 * Wozu:      Lange, gewundene Linien ohne Kurven zu zeichnen (Furchen, Risse, Adern, Flussläufe): die Nulllinien
 *            eines Rauschfelds. "Wert nahe 0" allein macht sie in flachen Gegenden dick und fleckig, in steilen
 *            haarfein. Wert / Steigung ist der ungefähre Abstand zur Linie, damit wird sie überall gleich breit.
 * Ablauf:    1. Feld v(x, y) auswerten (Perlin-Rauschen mit Seed, leicht in sich verzerrt).
 *            2. Steigung |∇v| per Vorwärtsdifferenzen mit kleinem Schritt h.
 *            3. Abstand ≈ v / max(|∇v|, minSlope) (Untergrenze gegen Kleckse in flachen Mulden).
 *            4. Linienstärke = exp(-(Abstand / Breite)²).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, 3D-Rauschen; hier 2D und nach C++ übertragen)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra gleich-breite-linien-aus-rauschfeld.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung (gleicher Seed, mulberry32 bitgleich)
 */
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

using Field = std::function<double(double, double)>;

// mulberry32 (siehe Eintrag seed-rng-mulberry32). uint32_t rechnet von selbst modulo 2^32.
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

/** Klassisches 2D-Perlin-Rauschen (Werte etwa -1..1) mit gemischter Permutation aus einem Seed. */
Field perlin2(uint32_t seed) {
    Mulberry32 rnd(seed);
    std::array<int, 256> p{};
    for (int i = 0; i < 256; i++) p[i] = i;
    for (int i = 255; i > 0; i--) {
        int j = static_cast<int>(std::floor(rnd() * (i + 1)));
        std::swap(p[i], p[j]);
    }
    auto perm = std::make_shared<std::array<int, 512>>();
    for (int i = 0; i < 512; i++) (*perm)[i] = p[i & 255];
    return [perm](double x, double y) {
        auto grad = [](int h, double gx, double gy) -> double {
            switch (h & 7) { // 8 Richtungen
                case 0: return gx + gy; case 1: return -gx + gy; case 2: return gx - gy; case 3: return -gx - gy;
                case 4: return gx; case 5: return -gx; case 6: return gy; default: return -gy;
            }
        };
        auto fade = [](double t) { return t * t * t * (t * (t * 6 - 15) + 10); };
        const auto& P = *perm;
        int X = static_cast<int>(std::floor(x)) & 255, Y = static_cast<int>(std::floor(y)) & 255;
        double xf = x - std::floor(x), yf = y - std::floor(y);
        double u = fade(xf), v = fade(yf);
        int aa = P[P[X] + Y], ab = P[P[X] + Y + 1], ba = P[P[X + 1] + Y], bb = P[P[X + 1] + Y + 1];
        double x1 = grad(aa, xf, yf) + u * (grad(ba, xf - 1, yf) - grad(aa, xf, yf));
        double x2 = grad(ab, xf, yf - 1) + u * (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1));
        return x1 + v * (x2 - x1);
    };
}

/** Feld leicht in sich selbst verzerren (domain warp): die Nulllinien werden länger und gewundener. */
Field warped(Field noise, double amount = 0.9, double scale = 0.45) {
    return [noise, amount, scale](double x, double y) {
        return noise(x + amount * noise(x * scale + 3, y * scale), y + amount * noise(x * scale, y * scale + 9));
    };
}

/** Naiv: nur der Wert. Breite schwankt mit der Steigung des Felds. */
double naiveLine(const Field& f, double x, double y, double width) {
    double d = f(x, y) / width;
    return std::exp(-(d * d));
}

/** Gleich breit: Wert / Steigung ist der Abstand zur Nulllinie. */
double evenLine(const Field& f, double x, double y, double width, double minSlope = 0.25, double h = 0.01) {
    double v = f(x, y);
    double slope = std::hypot(f(x + h, y) - v, f(x, y + h) - v) / h;
    double d = v / std::max(slope, minSlope) / width;
    return std::exp(-(d * d));
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

int main() {
    // 1. Messbar: Feld mit gerader Nulllinie bei x = 0.5, Steigung 0.5 oben bis 2.5 unten.
    Field ramp = [](double x, double y) { return (x - 0.5) * (0.5 + 2 * y); };
    auto lineWidth = [](const std::function<double(double, double)>& line, double y) {
        int n = 0; // wie viele von 10000 Proben über x in 0..1 liegen über 0.5
        for (int i = 0; i < 10000; i++)
            if (line(i / 10000.0, y) > 0.5) n++;
        return n / 10000.0;
    };
    const double W0 = 0.05;
    auto naive = [&](double x, double y) { return naiveLine(ramp, x, y, W0); };
    auto even = [&](double x, double y) { return evenLine(ramp, x, y, W0); };
    double naiveRatio = lineWidth(naive, 0) / lineWidth(naive, 1);
    double evenRatio = lineWidth(even, 0) / lineWidth(even, 1);
    check(naiveRatio > 4, "naiv: flach = fünfmal so breit");
    check(std::abs(evenRatio - 1) < 0.02, "geteilt: gleich breit");
    std::printf("Breite oben/unten: naiv %.2f, geteilt %.2f\n", naiveRatio, evenRatio);

    // 2. Zum Ansehen: dasselbe Rauschfeld, links naiv, rechts gleich breit.
    Field field = warped(perlin2(7));
    const std::string shades = " .:-=+*#%@";
    const double sx = 0.11, sy = 0.22; // eine Textzelle ist etwa doppelt so hoch wie breit
    for (int r = 0; r < 18; r++) {
        std::string left, right;
        for (int c = 0; c < 38; c++) {
            left += shades[std::min(9, static_cast<int>(std::floor(naiveLine(field, c * sx, r * sy, 0.08) * 9.99)))];
            right += shades[std::min(9, static_cast<int>(std::floor(evenLine(field, c * sx, r * sy, 0.08) * 9.99)))];
        }
        std::cout << left << " | " << right << "\n";
    }
    std::cout << "ok\n";
}

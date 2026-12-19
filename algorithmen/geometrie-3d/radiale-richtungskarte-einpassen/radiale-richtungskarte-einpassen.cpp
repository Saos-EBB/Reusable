/*
 * Ein Modell in einen Hohlraum einpassen: radiale Richtungskarte (Radius je Richtung), bilinear mit Azimut-Wrap
 * (C++-Fassung)
 *
 * Wozu:      Ein Modell (Inhalt) soll in eine Hülle anderer Form passen: überall nah an der Wand, nie hindurch.
 *            Beide Formen werden als "wie weit reicht sie in jede Richtung" um einen Mittelpunkt beschrieben,
 *            dann wird je Richtung skaliert.
 * Ablauf:    1. Karte: Raster über Polarwinkel θ (NT Zeilen) und Azimut φ (NP Spalten, läuft im Kreis).
 *            2. Aus Punkten bauen: weitester Punkt je Zelle (Inhalt) bzw. nächster (Hülle), Löcher aus Nachbarn
 *               füllen, glätten (Hülle nur absenkend).
 *            3. Nachschlagen bilinear: θ am Pol geklemmt, φ über die Naht.
 *            4. Einpassen: voll = Wand * Rand / Inhalt; Faktor = min(voll, Median * (voll / Median)^warp).
 * Herkunft:  eigenes Projekt (privat): src/ct/brain-build.ts (TypeScript, hier nach C++ übertragen; Hüllen-Karte konservativ)
 * Braucht:   nichts (C++17 wegen std::hypot mit drei Argumenten; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra radiale-richtungskarte-einpassen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung
 *
 * Grenze: funktioniert für sternförmige Formen (vom Mittelpunkt aus sieht man jede Stelle der Oberfläche).
 * Überhänge und Taschen kennt eine Radius-Karte nicht. Mit beiden Karten als OUTER (wie in der Quelle)
 * ragt der Inhalt in der Demo trotz margin 0.96 um 1,4 % durch die Wand; die Gegenprobe zeigt das.
 */
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

using Vec3 = std::array<double, 3>;
const double PI = std::acos(-1.0);

struct RadialMap {
    int nt, np;
    std::vector<double> r;
};

enum class Kind { Outer, Inner };

double clampd(double x, double lo, double hi) { return std::min(std::max(x, lo), hi); }
long jsRound(double x) { return static_cast<long>(std::floor(x + 0.5)); } // wie Math.round in JS
double len3(const Vec3& v) { return std::hypot(v[0], v[1], v[2]); }

/** Kontinuierliche Zellkoordinate einer Richtung (Einheitsvektor). Zellmitten liegen auf ganzen Zahlen. */
std::pair<double, double> cellOf(const RadialMap& m, const Vec3& d) {
    double t = std::acos(clampd(d[1], -1, 1)) / PI * m.nt - 0.5;
    double p = std::fmod(std::fmod(std::atan2(d[0], d[2]) / (PI * 2), 1.0) + 1, 1.0) * m.np;
    return {t, p};
}

/** Radius in Richtung d, bilinear; φ läuft über die Naht, θ wird geklemmt. */
double radiusAt(const RadialMap& m, const Vec3& d) {
    auto [t, p] = cellOf(m, d);
    int t0 = std::min(std::max(static_cast<int>(std::floor(t)), 0), m.nt - 1), t1 = std::min(t0 + 1, m.nt - 1);
    double ft = clampd(t - t0, 0, 1);
    int p0 = static_cast<int>(std::floor(p)) % m.np, p1 = (p0 + 1) % m.np;
    double fp = p - std::floor(p);
    auto at = [&](int a, int b) { return m.r[a * m.np + b]; };
    return (at(t0, p0) * (1 - fp) + at(t0, p1) * fp) * (1 - ft) + (at(t1, p0) * (1 - fp) + at(t1, p1) * fp) * ft;
}

/**
 * Karte aus einer Punktwolke um c: Löcher füllen, smooth Mal glätten.
 * Kind::Outer (für den Inhalt): weitester Punkt je Zelle, frei geglättet.
 * Kind::Inner (für die Hülle): nächster Punkt je Zelle, Glätten darf nur absenken. So unterschätzt die
 * Karte die Wand eher, und der Inhalt bleibt drinnen (in der Quelle beide outer: bis gut 1 % durch die Wand).
 */
RadialMap buildRadialMap(const std::vector<Vec3>& points, const Vec3& c, int nt, int np, Kind kind, int smooth = 3) {
    bool inner = kind == Kind::Inner;
    RadialMap m{nt, np, std::vector<double>(nt * np, NAN)};
    for (const Vec3& q : points) {
        Vec3 v{q[0] - c[0], q[1] - c[1], q[2] - c[2]};
        double len = len3(v);
        if (len == 0) continue;
        auto [t, p] = cellOf(m, {v[0] / len, v[1] / len, v[2] / len});
        long k = std::min(std::max(jsRound(t), 0L), static_cast<long>(nt - 1)) * np + (jsRound(p) % np);
        // NaN-sicher: "nicht größer-gleich" bzw. "nicht kleiner-gleich" trifft auch leere Zellen
        if (inner ? !(m.r[k] <= len) : !(m.r[k] >= len)) m.r[k] = len;
    }
    auto at = [&](int t, int p) { return m.r[std::min(std::max(t, 0), nt - 1) * np + ((p + np) % np)]; };
    for (int pass = 0; pass < nt + np; pass++) { // jede Runde füllt einen Ring um die bekannten Zellen
        int holes = 0;
        std::vector<double> next = m.r;
        for (int t = 0; t < nt; t++)
            for (int p = 0; p < np; p++) {
                if (!std::isnan(m.r[t * np + p])) continue;
                holes++;
                double sum = 0;
                int n = 0;
                for (double x : {at(t - 1, p), at(t + 1, p), at(t, p - 1), at(t, p + 1)})
                    if (!std::isnan(x)) { sum += x; n++; }
                if (n) next[t * np + p] = sum / n;
            }
        m.r = std::move(next);
        if (!holes) break;
    }
    if (std::any_of(m.r.begin(), m.r.end(), [](double x) { return std::isnan(x); }))
        throw std::runtime_error("keine Punkte: Karte bleibt leer");
    for (int pass = 0; pass < smooth; pass++) {
        std::vector<double> next = m.r;
        for (int t = 0; t < nt; t++)
            for (int p = 0; p < np; p++) {
                double avg = (at(t, p) * 4 + at(t - 1, p) + at(t + 1, p) + at(t, p - 1) + at(t, p + 1)) / 8;
                next[t * np + p] = inner ? std::min(at(t, p), avg) : avg;
            }
        m.r = std::move(next);
    }
    return m;
}

struct Fitted {
    Vec3 p;
    double s; // lokaler Faktor (z. B. für Radien von Kugeln)
};

/** Abbildung Inhalt → Hülle. Die Karten werden kopiert, die Funktion bleibt also allein gültig. */
std::function<Fitted(const Vec3&)> makeFit(const RadialMap& content, Vec3 contentCenter, const RadialMap& shell,
                                           Vec3 shellCenter, double margin = 0.96, double warp = 0.5) {
    std::vector<double> ratios(content.r.size());
    for (size_t i = 0; i < ratios.size(); i++) ratios[i] = shell.r[i] * margin / content.r[i];
    std::sort(ratios.begin(), ratios.end());
    double median = ratios[ratios.size() >> 1]; // gleiche Rasterung beider Karten vorausgesetzt
    return [=](const Vec3& q) {
        Vec3 v{q[0] - contentCenter[0], q[1] - contentCenter[1], q[2] - contentCenter[2]};
        double len = len3(v);
        if (len == 0) len = 1e-6;
        Vec3 d{v[0] / len, v[1] / len, v[2] / len};
        double full = radiusAt(shell, d) * margin / radiusAt(content, d);
        double s = std::min(full, median * std::pow(full / median, warp));
        return Fitted{{shellCenter[0] + d[0] * len * s, shellCenter[1] + d[1] * len * s, shellCenter[2] + d[2] * len * s}, s};
    };
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

// Gleichmäßige Richtungen ohne Zufall (Fibonacci-Kugel).
std::vector<Vec3> directions(int n) {
    std::vector<Vec3> out;
    double golden = PI * (3 - std::sqrt(5.0));
    for (int i = 0; i < n; i++) {
        double y = 1 - 2 * (i + 0.5) / n, r = std::sqrt(1 - y * y), a = i * golden;
        out.push_back({std::cos(a) * r, y, std::sin(a) * r});
    }
    return out;
}

int main() {
    const std::vector<Vec3> dirs = directions(4000);
    // Hülle: Ellipsoid mit einer Delle oben, Mittelpunkt verschoben. Inhalt: kleine Kugel mit zwei Ausbuchtungen.
    auto shellR = [](const Vec3& d) {
        return 1 / std::hypot(d[0] / 1.3, d[1] / 1.0, d[2] / 1.6) * (1 - 0.15 * std::pow(std::max(0.0, d[1]), 4));
    };
    auto contentR = [](const Vec3& d) {
        double a = d[0] - 0.8, b = d[2] + 0.9;
        return 0.5 * (1 + 0.3 * std::exp(-(a * a + d[1] * d[1]) * 4) + 0.2 * std::exp(-(b * b) * 6));
    };
    const Vec3 SC{0.2, -0.1, 0.3}, CC{0, 0, 0};
    std::vector<Vec3> shellPoints, contentPoints;
    for (const Vec3& d : dirs) {
        double s = shellR(d), c = contentR(d);
        shellPoints.push_back({SC[0] + d[0] * s, SC[1] + d[1] * s, SC[2] + d[2] * s});
        contentPoints.push_back({d[0] * c, d[1] * c, d[2] * c});
    }
    RadialMap shell = buildRadialMap(shellPoints, SC, 16, 32, Kind::Inner);
    RadialMap content = buildRadialMap(contentPoints, CC, 16, 32, Kind::Outer);
    auto fit = makeFit(content, CC, shell, SC);

    // Wrap: knapp links und knapp rechts der Naht (φ = 0) liefert dasselbe.
    const double eps = 1e-7;
    double left = radiusAt(shell, {-std::sin(eps), 0, std::cos(eps)}), right = radiusAt(shell, {std::sin(eps), 0, std::cos(eps)});
    check(std::abs(left - right) < 1e-5, "keine Naht bei φ = 0");

    // Eingepasst: wie weit reicht jeder Punkt relativ zur echten Wand?
    auto fillOf = [&](const std::function<Fitted(const Vec3&)>& f, const Vec3& d) {
        double c = contentR(d);
        Vec3 p = f({d[0] * c, d[1] * c, d[2] * c}).p;
        Vec3 v{p[0] - SC[0], p[1] - SC[1], p[2] - SC[2]};
        double len = len3(v);
        return len / shellR({v[0] / len, v[1] / len, v[2] / len});
    };
    double worst = 0, sum = 0, before = 0;
    for (const Vec3& d : dirs) {
        double fill = fillOf(fit, d);
        worst = std::max(worst, fill);
        sum += fill;
    }
    for (const Vec3& d : dirs) before += contentR(d) / shellR(d);
    before /= dirs.size();
    std::printf("Füllung vorher %.3f, nachher Mittel %.3f, größte %.3f\n", before, sum / dirs.size(), worst);
    check(worst <= 1.0, "kein Punkt durch die Wand");
    check(sum / dirs.size() > 0.8, "im Mittel nah an der Wand");
    // Gegenprobe mit der Quell-Variante (Hülle ebenfalls outer): dort ragen Punkte durch die Wand.
    auto fitOuter = makeFit(content, CC, buildRadialMap(shellPoints, SC, 16, 32, Kind::Outer), SC);
    double worstOuter = 0;
    for (const Vec3& d : dirs) worstOuter = std::max(worstOuter, fillOf(fitOuter, d));
    std::printf("Hülle als 'outer' wie in der Quelle: größte %.3f\n", worstOuter);
    check(worstOuter > 1, "Gegenprobe: ohne inner geht es durch die Wand");
    bool failed = false;
    try { buildRadialMap({}, CC, 4, 8, Kind::Outer); } catch (const std::runtime_error&) { failed = true; }
    check(failed, "leere Punktwolke: Fehler statt NaN-Karte");
    std::cout << "ok\n";
}

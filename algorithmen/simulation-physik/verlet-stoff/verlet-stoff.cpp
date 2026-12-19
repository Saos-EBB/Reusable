/*
 * Stoffgitter mit Verlet-Integration und Distanz-Constraints (nur die Physik, ohne Anzeige)
 *
 * Wozu:      Ein Gitter aus Knoten, das sich wie Stoff verhält: Ein Knoten wird gezogen, die Nachbarn
 *            folgen als Kegel, losgelassen schwingt alles in die Ruhelage zurück. Ohne
 *            Physik-Bibliothek und stabil bei jedem Ziehen.
 *            Verfahren nach Thomas Jakobsen, "Advanced Character Physics" (2001).
 * Ablauf:    1. Verlet-Schritt: Es wird keine Geschwindigkeit gespeichert. Jeder Knoten merkt sich
 *               seine vorige Position; Geschwindigkeit = aktuelle minus vorige Position.
 *            2. Anker-Feder: jeder Knoten wird ein Stück zu seinem Ruhepunkt gezogen.
 *            3. Genau EIN Knoten wird pro Schritt zu einem Zielpunkt gezogen (Zeiger oder Skript).
 *            4. Constraints: für jede Gitterkante den Abstand in Richtung Ruhelänge korrigieren,
 *               mehrmals pro Schritt. Erst dadurch folgen die Nachbarn.
 * Herkunft:  eigenes Projekt (privat): src/hero/cloth.ts (update, satisfyConstraints, buildGrid), dort TypeScript.
 *            Canvas, Zeiger-Bedienung, Drift und geskriptete Züge stehen in verlet-stoff.ts daneben.
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -O2 -o cloth verlet-stoff.cpp && ./cloth
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <optional>
#include <vector>

constexpr double kSpacing = 23;    // Ruheabstand zweier Nachbarknoten
constexpr int kIterations = 4;     // Constraint-Durchgänge pro Schritt: mehr = steiferer Stoff
constexpr double kDamping = 0.98;  // Anteil der Geschwindigkeit, der pro Schritt erhalten bleibt
constexpr double kAnchorK = 0.02;  // Stärke der Feder zum Ruhepunkt; 0 = Stoff bleibt liegen

// Der eine Knoten, der in diesem Schritt gezogen wird. strength 0..1 = Anteil des Wegs pro Schritt.
struct Pin {
    int index;
    double x, y, strength;
};

class ClothSim {
public:
    // Ein vector je Feld statt eines Structs je Knoten ("structure of arrays"): die Schleifen
    // fassen pro Durchgang nur wenige Felder an, so liegen genau diese dicht im Cache.
    std::vector<double> x, y, rest_x, rest_y;
    // Jede Gitterkante als Paar von Knotenindizes; alle haben die Ruhelänge kSpacing.
    std::vector<int> edge_a, edge_b;
    int cols, rows, count;

    ClothSim(int cols_, int rows_) : cols(cols_), rows(rows_), count(cols_ * rows_) {
        rest_x.resize(count);
        rest_y.resize(count);
        for (int i = 0; i < count; ++i) {
            rest_x[i] = (i % cols) * kSpacing;
            rest_y[i] = (i / cols) * kSpacing;
        }
        // Vorige = aktuelle Position heißt: Startgeschwindigkeit 0.
        x = prev_x_ = rest_x;
        y = prev_y_ = rest_y;
        for (int i = 0; i < count; ++i) {
            if (i % cols < cols - 1) { edge_a.push_back(i); edge_b.push_back(i + 1); }     // nach rechts
            if (i + cols < count)    { edge_a.push_back(i); edge_b.push_back(i + cols); }  // nach unten
        }
    }

    // Nächster Knoten zu (px, py) innerhalb von max_distance, sonst -1.
    int nearest(double px, double py, double max_distance) const {
        int best = -1;
        double best_sq = max_distance * max_distance; // Quadrate vergleichen spart die Wurzel
        for (int i = 0; i < count; ++i) {
            double dx = x[i] - px, dy = y[i] - py;
            if (dx * dx + dy * dy < best_sq) {
                best_sq = dx * dx + dy * dy;
                best = i;
            }
        }
        return best;
    }

    void step(const std::optional<Pin>& pin = std::nullopt) {
        for (int i = 0; i < count; ++i) {
            double cx = x[i], cy = y[i];
            // Verlet: die Geschwindigkeit steckt im Unterschied zur vorigen Position. Wird ein
            // Knoten später von einem Constraint verschoben, ändert sich seine Geschwindigkeit
            // automatisch mit. Deshalb bleibt das Verfahren stabil, wo
            // "Position += Geschwindigkeit" explodiert.
            double vx = (cx - prev_x_[i]) * kDamping;
            double vy = (cy - prev_y_[i]) * kDamping;
            prev_x_[i] = cx;
            prev_y_[i] = cy;
            double mx = cx + vx, my = cy + vy; // hier käme Schwerkraft dazu (my += g)
            x[i] = mx + (rest_x[i] - mx) * kAnchorK;
            y[i] = my + (rest_y[i] - my) * kAnchorK;
        }
        if (pin) {
            x[pin->index] += (pin->x - x[pin->index]) * pin->strength;
            y[pin->index] += (pin->y - y[pin->index]) * pin->strength;
        }
        for (int pass = 0; pass < kIterations; ++pass) satisfy_constraints(pin ? pin->index : -1);
    }

    // Auslenkung eines Knotens aus seiner Ruhelage.
    double moved(int i) const { return std::hypot(x[i] - rest_x[i], y[i] - rest_y[i]); }

    double max_moved() const {
        double max = 0;
        for (int i = 0; i < count; ++i) max = std::max(max, moved(i));
        return max;
    }

private:
    std::vector<double> prev_x_, prev_y_;

    void satisfy_constraints(int pinned) {
        for (size_t k = 0; k < edge_a.size(); ++k) {
            int a = edge_a[k], b = edge_b[k];
            double dx = x[b] - x[a], dy = y[b] - y[a];
            // sqrt statt hypot: hypot schützt vor Überläufen, die hier nicht vorkommen, und ist
            // langsamer. Die Zeile läuft pro Kante, pro Durchgang, pro Schritt.
            double dist = std::sqrt(dx * dx + dy * dy);
            if (dist == 0) dist = 0.0001; // zwei Knoten exakt aufeinander: sonst Division durch 0
            double diff = (dist - kSpacing) / dist;
            double half_x = dx * 0.5 * diff, half_y = dy * 0.5 * diff;
            // Normal teilen sich beide Enden die Korrektur. Der gezogene Knoten gilt als
            // unbeweglich: sein Nachbar übernimmt die ganze Korrektur. Sonst würden die
            // Constraints den Knoten vom Zielpunkt wegziehen.
            if (a == pinned) {
                x[b] -= half_x * 2;
                y[b] -= half_y * 2;
            } else if (b == pinned) {
                x[a] += half_x * 2;
                y[a] += half_y * 2;
            } else {
                x[a] += half_x;
                y[a] += half_y;
                x[b] -= half_x;
                y[b] -= half_y;
            }
        }
    }
};

int main() {
    const int cols = 15;
    ClothSim sim(cols, 11);
    const int center = 5 * cols + 7;

    assert(sim.edge_a.size() == 14 * 11 + 15 * 10);
    for (int i = 0; i < 10; ++i) sim.step();
    assert(sim.max_moved() < 1e-9); // in Ruhe bewegt sich nichts

    // Mittleren Knoten 30 Schritte lang 100 Einheiten nach rechts ziehen.
    assert(sim.nearest(sim.rest_x[center] + 3, sim.rest_y[center] - 2, 50) == center);
    Pin target{center, sim.rest_x[center] + 100, sim.rest_y[center], 0.5};
    for (int i = 0; i < 30; ++i) sim.step(target);
    assert(std::abs(sim.x[center] - target.x) < 5);
    // Kegel: je weiter weg vom gezogenen Knoten, desto weniger Auslenkung.
    assert(sim.moved(center) > sim.moved(center + 1) && sim.moved(center + 1) > sim.moved(center + 4));
    assert(sim.moved(center + 1) > 20 && sim.x[center + 1] > sim.rest_x[center + 1]);

    // Auslenkung in x entlang der mittleren Zeile: links vom Griff wird der Stoff mitgezogen, rechts staucht er sich.
    for (int c = 0; c < cols; ++c) std::printf("%4.0f ", sim.x[5 * cols + c] - sim.rest_x[5 * cols + c]);
    std::printf("\n");

    // Loslassen: Anker-Feder und Dämpfung bringen alles zurück in die Ruhelage.
    for (int i = 0; i < 1500; ++i) sim.step();
    assert(sim.max_moved() < 0.5);
    std::puts("ok");
}

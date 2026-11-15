/*
 * Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe
 *
 * Wozu:      Eine Spielfigur (Kreis mit Radius, Füße auf Höhe y) soll nicht durch Bäume und Mauern
 *            laufen, aber auf niedrige Dinge hinaufsteigen und oben darauf stehen können. Bei
 *            hunderten Hindernissen darf nicht jedes pro Frame geprüft werden.
 * Ablauf:    1. Jedes Hindernis beim Anlegen in alle Rasterzellen eintragen, die es berührt.
 *            2. Abfrage: nur die Zellen um die Figur durchgehen, Doppelte per Stempel überspringen.
 *            3. groundAt: höchste Oberkante unter dem Punkt, die höchstens eine Stufe über den
 *               Füßen liegt (sonst zählt nur das Gelände).
 *            4. resolve: aus jedem Hindernis herausschieben, dessen Oberkante MEHR als eine Stufe
 *               über den Füßen liegt. Kreis: entlang der Verbindungslinie. Box: Figur in das
 *               Koordinatensystem der Box drehen, nächsten Punkt per clamp bestimmen, zurückdrehen.
 *            5. Bis zu drei Durchgänge, weil das Herausschieben in ein anderes Hindernis führen kann.
 * Herkunft:  AoeGrinder: src/collision.ts (add, near, groundAt, push, resolve), dort TypeScript
 *            Weggelassen: Rampen mit Höhenfunktion, Unterkanten (Durchgänge), Ausweich-Steuerung,
 *            Treppen-Routen, Schwerkraft, Kartenrand.
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o collision kollision-raster-kreise-boxen.cpp && ./collision
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <deque>
#include <functional>
#include <iostream>
#include <limits>
#include <numbers>
#include <unordered_map>
#include <vector>

// Stufenhöhe: so viel höher als die Füße darf eine Kante liegen, damit man noch hinaufkommt.
constexpr double kStep = 0.6;
// Kantenlänge einer Rasterzelle. Faustregel: etwas größer als die meisten Hindernisse. Zu klein:
// große Hindernisse stehen in sehr vielen Zellen. Zu groß: jede Zelle enthält fast alles.
// Im Original dieselbe Zellgröße wie im Kartengenerator, damit beide dasselbe Raster meinen.
constexpr double kCell = 8;
// Toleranz für "berührt gerade noch": nach dem Herausschieben ist der Abstand rechnerisch genau
// der Radius, durch Rundung manchmal ein Haar kleiner. Ohne Toleranz gäbe es Dauertreffer.
constexpr double kEps = 1e-9;
constexpr double kWall = std::numeric_limits<double>::infinity();

struct Position {
    double x, y, z; // y = Höhe der Füße
};

// Ein Typ für beide Formen mit einem Unterscheidungsfeld. Für zwei Formen ist das einfacher und
// schneller als virtuelle Methoden: alle Hindernisse liegen als Werte dicht hintereinander.
struct Collider {
    enum class Kind { Circle, Box } kind;
    double x, z;
    double r = 0;             // nur Kreis
    double hw = 0, hd = 0;    // nur Box: halbe Breite (lokale x-Achse), halbe Tiefe (lokale z-Achse)
    double cos = 1, sin = 0;  // nur Box: Drehung einmal beim Anlegen ausrechnen
    double top = kWall;       // absolute Höhe der Oberkante; unendlich = unüberwindbare Wand
    uint64_t seen = 0;        // Stempel der letzten Abfrage, die dieses Hindernis gefunden hat

    bool contains(double px, double pz) const {
        double dx = px - x, dz = pz - z;
        if (kind == Kind::Circle) return dx * dx + dz * dz <= r * r; // ohne Wurzel vergleichen
        // Punkt in das Koordinatensystem der Box drehen; dort ist sie achsparallel.
        return std::abs(dx * cos - dz * sin) <= hw && std::abs(dx * sin + dz * cos) <= hd;
    }

    // Schiebt pos heraus; liefert true, wenn geschoben wurde.
    bool push(Position& pos, double radius) const {
        double dx = pos.x - x, dz = pos.z - z;
        if (kind == Kind::Circle) {
            double distance = std::hypot(dx, dz), min = r + radius;
            if (distance >= min - kEps) return false;
            // Genau im Mittelpunkt gibt es keine Richtung (Division durch 0): dann feste Richtung +x.
            double nx = distance > 1e-4 ? dx / distance : 1, nz = distance > 1e-4 ? dz / distance : 0;
            pos.x = x + nx * min;
            pos.z = z + nz * min;
            return true;
        }
        double lx = dx * cos - dz * sin, lz = dx * sin + dz * cos;
        double ox = lx - std::clamp(lx, -hw, hw); // Abstand zum nächsten Punkt der Box
        double oz = lz - std::clamp(lz, -hd, hd);
        double distance = std::hypot(ox, oz);
        if (distance >= radius - kEps) return false;
        double px, pz;
        if (distance > 1e-4) {
            // Mittelpunkt liegt außerhalb: von der nächsten Kante oder Ecke weg.
            px = ox / distance * (radius - distance);
            pz = oz / distance * (radius - distance);
        } else {
            // Mittelpunkt liegt in der Box: über die nächstgelegene Seite hinaus.
            double exit_x = hw - std::abs(lx), exit_z = hd - std::abs(lz);
            px = exit_x < exit_z ? std::copysign(exit_x + radius, lx) : 0;
            pz = exit_x < exit_z ? 0 : std::copysign(exit_z + radius, lz);
        }
        // Verschiebung zurück ins Weltsystem drehen (Umkehrung der Drehung oben).
        pos.x += px * cos + pz * sin;
        pos.z += -px * sin + pz * cos;
        return true;
    }
};

class CollisionWorld {
public:
    explicit CollisionWorld(std::function<double(double, double)> terrain = [](double, double) { return 0.0; })
        : terrain_(std::move(terrain)) {}

    Collider* add_circle(double x, double z, double r, double top = kWall) {
        return add({.kind = Collider::Kind::Circle, .x = x, .z = z, .r = r, .top = top}, r);
    }

    // Box mit Breite w, Tiefe d, um den Winkel ry (Bogenmaß) um die Hochachse gedreht.
    Collider* add_box(double x, double z, double w, double d, double ry = 0, double top = kWall) {
        // Reichweite = halbe Diagonale: der Umkreis deckt die Box in jeder Drehung ab.
        return add({.kind = Collider::Kind::Box, .x = x, .z = z, .hw = w / 2, .hd = d / 2,
                    .cos = std::cos(ry), .sin = std::sin(ry), .top = top},
                   std::hypot(w, d) / 2);
    }

    // Hindernisse aus allen Zellen, die der Kreis um (x, z) berührt. Jedes genau einmal.
    std::vector<Collider*> near(double x, double z, double r) {
        // Ein Hindernis steht in mehreren Zellen. Statt ein set zu füllen, bekommt jede Abfrage
        // eine laufende Nummer; wer sie schon trägt, wurde in dieser Abfrage bereits gefunden.
        ++stamp_;
        std::vector<Collider*> found;
        for (int ix = cell(x - r); ix <= cell(x + r); ++ix) {
            for (int iz = cell(z - r); iz <= cell(z + r); ++iz) {
                auto it = grid_.find(cell_key(ix, iz));
                if (it == grid_.end()) continue; // find statt []: [] würde leere Zellen anlegen
                for (Collider* c : it->second) {
                    if (c->seen != stamp_) {
                        c->seen = stamp_;
                        found.push_back(c);
                    }
                }
            }
        }
        return found;
    }

    // Höhe, auf der man an (x, z) steht, wenn die Füße gerade auf current_y sind.
    double ground_at(double x, double z, double current_y) {
        double ground = terrain_(x, z);
        for (const Collider* c : near(x, z, 0)) {
            // Nur Oberkanten, die man von current_y aus erreicht. Ein Dach über dem Kopf zählt nicht.
            if (c->contains(x, z) && c->top > ground && c->top <= current_y + kStep) ground = c->top;
        }
        return ground;
    }

    // Schiebt pos aus allen blockierenden Hindernissen. Weil nur senkrecht zur Oberfläche geschoben
    // wird, bleibt die Bewegung parallel zur Wand erhalten: die Figur gleitet daran entlang.
    bool resolve(Position& pos, double radius) {
        bool hit = false;
        // Mehrere Durchgänge: das Herausschieben aus A kann in B hineinführen (Ecke zwischen zwei
        // Mauern). Drei reichen in der Praxis; die feste Grenze verhindert eine Endlosschleife.
        for (int pass = 0; pass < 3; ++pass) {
            bool moved = false;
            for (const Collider* c : near(pos.x, pos.z, radius)) {
                // Niedrig genug zum Hinaufsteigen: blockiert nicht, ground_at hebt die Figur an.
                if (pos.y + kStep < c->top && c->push(pos, radius)) moved = hit = true;
            }
            if (!moved) break;
        }
        return hit;
    }

private:
    // std::floor, nicht Cast: der Cast schneidet zur 0 hin ab und legt -0.5 und +0.5 in dieselbe Zelle.
    static int cell(double value) { return static_cast<int>(std::floor(value / kCell)); }

    // Zwei Zellindizes in eine 64-Bit-Zahl packen. Erst nach uint32_t wandeln: sonst würde ein
    // negatives iz beim Verbreitern mit Einsen aufgefüllt und die obere Hälfte überschreiben.
    static uint64_t cell_key(int ix, int iz) {
        return (static_cast<uint64_t>(static_cast<uint32_t>(ix)) << 32) | static_cast<uint32_t>(iz);
    }

    Collider* add(Collider collider, double reach) {
        // std::deque statt std::vector: ein vector zieht beim Wachsen um, dann zeigten alle
        // Zeiger im Raster ins Leere. Eine deque lässt vorhandene Elemente an ihrem Platz.
        Collider* stored = &colliders_.emplace_back(collider);
        for (int ix = cell(stored->x - reach); ix <= cell(stored->x + reach); ++ix) {
            for (int iz = cell(stored->z - reach); iz <= cell(stored->z + reach); ++iz) {
                grid_[cell_key(ix, iz)].push_back(stored);
            }
        }
        return stored;
    }

    std::deque<Collider> colliders_;
    std::unordered_map<uint64_t, std::vector<Collider*>> grid_;
    std::function<double(double, double)> terrain_;
    uint64_t stamp_ = 0;
};

static bool close_to(double a, double b) { return std::abs(a - b) < 1e-9; }

int main() {
    CollisionWorld world;
    Collider* tree = world.add_circle(0, 0, 1); // Wand: top = unendlich
    world.add_circle(100, 100, 1);
    Collider* plaza = world.add_circle(40, 40, 15, 0.3); // großer flacher Kreis über viele Zellen

    // Raster: nur Nahes wird geliefert, und das große Hindernis trotz vieler Zellen nur einmal.
    assert(world.near(0.5, 0, 0.5) == std::vector<Collider*>{tree});
    auto around = world.near(40, 40, 20);
    assert(std::ranges::count(around, plaza) == 1);
    assert(world.near(-50, -50, 1).empty());

    // Kreis: Figur (Radius 0.5) steckt im Baum und wird an den Rand geschoben.
    Position p{0.5, 0, 0};
    assert(world.resolve(p, 0.5) && close_to(p.x, 1.5) && close_to(p.z, 0));
    assert(!world.resolve(p, 0.5));

    // Stufenhöhe: 0.3 hoch ist begehbar (keine Kollision, Boden hebt sich).
    Position on_plaza{40, 0, 40};
    assert(!world.resolve(on_plaza, 0.5));
    assert(world.ground_at(40, 40, 0) == 0.3);

    // Kiste 2 hoch: von unten eine Wand, von einer Höhe ab 1.4 aus begehbar.
    world.add_box(20, 0, 2, 2, 0, 2);
    assert(world.ground_at(20, 0, 0) == 0);
    assert(world.ground_at(20, 0, 1.5) == 2); // 1.5 + 0.6 >= 2
    Position at_crate{18.8, 0, 0}, above{18.8, 1.5, 0};
    assert(world.resolve(at_crate, 0.5) && close_to(at_crate.x, 18.5));
    assert(!world.resolve(above, 0.5));

    // Gleiten: Mauer bei x = 2..3. Die Figur wird nur in x zurückgeschoben, z bleibt erhalten.
    world.add_box(2.5, 30, 1, 10);
    Position slider{1.8, 0, 31};
    assert(world.resolve(slider, 0.5) && close_to(slider.x, 1.5) && slider.z == 31);

    // Gedrehte Box: 4 x 1, um 45 Grad gedreht. Ihre lange Achse zeigt dann nach (cos, -sin).
    double angle = std::numbers::pi / 4;
    world.add_box(60, 0, 4, 1, angle);
    Position inside{60 + 1.5 * std::cos(angle), 0, -1.5 * std::sin(angle)};
    Position beside{61.9, 0, 0}; // läge in der ungedrehten Box, in der gedrehten nicht
    assert(world.resolve(inside, 0.3));
    assert(!world.resolve(inside, 0.3));
    assert(!world.resolve(beside, 0.3));

    // Mittelpunkt genau im Kreiszentrum: keine Division durch 0.
    Position center{0, 0, 0};
    assert(world.resolve(center, 0.5) && close_to(center.x, 1.5));

    // Ecke aus zwei Mauern: nach EINEM Aufruf frei von beiden (dafür die Durchgänge in resolve).
    world.add_box(80, 0, 1, 6);      // senkrecht, x = 79.5..80.5
    world.add_box(82.5, -2.5, 6, 1); // waagrecht, z = -3..-2
    Position corner{80.8, 0, -1.8};
    world.resolve(corner, 0.5);
    assert(!world.resolve(corner, 0.5));
    std::cout << "ok\n";
}

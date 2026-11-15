/*
 * Abstrakte Basisklasse, Unterklassen, Polymorphie (Formen)
 *
 * Wozu:      Eine abstrakte Klasse legt fest, was jede Form können muss (Fläche, Umfang), und enthält, was
 *            alle gemeinsam haben. Der Aufrufer arbeitet nur mit dem Basistyp.
 * Ablauf:    1. Shape mit rein virtuellen Methoden (= 0) und virtuellem Destruktor.
 *            2. Circle und Rectangle erben und füllen die Methoden aus; Argumente prüft der Konstruktor.
 *            3. Square erbt von Rectangle und reicht nur die Seitenlänge doppelt durch.
 *            4. Der Aufrufer hält unique_ptr<Shape> und ruft dieselbe Methode auf jeder Form auf.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/Shapes/ (Java-Original, hier übertragen)
 * Braucht:   C++20-Compiler (geprüft mit g++ 13), nur Standardbibliothek
 * Starten:   g++ -std=c++20 -Wall -Wextra abstrakte-klasse-und-vererbung-formen.cpp -o formen && ./formen
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 */
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <numbers>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

class Shape {
public:
    // Virtueller Destruktor ist Pflicht, sobald Objekte über einen Basiszeiger gelöscht werden.
    // Ohne ihn liefe beim Löschen nur ~Shape, der Teil der Unterklasse bliebe liegen (undefiniertes Verhalten).
    virtual ~Shape() = default;

    // "= 0" macht die Methode rein virtuell und die Klasse damit abstrakt: Shape lässt sich nicht anlegen.
    virtual double area() const = 0;
    virtual double perimeter() const = 0;
    virtual const char* name() const = 0;

    const std::string& color() const { return color_; }
    bool filled() const { return filled_; }

protected:
    Shape(std::string color, bool filled) : color_(std::move(color)), filled_(filled) {}

private:
    std::string color_;
    bool filled_;
};

// Prüft und gibt den Wert zurück, damit er in der Initialisiererliste verwendet werden kann.
static double positive(double value, const char* message) {
    if (!(value > 0)) throw std::invalid_argument(message); // !(x > 0) fängt auch NaN
    return value;
}

class Circle : public Shape {
public:
    // Die Basis wird in der Initialisiererliste gebaut, vor dem Rumpf (entspricht super(...) in Java).
    Circle(std::string color, bool filled, double radius)
        : Shape(std::move(color), filled), radius_(positive(radius, "Radius has to be > 0")) {}

    // "override" lässt den Compiler prüfen, dass wirklich eine virtuelle Methode der Basis getroffen wird.
    // Ohne es legt ein fehlendes "const" still eine neue Methode an, und die Klasse bliebe abstrakt.
    double area() const override { return std::numbers::pi * radius_ * radius_; }
    double perimeter() const override { return 2 * std::numbers::pi * radius_; }
    const char* name() const override { return "Circle"; }

private:
    double radius_;
};

class Rectangle : public Shape {
public:
    Rectangle(std::string color, bool filled, double width, double length)
        : Shape(std::move(color), filled),
          width_(positive(width, "Value has to be > 0")),
          length_(positive(length, "Value has to be > 0")) {}

    double area() const override { return width_ * length_; }
    double perimeter() const override { return 2 * (width_ + length_); }
    const char* name() const override { return "Rectangle"; }

private:
    double width_;
    double length_;
};

// Standardbeispiel zum Ersetzbarkeitsprinzip: mit einem setWidth() in Rectangle wäre Square kein
// vollwertiges Rectangle mehr. Hier unkritisch, weil es keine Setter gibt.
class Square : public Rectangle {
public:
    Square(const std::string& color, bool filled, double side) : Rectangle(color, filled, side, side) {}
    const char* name() const override { return "Square"; }
};

// Eigene Prüfung statt assert(): assert verschwindet mit -DNDEBUG.
static void check(bool condition, const char* what) {
    if (!condition) {
        std::fprintf(stderr, "FEHLER: %s\n", what);
        std::exit(1);
    }
}
static bool close_to(double a, double b) { return std::fabs(a - b) < 1e-9; }

int main() {
    // Zeiger (oder Referenzen) auf die Basis, nie ein vector<Shape> mit Werten: beim Kopieren in einen
    // Basiswert würde der Teil der Unterklasse abgeschnitten ("Slicing"). Hier verhindert es schon der
    // Compiler, weil Shape abstrakt ist.
    std::vector<std::unique_ptr<Shape>> shapes;
    shapes.push_back(std::make_unique<Circle>("blue", true, 3));
    shapes.push_back(std::make_unique<Rectangle>("yellow", true, 10, 5));
    shapes.push_back(std::make_unique<Square>("purple", false, 10));

    for (const auto& s : shapes) {
        std::printf("%-9s Fläche %7.2f  Umfang %6.2f\n", s->name(), s->area(), s->perimeter());
    }

    // Im Java-Original waren Kreisfläche/-umfang vertauscht und der Rechteck-Umfang (w * l) * 2.
    check(close_to(shapes[0]->area(), std::numbers::pi * 9), "Kreisfläche");
    check(close_to(shapes[0]->perimeter(), 2 * std::numbers::pi * 3), "Kreisumfang");
    check(close_to(shapes[1]->area(), 50) && close_to(shapes[1]->perimeter(), 30), "Rechteck");
    check(close_to(shapes[2]->area(), 100) && close_to(shapes[2]->perimeter(), 40), "Quadrat");
    check(dynamic_cast<Rectangle*>(shapes[2].get()) != nullptr, "Square ist ein Rectangle");

    bool rejected = false;
    try {
        Square bad("red", false, 0);
    } catch (const std::invalid_argument&) {
        rejected = true;
    }
    check(rejected, "Seite 0 muss abgelehnt werden");
    std::puts("ok");
    return 0;
}

/*
 * Ausnahmen und Kommazahlen testen (C++20, ohne Test-Bibliothek)
 *
 * Wozu:      Prüfen, dass ein Aufruf die richtige Ausnahme wirft, und Kommazahlen mit Toleranz
 *            vergleichen. Entspricht `assertThrows` und `assertEquals(a, b, delta)` aus JUnit.
 *            Die beiden Helfer hier sind das, was Test-Bibliotheken fertig mitbringen:
 *              Catch2:      REQUIRE_THROWS_AS(Circle(-3), std::invalid_argument);
 *                           REQUIRE_THAT(c.area(), Catch::Matchers::WithinAbs(28.27, 0.01));
 *              GoogleTest:  EXPECT_THROW(Circle(-3), std::invalid_argument);
 *                           EXPECT_NEAR(c.area(), 28.27, 0.01);
 * Ablauf:    1. `expect_throws<Typ>([] { aufruf(); })`: Aufruf als Lambda, gefangen wird per Referenz.
 *            2. Der Helfer gibt die Nachricht (`what()`) zurück, damit man sie prüfen kann.
 *            3. `expect_near(wert, erwartet, toleranz)` für double.
 *            4. Jede Prüfung zählt mit; `main` gibt 1 zurück, wenn etwas fehlschlug.
 * Herkunft:  java-learning: ausbildung-uebungen/src/test/java/PM/PersonTest.java, PM/PMExTest.java,
 *            Shapes/TestWorking.java, Shapes/TestFailure.java (dort Java/JUnit 5; hier übertragen)
 * Braucht:   nichts außer einem C++20-Compiler (geprüft mit g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra junit-ausnahmen-und-gleitkomma.cpp -o /tmp/exc_float && /tmp/exc_float
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben
 *
 * Fallstricke:
 * - Ausnahmen per `const&` fangen. Per Wert gefangen wird eine abgeleitete Ausnahme auf die Basisklasse
 *   abgeschnitten (Slicing), und `what()` kann die falsche Nachricht liefern.
 * - Ein Konstruktor, der wirft, hinterlässt kein Objekt: der Destruktor läuft NICHT. Rohe Ressourcen,
 *   die der Konstruktor vorher geholt hat, wären verloren. Deshalb Member mit eigenem Destruktor benutzen.
 * - `assert()` aus <cassert> taugt nicht für Tests: mit -DNDEBUG (üblich in Release-Builds) verschwindet es.
 * - `double` nie mit `==` vergleichen. Die Toleranz ist absolut und muss zur Größe der Zahl passen.
 * - Erwartungswerte unabhängig ausrechnen. Im Original stand als erwartete Kreisfläche für Radius 3 der
 *   Wert 18,85. Das ist der Umfang; die Formeln im Code waren vertauscht und der Test schrieb das fest.
 */
#include <cmath>
#include <iostream>
#include <numbers>
#include <optional>
#include <stdexcept>
#include <string>

// ── Code unter Test ─────────────────────────────────────────────────────────

class Circle {
public:
    explicit Circle(double radius) : radius_(radius) {
        if (!(radius >= 0)) {  // so geschrieben fängt es auch NaN
            throw std::invalid_argument("Radius darf nicht negativ sein: " + std::to_string(radius));
        }
    }
    double area() const { return std::numbers::pi * radius_ * radius_; }
    double perimeter() const { return 2 * std::numbers::pi * radius_; }

private:
    double radius_;
};

// ── Mini-Testhelfer ─────────────────────────────────────────────────────────

static int failures = 0;

void check(bool ok, const std::string& what) {
    if (!ok) {
        ++failures;
        std::cerr << "FEHLGESCHLAGEN: " << what << '\n';
    }
}

/**
 * Ruft `action` auf und erwartet eine Ausnahme vom Typ E (oder davon abgeleitet).
 * Gibt deren Nachricht zurück; leer (nullopt), wenn nichts oder etwas anderes geworfen wurde.
 */
template <typename E, typename Action>
std::optional<std::string> expect_throws(Action&& action, const std::string& what) {
    try {
        action();
    } catch (const E& e) {
        return std::string(e.what());
    } catch (...) {
        check(false, what + " (anderer Ausnahmetyp)");
        return std::nullopt;
    }
    check(false, what + " (nichts geworfen)");
    return std::nullopt;
}

bool near(double actual, double expected, double tolerance) {
    return std::abs(actual - expected) <= tolerance;  // bei NaN false
}

void expect_near(double actual, double expected, double tolerance, const std::string& what) {
    check(near(actual, expected, tolerance),
          what + ": erwartet " + std::to_string(expected) + " ± " + std::to_string(tolerance) +
              ", bekommen " + std::to_string(actual));
}

// ── Tests ───────────────────────────────────────────────────────────────────

void test_constructor_rejects_negative_radius() {
    auto message = expect_throws<std::invalid_argument>([] { Circle c(-3); }, "Circle(-3) wirft");
    check(message && message->find("-3") != std::string::npos, "Nachricht nennt den Wert");
}

void test_base_class_counts_too() {
    // std::invalid_argument ist ein std::logic_error und ein std::exception.
    expect_throws<std::logic_error>([] { Circle c(-1); }, "Basisklasse zählt");
    expect_throws<std::exception>([] { Circle c(std::nan("")); }, "NaN wird abgelehnt");
}

void test_valid_input_does_not_throw() {
    try {
        Circle c(0);
        check(c.area() == 0.0, "Fläche von Radius 0 ist exakt 0");
    } catch (...) {
        check(false, "Circle(0) darf nicht werfen");
    }
}

void test_doubles_are_not_exact() {
    check(0.1 + 0.2 != 0.3, "0.1 + 0.2 ist nicht exakt 0.3");
    expect_near(0.1 + 0.2, 0.3, 1e-9, "mit Toleranz gleich");
}

void test_area_and_perimeter_calculated_by_hand() {
    Circle c(3);
    expect_near(c.area(), 28.27, 0.01, "Fläche");        // π · 3² = 28,274...
    expect_near(c.perimeter(), 18.85, 0.01, "Umfang");   // 2 · π · 3 = 18,849...
}

void test_helpers_detect_wrong_values() {
    // Gegenprobe: die Helfer selbst müssen anschlagen können.
    check(!near(28.27, 18.85, 0.01), "falscher Erwartungswert fällt auf");
    check(!near(std::nan(""), 1.0, 0.01), "NaN ist nie nahe");
    int before = failures;
    expect_throws<std::invalid_argument>([] { Circle c(1); }, "erwarteter Fehlschlag der Gegenprobe");
    check(failures == before + 1, "expect_throws meldet, wenn nichts geworfen wird");
    failures = before;  // der absichtliche Fehlschlag zählt nicht
}

int main() {
    test_constructor_rejects_negative_radius();
    test_base_class_counts_too();
    test_valid_input_does_not_throw();
    test_doubles_are_not_exact();
    test_area_and_perimeter_calculated_by_hand();
    test_helpers_detect_wrong_values();

    if (failures > 0) {
        std::cerr << failures << " Prüfung(en) fehlgeschlagen\n";
        return 1;
    }
    std::cout << "OK: alle Prüfungen bestanden\n";
    return 0;
}

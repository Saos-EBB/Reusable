/*
 * Eigene Ausnahmeklassen (C++-Gegenstück zu Javas geprüften und ungeprüften Ausnahmen)
 *
 * Wozu:      Eigene Ausnahmen geben einem Fehler einen Namen, den der Aufrufer gezielt fangen kann. C++ kennt
 *            keine geprüften Ausnahmen (die alten throw()-Angaben sind abgeschafft); es gibt nur noexcept
 *            als Zusage "wirft nie". Wer den Aufrufer zum Behandeln zwingen will, gibt den Fehler als Wert zurück.
 * Ablauf:    1. Von std::runtime_error (oder std::logic_error) ableiten, nie eine nackte Klasse werfen.
 *            2. Per const-Referenz fangen, spezielle catch-Blöcke vor allgemeinen.
 *            3. Beim Umverpacken std::throw_with_nested, damit die Ursache erhalten bleibt.
 *            4. Für erwartbare Fälle ein Rückgabewert, den man prüfen muss ([[nodiscard]] + optional).
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/InvalidPersonNameException.java;
 *            eigenes Projekt (privat): calc/calc/NegativeNumberError.java, Calculator.java, CalculatorApp.java
 *            (Java-Originale, hier übertragen)
 * Braucht:   C++20-Compiler (geprüft mit g++ 13), nur Standardbibliothek
 * Starten:   g++ -std=c++20 -Wall -Wextra eigene-exceptions-geprueft-und-ungeprueft.cpp -o exc && ./exc
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 */
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

// Von std::runtime_error erben: bringt what() und die Speicherung der Nachricht mit, und jeder
// "catch (const std::exception&)" weiter oben fängt die Ausnahme auch.
class InvalidNameError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error; // Konstruktoren der Basis übernehmen
};

class NegativeNumberError : public std::runtime_error {
public:
    explicit NegativeNumberError(double value)
        : std::runtime_error("Wurzel aus negativer Zahl nicht möglich"), value_(value) {}
    double value() const noexcept { return value_; } // Daten zum Fehler als Feld, nicht nur im Text

private:
    double value_;
};

// Variante mit Ausnahme. Dass sie wirft, sieht man der Signatur nicht an.
double square_root(double a) {
    if (a < 0) throw NegativeNumberError(a);
    return std::sqrt(a);
}

// Variante mit Rückgabewert: nächstes Gegenstück zur geprüften Ausnahme. [[nodiscard]] warnt, wenn der
// Aufrufer das Ergebnis wegwirft; an den Wert kommt er nur über die Prüfung. (Ab C++23: std::expected.)
[[nodiscard]] std::optional<double> try_square_root(double a) noexcept {
    if (a < 0) return std::nullopt;
    return std::sqrt(a);
}

std::string require_name(const std::string& name) {
    if (name.find_first_not_of(' ') == std::string::npos) throw InvalidNameError("Name darf nicht leer sein");
    return name;
}

// Umverpacken: die technische Ausnahme wird zur fachlichen, die ursprüngliche hängt verschachtelt daran.
int parse_age(const std::string& text) {
    try {
        return std::stoi(text);
    } catch (const std::invalid_argument&) {
        std::throw_with_nested(InvalidNameError("Alter ist keine Zahl: " + text));
    }
}

std::vector<std::string> run_calculator(const std::string& input) {
    std::vector<std::string> log;
    std::istringstream in(input);
    std::string word;
    // Wortweise lesen und selbst umwandeln. Mit "in >> zahl" bliebe nach einer falschen Eingabe das
    // Fehlerbit gesetzt und das Wort im Puffer: ohne in.clear() + in.ignore() eine Endlosschleife
    // (dieselbe Falle wie Scanner.nextDouble() in Java).
    while (in >> word) {
        try {
            std::size_t used = 0;
            double value = std::stod(word, &used);
            if (used != word.size()) throw std::invalid_argument(word); // "2x" nicht als 2 durchgehen lassen
            std::ostringstream line;
            line << "sqrt = " << square_root(value);
            log.push_back(line.str());
        } catch (const NegativeNumberError& e) {
            // Per const-Referenz fangen: "catch (std::runtime_error e)" würde kopieren und dabei den
            // Teil der Unterklasse abschneiden. Speziell VOR allgemein: der erste passende Block gewinnt;
            // bei falscher Reihenfolge gibt es höchstens eine Warnung.
            log.push_back(std::string("Fehler: ") + e.what());
        } catch (const std::invalid_argument&) {
            log.push_back("Fehler: ungültige Eingabe");
        }
    }
    return log;
}

static void check(bool condition, const char* what) {
    if (!condition) {
        std::fprintf(stderr, "FEHLER: %s\n", what);
        std::exit(1);
    }
}

int main() {
    const std::vector<std::string> expected = {
        "sqrt = 3", "Fehler: ungültige Eingabe", "Fehler: Wurzel aus negativer Zahl nicht möglich", "sqrt = 1.5"};
    check(run_calculator("9 abc -4 2.25") == expected, "Ablauf der Eingabeschleife");

    check(!try_square_root(-4).has_value() && try_square_root(9).value() == 3.0, "Rückgabewert-Variante");

    try {
        square_root(-4);
        check(false, "hätte werfen müssen");
    } catch (const NegativeNumberError& e) {
        check(e.value() == -4, "Wert am Fehler");
    }

    bool caught = false;
    try {
        require_name("   ");
    } catch (const std::exception& e) { // über die Standard-Basis gefangen
        caught = dynamic_cast<const InvalidNameError*>(&e) != nullptr;
    }
    check(caught, "InvalidNameError ist eine std::exception");

    bool has_cause = false;
    try {
        parse_age("zwölf");
    } catch (const InvalidNameError& e) {
        try {
            std::rethrow_if_nested(e); // wirft die verschachtelte Ursache erneut, falls vorhanden
        } catch (const std::invalid_argument&) {
            has_cause = true;
        }
    }
    check(has_cause, "Ursache muss erhalten bleiben");
    std::puts("ok");
    return 0;
}

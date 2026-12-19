/*
 * Rechner in umgekehrter polnischer Notation (RPN)
 *
 * Wozu:      Ausdrücke wie "3 4 + 2 *" ohne Klammern und ohne Vorrangregeln auswerten. Das ist die
 *            einfachste Form eines Interpreters und zeigt, wie ein Stack als Zwischenspeicher dient.
 * Ablauf:    1. Eingabe an Leerzeichen in Token zerlegen.
 *            2. Token ist eine Zahl -> auf den Stack.
 *            3. Token ist ein Befehl -> prüfen, ob genug Werte auf dem Stack liegen (Stelligkeit).
 *            4. Operanden nur ANSEHEN, Ergebnis berechnen; bei einem Fehler bleibt der Stack unverändert.
 *            5. Erst bei Erfolg die Operanden entfernen und das Ergebnis ablegen.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/TaschenRechnerV42Adv.java (Beschreibung: RPNRechner/README.md), dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o rpn rpn-rechner-mit-stack.cpp && ./rpn
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <cassert>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <functional>
#include <iostream>
#include <map>
#include <numbers>
#include <optional>
#include <span>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

// Fachlicher Fehler (Division durch 0 usw.). Der Stack ist danach unverändert.
struct RpnError : std::runtime_error {
    using std::runtime_error::runtime_error;
};

using Values = std::vector<double>;

// Ein Befehl: wie viele Werte er vom Stack braucht und was er dafür zurücklegt.
// Die Operanden kommen in Eingabereihenfolge an: a[0] wurde zuerst eingegeben, das letzte Element
// lag oben. "5 3 -" ruft also apply({5, 3}) auf und ergibt 2. Genau hier passiert der klassische
// Fehler: wer zweimal pop aufruft, bekommt zuerst die 3 und rechnet leicht 3 - 5.
struct Command {
    size_t arity;
    std::function<Values(std::span<const double>)> apply;
};

static double checked(bool ok, const char* message, double value) {
    if (!ok) throw RpnError(message);
    return value;
}

static double factorial(double x) {
    // Über 170! läuft double über (inf). std::floor statt Cast nach int: der Cast ist für
    // Werte außerhalb des int-Bereichs undefiniertes Verhalten.
    if (x < 0 || x > 170 || x != std::floor(x)) throw RpnError("Fakultät braucht eine ganze Zahl von 0 bis 170");
    double result = 1;
    for (int i = 2; i <= x; ++i) result *= i;
    return result;
}

using A = std::span<const double>;
static const std::map<std::string, Command, std::less<>> kCommands = {
    {"+", {2, [](A a) { return Values{a[0] + a[1]}; }}},
    {"-", {2, [](A a) { return Values{a[0] - a[1]}; }}},
    {"*", {2, [](A a) { return Values{a[0] * a[1]}; }}},
    // Ohne die Prüfung käme bei double kein Fehler, sondern inf oder nan heraus.
    {"/", {2, [](A a) { return Values{checked(a[1] != 0, "Division durch 0", a[0] / a[1])}; }}},
    {"yx", {2, [](A a) { return Values{std::pow(a[0], a[1])}; }}},
    {"sqrt", {1, [](A a) { return Values{checked(a[0] >= 0, "Wurzel aus negativer Zahl", std::sqrt(a[0]))}; }}},
    {"inv", {1, [](A a) { return Values{checked(a[0] != 0, "Kehrwert von 0", 1 / a[0])}; }}},
    {"ln", {1, [](A a) { return Values{checked(a[0] > 0, "ln braucht eine positive Zahl", std::log(a[0]))}; }}},
    {"fact", {1, [](A a) { return Values{factorial(a[0])}; }}},
    // Stack-Befehle passen ins selbe Schema: sie legen nur andere Werte zurück.
    {"swap", {2, [](A a) { return Values{a[1], a[0]}; }}},
    {"dup", {1, [](A a) { return Values{a[0], a[0]}; }}},
    {"drop", {1, [](A) { return Values{}; }}},
    {"pi", {0, [](A) { return Values{std::numbers::pi}; }}},
};

// Zahlerkennung per Parse-Versuch: gültig nur, wenn das GANZE Token verbraucht wurde.
// "-3" ist eine Zahl, ein einzelnes "-" nicht. from_chars ist unabhängig von der Locale
// (std::stod würde bei deutscher Locale ein Komma erwarten) und nimmt kein führendes "+".
static std::optional<double> parse_number(std::string_view token) {
    double value = 0;
    auto [end, ec] = std::from_chars(token.data(), token.data() + token.size(), value);
    if (ec != std::errc() || end != token.data() + token.size() || !std::isfinite(value)) return std::nullopt;
    return value;
}

class RpnCalculator {
public:
    void enter(std::string_view token) {
        if (auto number = parse_number(token)) {
            stack_.push_back(*number);
            return;
        }
        if (token == "clear") {
            stack_.clear();
            return;
        }
        auto it = kCommands.find(token);
        if (it == kCommands.end()) throw RpnError("Unbekannter Befehl: " + std::string(token));
        const Command& command = it->second;
        // Stelligkeit VOR der Ausführung prüfen: back()/pop_back() auf leerem vector ist
        // undefiniertes Verhalten, kein sauberer Fehler.
        if (stack_.size() < command.arity) throw RpnError(std::string(token) + ": zu wenige Werte auf dem Stack");
        auto first = stack_.end() - static_cast<std::ptrdiff_t>(command.arity);
        Values results = command.apply(std::span<const double>(first, stack_.end())); // wirft bei Fehler; Stack unberührt
        stack_.erase(first, stack_.end());
        stack_.insert(stack_.end(), results.begin(), results.end());
    }

    void enter_line(const std::string& line) {
        std::istringstream tokens(line);
        for (std::string token; tokens >> token;) enter(token);
    }

    // Die obersten vier Ebenen; Ebene 1 (oben auf dem Stack) steht unten wie beim Taschenrechner.
    std::string display() const {
        std::string out;
        char buffer[64];
        for (size_t level = 4; level >= 1; --level) {
            if (level <= stack_.size()) std::snprintf(buffer, sizeof buffer, "%zu:%22f\n", level, stack_[stack_.size() - level]);
            else std::snprintf(buffer, sizeof buffer, "%zu:\n", level);
            out += buffer;
        }
        return out;
    }

    const Values& stack() const { return stack_; } // Ende = oberstes Element

private:
    Values stack_;
};

static bool fails(RpnCalculator& calculator, std::string_view token) {
    try {
        calculator.enter(token);
        return false;
    } catch (const RpnError&) {
        return true;
    }
}

int main() {
    RpnCalculator c;
    c.enter_line("3 4 + 2 *"); // (3 + 4) * 2
    assert(c.stack() == Values{14});

    c.enter_line("clear 5 3 -"); // Reihenfolge: 5 - 3, nicht 3 - 5
    assert(c.stack() == Values{2});
    c.enter_line("clear 2 10 yx");
    assert(c.stack() == Values{1024});
    c.enter_line("clear 8 -2 /"); // "-2" ist eine Zahl, kein Minus
    assert(c.stack() == Values{-4});
    c.enter_line("clear 1 2 swap dup");
    assert((c.stack() == Values{2, 1, 1}));
    c.enter_line("clear 5 fact 16 sqrt");
    assert((c.stack() == Values{120, 4}));
    c.enter_line("clear 9 pi drop");
    assert(c.stack() == Values{9});

    // Fehler lassen den Stack unverändert.
    c.enter_line("clear 7 0");
    assert(fails(c, "/") && (c.stack() == Values{7, 0}));
    c.enter_line("clear -4");
    assert(fails(c, "sqrt") && fails(c, "ln") && fails(c, "fact"));
    assert(fails(c, "+") && c.stack() == Values{-4});
    assert(fails(c, "foo") && fails(c, "nan") && fails(c, "inf"));

    c.enter_line("clear 1 2 3 4 5");
    std::cout << c.display(); // zeigt 2 bis 5, die 1 liegt tiefer
    assert(c.display().starts_with("4:"));
    std::cout << "ok\n";
}

/*
 * Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern
 *
 * Wozu:      Ein Lauf ruft für hunderte Einträge denselben fremden Dienst auf. Sperrt der Dienst oder ist er
 *            weg, säße jeder weitere Aufruf seinen Timeout ab (300 × 30 s). Die Bremse merkt sich Fehler in
 *            Folge und lässt ab dem Limit alle weiteren Aufrufe sofort scheitern, ohne den Dienst zu berühren.
 * Ablauf:    1. FailureBrake{fn, max} umhüllt ein beliebiges aufrufbares Objekt; operator() reicht durch.
 *            2. Vor jedem Aufruf: Zähler >= max → sofort BrakeOpenError.
 *            3. Erfolg setzt den Zähler auf 0, eine Ausnahme erhöht ihn und wird unverändert weitergeworfen.
 * Grenzen:   Bewusst minimal, kein voller Circuit Breaker: kein Half-Open, kein Zurücksetzen über Zeit.
 *            Die Bremse gilt für einen Lauf; neuer Lauf = neue Instanz = zurückgesetzt. Nicht threadsicher.
 * Herkunft:  eigenes Projekt (privat): lib/find-email.ts (mitFehlerBremse); hier nach C++ übertragen
 * Braucht:   C++20, nur Standardbibliothek
 * Starten:   g++ -std=c++20 -Wall -Wextra fehlerbremse-circuit-breaker.cpp -o fehlerbremse && ./fehlerbremse
 * Geprüft:   ja, am 2026-11-15 mit g++ 13 -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 */
#undef NDEBUG  // die Demo prüft mit assert und ruft darin auf; nie wegoptimieren lassen
#include <cassert>
#include <functional>
#include <iostream>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>

/** Eigener Typ: Der Aufrufer kann "Bremse zu" von einem echten Fehlschlag unterscheiden. */
struct BrakeOpenError : std::runtime_error {
    explicit BrakeOpenError(int max)
        : std::runtime_error("Aufrufe ausgesetzt nach " + std::to_string(max) + " Fehlschlägen in Folge") {}
};

template <class Fn>
class FailureBrake {
public:
    explicit FailureBrake(Fn fn, int max = 3) : fn_(std::move(fn)), max_(max) {}

    template <class... Args>
    decltype(auto) operator()(Args&&... args) {
        if (failures_ >= max_) throw BrakeOpenError(max_);
        // Zähler VOR dem Aufruf erhöhen und erst bei Erfolg zurücksetzen: So braucht es kein try/catch,
        // und es gilt für jede Art von Ausnahme (auch solche, die nicht von std::exception erben).
        ++failures_;
        if constexpr (std::is_void_v<std::invoke_result_t<Fn&, Args...>>) {
            std::invoke(fn_, std::forward<Args>(args)...);
            failures_ = 0;
        } else {
            decltype(auto) result = std::invoke(fn_, std::forward<Args>(args)...);
            failures_ = 0;  // "in Folge": ein Erfolg beweist, dass der Dienst lebt
            return result;
        }
    }

private:
    Fn fn_;
    int max_;
    int failures_ = 0;
};

/*
 * Fallstrick beim Aufrufer: fn muss "gescheitert" (Ausnahme) und "nichts gefunden" (std::nullopt) sauber
 * trennen. Fängt fn seine Fehler selbst und gibt nullopt zurück, zählt die Bremse nie hoch. Und speichert
 * der Aufrufer bei einer Ausnahme "nichts gefunden", steht das dauerhaft falsch in den Daten und der
 * Eintrag wird nie wieder versucht. Bei Fehler also: Ergebnis offen lassen.
 */

// ---------------------------------------------------------------- Demo
template <class Error, class Call>
static bool fails_with(Call&& call) {
    try {
        call();
    } catch (const Error&) {
        return true;
    } catch (...) {
    }
    return false;
}

int main() {
    int calls = 0;
    bool service_down = false;
    auto lookup = [&](const std::string& company) -> std::optional<std::string> {
        ++calls;
        if (service_down) throw std::runtime_error("Timeout");
        if (company == "Unbekannt GmbH") return std::nullopt;
        return "kontakt@" + company + ".example.com";
    };

    FailureBrake guarded{lookup, 3};
    assert(guarded("acme") == "kontakt@acme.example.com");
    assert(!guarded("Unbekannt GmbH").has_value());  // "nichts gefunden" ist kein Fehler

    service_down = true;
    assert(fails_with<std::runtime_error>([&] { guarded("a"); }));
    assert(fails_with<std::runtime_error>([&] { guarded("b"); }));
    service_down = false;
    assert(guarded("c").has_value());  // Erfolg dazwischen: Zähler wieder 0
    service_down = true;
    for (const char* name : {"d", "e", "f"}) {
        const bool timed_out = fails_with<std::runtime_error>([&] { guarded(name); });
        assert(timed_out);
    }

    const int before = calls;
    assert(fails_with<BrakeOpenError>([&] { guarded("g"); }));  // sofort, ohne Aufruf
    service_down = false;
    assert(fails_with<BrakeOpenError>([&] { guarded("h"); }));  // bleibt zu, auch wenn der Dienst wieder da wäre
    assert(calls == before);

    // Die Schleife im Lauf: Fehler → Eintrag bleibt offen, nicht "keine Adresse".
    std::map<std::string, std::optional<std::string>> results;
    FailureBrake fresh{lookup, 3};  // neuer Lauf, neue Bremse
    for (const char* company : {"acme", "Unbekannt GmbH"}) {
        try {
            results[company] = fresh(company);
        } catch (const std::exception&) {
            // offen lassen, der nächste Lauf versucht es wieder
        }
    }
    assert(results.size() == 2 && results["acme"].has_value() && !results["Unbekannt GmbH"].has_value());

    std::cout << "ok: nach 3 Fehlern in Folge wird nicht mehr aufgerufen\n";
}

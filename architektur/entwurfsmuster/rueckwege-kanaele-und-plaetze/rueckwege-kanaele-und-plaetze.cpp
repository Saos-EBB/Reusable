/*
 * Rückwege ohne Include-Kreis: Kanäle (viele Abonnenten, fester Rang) und Plätze (eine Umsetzung)
 * Wozu:      Module sind geschichtet (unten Logik, oben UI). Manchmal muss unten etwas oben auslösen
 *            ("Gegner tot" -> Beute, Anzeige). Bindet die Logik dafür UI-Header ein, hängen die
 *            Übersetzungseinheiten im Kreis aneinander. Lösung: ein Header ohne Projekt-Includes,
 *            über den alle Rückwege laufen.
 * Ablauf:    1. hooks.hpp liegt ganz unten und bindet nur die Standardbibliothek ein.
 *            2. Kanal = Abonnenten mit Rang. on(fn, rank) sortiert stabil ein; fire() ruft alle in
 *               Rang-Reihenfolge.
 *            3. Platz = genau eine Umsetzung mit Ersatzwert. Bis jemand set() ruft, gilt der Ersatz
 *               (No-op), deshalb läuft die Logik auch ohne UI (Tests).
 *            4. Wer reagiert, meldet sich an; wer auslöst, ruft. Beide kennen nur hooks.
 * Herkunft:  AoeGrinder: src/hooks.ts, src/feedback.ts, src/ui/connect.ts, docs/architecture.md („Rückwege (E6)“)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra rueckwege-kanaele-und-plaetze.cpp -o /tmp/hooks && /tmp/hooks
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./hooks
 */
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <limits>
#include <string>
#include <utility>
#include <vector>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

// ===================== hooks.hpp (nur Standardbibliothek) =====================
template <typename... Args>
class Channel {
    struct Entry {
        std::function<void(Args...)> fn;
        int rank;
    };
    std::vector<Entry> entries_;

public:
    // Kleiner Rang zuerst; ohne Rang hinten an.
    void on(std::function<void(Args...)> fn, int rank = std::numeric_limits<int>::max()) {
        // upper_bound liefert die Stelle HINTER allen Einträgen mit gleichem oder kleinerem Rang:
        // gleicher Rang bleibt in Anmelde-Reihenfolge (stabil).
        auto pos = std::upper_bound(entries_.begin(), entries_.end(), rank,
                                    [](int r, const Entry& e) { return r < e.rank; });
        entries_.insert(pos, Entry{std::move(fn), rank});
    }

    void fire(Args... args) const {
        // Kopie: ein Abonnent darf sich während des Aufrufs anmelden, ohne den Iterator zu entwerten.
        const auto snapshot = entries_;
        for (const auto& e : snapshot) e.fn(args...);
    }
};

template <typename Signature>
class Slot {
    std::function<Signature> fn_;

public:
    explicit Slot(std::function<Signature> fallback) : fn_(std::move(fallback)) {}
    void set(std::function<Signature> fn) { fn_ = std::move(fn); }

    // Aufruf geht direkt durch; es wird bei jedem Aufruf die aktuelle Umsetzung benutzt.
    template <typename... A>
    auto operator()(A&&... args) const { return fn_(std::forward<A>(args)...); }
};

struct Hooks {
    // Die vergebenen Ränge stehen als Kommentar am Kanal, die einzige Stelle mit Überblick.
    // mob_death, rank: 10 plague (braucht den Mob noch unverändert), 30 loot, 50 stats
    Channel<const std::string&> mob_death;
    Slot<void(const std::string&)> show_result{[](const std::string&) {}};       // UI setzt, Run ruft
    Slot<int(const std::string&)> loot_bonus{[](const std::string&) { return 0; }};  // Legends setzt, Loot fragt
};

// Fallstrick: Ein globales `Hooks hooks;` hätte keine garantierte Initialisierungs-Reihenfolge gegenüber
// globalen Objekten in ANDEREN .cpp-Dateien, die sich im Konstruktor anmelden ("static initialization
// order fiasco"). Eine Funktion mit lokaler static-Variable baut das Objekt beim ersten Zugriff:
// das ist die C++-Entsprechung zu "das Modul ohne Imports ist immer zuerst da".
Hooks& hooks() {
    static Hooks instance;
    return instance;
}

// ===================== mobs.cpp (unten; kennt nur hooks) =====================
static std::vector<std::string> g_log;

void kill_mob(const std::string& mob) { hooks().mob_death.fire(mob); }

// ===================== run.cpp (Logik; kennt nur hooks, keine UI) =====================
void end_run(int kills) { hooks().show_result(std::to_string(kills) + " Kills"); }

int main() {
    // stats, loot, plague melden sich an, absichtlich in "falscher" Reihenfolge.
    hooks().mob_death.on([](const std::string& m) { g_log.push_back("stats:" + m); }, 50);
    hooks().mob_death.on([](const std::string& m) {
        g_log.push_back("loot:" + m + "+" + std::to_string(hooks().loot_bonus(m)));
    }, 30);
    hooks().mob_death.on([](const std::string& m) { g_log.push_back("plague:" + m); }, 10);
    hooks().mob_death.on([](const std::string& m) { g_log.push_back("late:" + m); });

    end_run(3);  // ohne UI: der Ersatz greift

    kill_mob("rat");
    CHECK((g_log == std::vector<std::string>{"plague:rat", "loot:rat+0", "stats:rat", "late:rat"}));

    std::vector<std::string> order;
    Channel<> ch;
    ch.on([&] { order.push_back("b1"); }, 20);
    ch.on([&] { order.push_back("a"); }, 10);
    ch.on([&] { order.push_back("b2"); }, 20);
    ch.fire();
    CHECK((order == std::vector<std::string>{"a", "b1", "b2"}));  // stabil bei gleichem Rang

    // Der Einstiegspunkt setzt die echten Umsetzungen ein, als Erstes.
    std::vector<std::string> shown;
    hooks().show_result.set([&](const std::string& text) { shown.push_back(text); });
    hooks().loot_bonus.set([](const std::string& m) { return m == "boss" ? 5 : 0; });
    end_run(7);
    g_log.clear();
    kill_mob("boss");
    CHECK(shown.size() == 1 && shown[0] == "7 Kills");
    CHECK(g_log[1] == "loot:boss+5");
    for (const auto& line : g_log) std::printf("%s ", line.c_str());
    std::puts("\nok");
}

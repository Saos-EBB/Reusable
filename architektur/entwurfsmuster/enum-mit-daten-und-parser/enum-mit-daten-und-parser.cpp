/*
 * Enum mit Feldern und Parser aus Freitext
 * Wozu:      Eine feste Menge von Werten (hier Statuseffekte), bei der jeder Wert eigene Daten trägt
 *            (Chance, Dauer, Schaden). C++-Enums können keine Felder haben; die Daten liegen deshalb
 *            in einer constexpr-Tabelle, die über den Enum-Wert indiziert wird.
 * Ablauf:    1. enum class Effect mit fortlaufenden Werten und einem Zähler-Eintrag am Ende.
 *            2. constexpr-Array EFFECTS in derselben Reihenfolge; static_assert prüft die Länge.
 *            3. data(effect) schlägt per Index nach.
 *            4. parse_effect(text): Stichworttabelle in fester Reihenfolge, erster Treffer gewinnt,
 *               sonst Effect::None.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Effect.java (dort als Java-Enum mit Konstruktor)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra enum-mit-daten-und-parser.cpp -o /tmp/effect && /tmp/effect
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./effect
 */
#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <string_view>
#include <utility>

// Eigene Prüfung statt assert(): das verschwindet mit -DNDEBUG.
#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

// enum class: keine stille Umwandlung in int, Namen liegen im eigenen Bereich (Effect::Burn).
enum class Effect { None, Burn, Freeze, Flinch, Poison, Count_ };

struct EffectData {
    std::string_view name;
    int chance;     // Prozent
    int duration;   // Runden
    double damage;  // Anteil der maximalen Lebenspunkte pro Runde
};

// Fallstrick: Die Reihenfolge MUSS der des Enums entsprechen, der Compiler prüft das nicht.
// Der Name in jeder Zeile hilft beim Gegenlesen; das static_assert fängt wenigstens vergessene Zeilen.
constexpr std::array EFFECTS{
    EffectData{"None", 0, 0, 0.0},
    EffectData{"Burn", 30, 100, 0.0625},
    EffectData{"Freeze", 20, 100, 0.0},
    EffectData{"Flinch", 100, 1, 0.0},
    EffectData{"Poison", 60, 3, 0.125},
};
static_assert(EFFECTS.size() == static_cast<std::size_t>(Effect::Count_),
              "Tabelle und Enum sind nicht gleich lang");

constexpr const EffectData& data(Effect e) { return EFFECTS[static_cast<std::size_t>(e)]; }

// Reihenfolge hat Bedeutung: "may poison or burn" enthält zwei Stichwörter, der frühere Eintrag gewinnt.
constexpr std::array<std::pair<std::string_view, Effect>, 4> KEYWORDS{{
    {"freeze", Effect::Freeze},
    {"flinch", Effect::Flinch},
    {"burn", Effect::Burn},
    {"poison", Effect::Poison},
}};

// Fallstrick: Stichwortsuche im Freitext ist brüchig ("cannot be burned" ergäbe Burn).
// Bestimmt man das Datenformat selbst, lieber den Namen als eigenes Feld speichern.
Effect parse_effect(std::string_view text) {
    std::string lower(text);
    // unsigned char: std::tolower mit negativem char (Umlaut in Latin-1/UTF-8) ist undefiniertes Verhalten.
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    for (const auto& [keyword, effect] : KEYWORDS) {
        if (lower.find(keyword) != std::string::npos) return effect;
    }
    return Effect::None;  // eigener Wert statt std::optional: der Aufrufer muss nichts prüfen
}

// switch ohne default: -Wall (-Wswitch) warnt dann, sobald ein Enum-Wert fehlt.
// Mit default wäre die Warnung weg und ein neuer Wert fiele still dort hinein.
std::string describe(Effect e) {
    switch (e) {
        case Effect::None:   return "kein Effekt";
        case Effect::Burn:
        case Effect::Poison: return "Schaden ueber " + std::to_string(data(e).duration) + " Runden";
        case Effect::Freeze: return "setzt aus";
        case Effect::Flinch: return "verliert eine Runde";
        case Effect::Count_: break;  // kein echter Wert, nur der Zähler
    }
    return "?";
}

int main() {
    CHECK(parse_effect("May BURN the target.") == Effect::Burn);
    CHECK(parse_effect("Deals damage.") == Effect::None);
    CHECK(parse_effect("May poison or burn.") == Effect::Burn);  // Tabellenreihenfolge entscheidet
    CHECK(data(Effect::Burn).chance == 30);
    static_assert(data(Effect::Poison).duration == 3);  // Nachschlagen geht schon zur Übersetzungszeit
    CHECK(describe(Effect::Flinch) == "verliert eine Runde");
    for (const auto& d : EFFECTS) {
        std::printf("%-7.*s chance=%3d%% duration=%3d damage=%.4f\n",
                    static_cast<int>(d.name.size()), d.name.data(), d.chance, d.duration, d.damage);
    }
    std::puts("ok");
}

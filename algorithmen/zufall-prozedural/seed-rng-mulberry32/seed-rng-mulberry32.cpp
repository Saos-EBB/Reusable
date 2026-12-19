/*
 * Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL
 *
 * Wozu:      Für erzeugte Karten, Tests mit Zufall oder "alle spielen dieselbe Runde" braucht man einen
 *            Generator, der aus demselben Seed immer dieselbe Zahlenfolge liefert, und einen Weg, aus
 *            einem Start-Seed beliebig viele weitere Seeds abzuleiten (Karte 1, Karte 2, Versuch 3 …).
 *            std::mt19937 liefert zwar überall dieselben Rohzahlen, aber die Verteilungen
 *            (std::uniform_int_distribution usw.) dürfen sich je Standardbibliothek unterscheiden, und
 *            ein Client in TypeScript kann sie nicht nachrechnen. Mit mulberry32 und eigenen Helfern
 *            kommt überall dieselbe Karte heraus.
 * Ablauf:    1. SeededRng rng(seed): jeder Aufruf rng() gibt eine Zahl in [0, 1)
 *               (mulberry32: ein 32-Bit-Zähler, dessen Wert durchgemischt wird).
 *            2. Helfer darauf: range (Kommazahl), next_int (beide Grenzen inklusive), pick, chance.
 *            3. mix_seed(teile...) macht per FNV-1a-Hash aus Text und Zahlen einen neuen Seed.
 *            4. seed_from_url liest ?seed=<n>; ohne gültigen Wert 0 = "kein fester Seed, selbst würfeln".
 *            5. Der Generator wird per Referenz an alle Funktionen durchgereicht, die Zufall brauchen.
 * Herkunft:  AoeGrinder: src/mapgen/rng.ts, tests/rng.test.ts; eigenes Projekt (privat): PainInTextForm/test/seed.ts;
 *            eigenes Projekt (privat): src/ct/dots.ts (mulberry); dort TypeScript
 * Braucht:   nichts außer der Standardbibliothek (geprüft mit g++ 13, C++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra seed-rng-mulberry32.cpp -o rng && ./rng
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen; Ausgabe zeichengleich
 *            mit der TypeScript-, Java- und Python-Fassung
 *
 * Fallstricke:
 * - Die Reihenfolge der rng()-Aufrufe ist Teil des Formats. Ein zusätzlicher Aufruf mitten im Generator
 *   verschiebt alles danach. In C++ kommt dazu: zwei rng()-Aufrufe in EINEM Ausdruck (f(rng(), rng()))
 *   haben keine festgelegte Reihenfolge. Jeden Aufruf in eine eigene Anweisung schreiben.
 * - Den Generator per Referenz übergeben. Eine Kopie würfelt dieselben Zahlen noch einmal.
 * - Nicht für Sicherheit (Tokens, Passwörter).
 */

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

class SeededRng {
public:
    explicit SeededRng(std::uint32_t seed) : state_(seed) {}

    // 0 <= x < 1. uint32_t läuft definiert über (anders als int): genau die 32-Bit-Rechnung.
    double operator()() {
        state_ += 0x6d2b79f5u;
        std::uint32_t t = state_;
        t = (t ^ (t >> 15)) * (t | 1u);
        t ^= t + (t ^ (t >> 7)) * (t | 61u);
        return (t ^ (t >> 14)) / 4294967296.0; // durch 2^32: die 1 wird nie erreicht
    }

    // a <= x < b
    double range(double a, double b) { return a + (*this)() * (b - a); }

    // a … b, beide inklusive (+1, damit b selbst vorkommt)
    int next_int(int a, int b) { return static_cast<int>(std::floor(a + (*this)() * (b - a + 1))); }

    template <typename T>
    const T& pick(const std::vector<T>& items) {
        if (items.empty()) throw std::invalid_argument("pick: leere Liste");
        return items[static_cast<std::size_t>((*this)() * static_cast<double>(items.size()))];
    }

    // true mit Wahrscheinlichkeit p
    bool chance(double p) { return (*this)() < p; }

private:
    std::uint32_t state_;
};

// FNV-1a über die mit "|" verbundenen Teile. Das Trennzeichen sorgt dafür, dass ("ab", "c") und
// ("a", "bc") verschiedene Seeds ergeben. Gehasht werden die Bytes des Textes (Quelltext in UTF-8
// speichern, dann ergeben Umlaute denselben Seed wie in den anderen Sprachen). Nur Text und ganze
// Zahlen übergeben: Kommazahlen schreibt jede Sprache anders als Text.
template <typename... Parts>
std::uint32_t mix_seed(const Parts&... parts) {
    std::ostringstream joined;
    [[maybe_unused]] bool first = true; // ohne Teile (mix_seed()) bleibt sie ungenutzt: kein Warning
    // Faltausdruck: für jeden Teil einmal ausgeführt, von links nach rechts.
    ((joined << (first ? "" : "|") << parts, first = false), ...);
    std::uint32_t h = 2166136261u;
    for (const unsigned char byte : joined.str()) { // unsigned: char darf ein Vorzeichen haben
        h ^= byte;
        h *= 16777619u;
    }
    return h;
}

// ?seed=<n> aus dem Query-Teil einer Adresse. Nur 1 bis 9 Ziffern gelten; alles andere ergibt
// 0 = kein fester Seed. Bei doppeltem Parameter zählt der erste.
std::uint32_t seed_from_url(std::string_view search) {
    if (search.starts_with('?')) search.remove_prefix(1);
    while (!search.empty()) {
        const std::size_t amp = search.find('&');
        const std::string_view pair = search.substr(0, amp);
        search = amp == std::string_view::npos ? std::string_view{} : search.substr(amp + 1);
        if (!pair.starts_with("seed=")) continue;
        const std::string_view raw = pair.substr(5);
        if (raw.empty() || raw.size() > 9) return 0;
        std::uint32_t value = 0;
        for (const char ch : raw) {
            if (ch < '0' || ch > '9') return 0;
            value = value * 10 + static_cast<std::uint32_t>(ch - '0');
        }
        return value;
    }
    return 0;
}

// --- Demo ---
// Eine Funktion mit Zufall bekommt den Generator als Parameter (Referenz!), statt selbst zu würfeln.
static std::string build_row(SeededRng& rng, int length) {
    static const std::vector<char> ground{'.', '.', '~'};
    std::string row;
    for (int i = 0; i < length; i++) row += rng.chance(0.2) ? '#' : rng.pick(ground);
    return row;
}

// Eigene Prüfung statt assert(): assert verschwindet mit -DNDEBUG.
static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "Prüfung fehlgeschlagen: " << what << "\n";
        std::exit(1);
    }
}

template <typename T>
static std::string join(const std::vector<T>& items, const char* separator) {
    std::ostringstream out;
    for (std::size_t i = 0; i < items.size(); i++) out << (i ? separator : "") << items[i];
    return out.str();
}

int main() {
    SeededRng fixed(4242);
    std::vector<long long> first;
    for (int i = 0; i < 3; i++) first.push_back(std::llround(fixed() * 1e9));
    std::cout << "first=" << join(first, ",") << "\n";
    check(join(first, ",") == "546706134,278608789,931236917", "feste Werte mulberry32 (dürfen sich nie ändern)");

    const std::vector<std::uint32_t> mixed{mix_seed("wald", 4242, 0), mix_seed(4242, "portal", 1), mix_seed()};
    std::cout << "mix=" << join(mixed, ",") << "\n";
    check(join(mixed, ",") == "2037677191,3029907482,2166136261", "feste Werte FNV-1a (dürfen sich nie ändern)");
    check(mix_seed("ab", "c") != mix_seed("a", "bc"), "Trennzeichen hält die Teile auseinander");

    SeededRng rng(7);
    std::vector<int> dice;
    for (int i = 0; i < 8; i++) {
        dice.push_back(rng.next_int(1, 6));
        check(dice.back() >= 1 && dice.back() <= 6, "next_int bleibt in den Grenzen");
    }
    const std::vector<std::string> letters{"a", "b", "c"};
    const std::string picked = rng.pick(letters);
    const bool coin = rng.chance(0.5);
    const auto ranged = static_cast<long long>(std::floor(rng.range(-3, 5) * 1000));
    std::cout << "dice=" << join(dice, ",") << " pick=" << picked << " chance=" << std::boolalpha << coin << " range=" << ranged << "\n";
    check(ranged >= -3000 && ranged < 5000, "range bleibt in den Grenzen");

    // Ein Start-Seed, daraus je Karte ein eigener Seed: derselbe Start-Seed spielt denselben Lauf nach.
    const std::uint32_t run_seed = 4242;
    std::vector<std::string> rows;
    for (int n = 1; n <= 3; n++) {
        SeededRng map_rng(mix_seed(run_seed, "map", n));
        rows.push_back(build_row(map_rng, 16));
    }
    std::cout << "maps=" << join(rows, "|") << "\n";
    SeededRng again(mix_seed(run_seed, "map", 1));
    check(build_row(again, 16) == rows[0], "gleicher Seed, gleiche Karte");
    check(std::set<std::string>(rows.begin(), rows.end()).size() == 3, "abgeleitete Seeds ergeben verschiedene Karten");

    std::vector<std::uint32_t> from_url;
    for (const char* s : {"?seed=4242", "?seed=abc", "?other=1", "?seed=-5", ""}) from_url.push_back(seed_from_url(s));
    std::cout << "url=" << join(from_url, ",") << "\n";
    check(join(from_url, ",") == "4242,0,0,0,0", "Seed aus der URL");

    bool threw = false;
    try {
        rng.pick(std::vector<int>{});
    } catch (const std::invalid_argument&) {
        threw = true;
    }
    check(threw, "pick auf leerer Liste wirft");
    std::cout << "ok\n";
}

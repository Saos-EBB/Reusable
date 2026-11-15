/*
 * Suche per Stream: filter, findFirst, orElseThrow (C++-Fassung)
 *
 * Wozu:      Ein Element in einem Vektor nach einem Textfeld suchen und sauber scheitern, wenn es
 *            keins gibt: der Aufrufer bekommt eine Referenz auf das Objekt oder eine Ausnahme.
 * Ablauf:    1. Suchbegriff einmal normalisieren (trimmen, Kleinbuchstaben).
 *            2. std::ranges::find_if mit dem Prädikat: hört beim ersten Treffer auf.
 *            3. Iterator == end() heißt "nichts gefunden" -> Ausnahme werfen.
 *            4. Gegenstück zum Löschen: std::erase_if liefert die Anzahl der entfernten Elemente.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Management/PM.java (Java-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra stream-suche-mit-optional.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cctype>
#include <iostream>
#include <ranges>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

struct Person {
    std::string first_name;
    std::string last_name;
    int age;
};

struct ItemNotFound : std::runtime_error {
    using std::runtime_error::runtime_error;
};

// Nur ASCII. Für Umlaute bräuchte man eine Unicode-Bibliothek (ICU); std::tolower arbeitet byteweise.
static std::string normalize(std::string_view text) {
    auto is_space = [](unsigned char c) { return std::isspace(c) != 0; };
    while (!text.empty() && is_space(text.front())) text.remove_prefix(1);
    while (!text.empty() && is_space(text.back())) text.remove_suffix(1);
    std::string out(text);
    // unsigned char: std::tolower mit negativem char (z. B. UTF-8-Bytes) ist undefiniertes Verhalten.
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

// Gibt eine Referenz in den Vektor zurück: sie wird ungültig, sobald der Vektor wächst oder schrumpft.
// Wer das Ergebnis länger behält, kopiert es.
const Person& find_by_last_name(const std::vector<Person>& persons, std::string_view last_name) {
    const std::string wanted = normalize(last_name);
    auto it = std::ranges::find_if(persons, [&](const Person& p) { return normalize(p.last_name) == wanted; });
    // Den end()-Iterator nie dereferenzieren. Das ist die Stelle, an der Java orElseThrow aufruft.
    if (it == persons.end()) {
        throw ItemNotFound("Person mit Nachnamen '" + std::string(last_name) + "' nicht gefunden.");
    }
    return *it;
}

std::vector<std::string> first_adult_last_names(const std::vector<Person>& persons, std::size_t limit) {
    std::vector<std::string> names;
    // Views sind faul wie Java-Streams; sortieren geht aber nur auf einem echten Container.
    for (const auto& name : persons | std::views::filter([](const Person& p) { return p.age >= 18; })
                                    | std::views::transform(&Person::last_name)) {
        names.push_back(name);
    }
    std::ranges::sort(names);
    if (names.size() > limit) names.resize(limit);
    return names;
}

std::size_t remove_by_last_name(std::vector<Person>& persons, std::string_view last_name) {
    const std::string wanted = normalize(last_name);
    // std::erase_if (C++20) ersetzt das alte erase(remove_if(...), end())-Idiom.
    return std::erase_if(persons, [&](const Person& p) { return normalize(p.last_name) == wanted; });
}

static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

int main() {
    std::vector<Person> persons{
        {"Ada", "Lovelace", 36}, {"Alan", "Turing", 41}, {"Tim", "Turing", 12}, {"Grace", "Hopper", 85}};

    check(find_by_last_name(persons, "  tURING ").first_name == "Alan", "tolerante Suche");

    bool thrown = false;
    try {
        find_by_last_name(persons, "Nobody");
    } catch (const ItemNotFound& e) {
        thrown = true;
        std::cout << "erwartet: " << e.what() << '\n';
    }
    check(thrown, "Ausnahme bei fehlendem Treffer");

    check(first_adult_last_names(persons, 2) == std::vector<std::string>{"Hopper", "Lovelace"}, "Kette");
    check(remove_by_last_name(persons, "hopper") == 1, "löschen");
    check(remove_by_last_name(persons, "hopper") == 0, "zweites Löschen");
    std::cout << "ok\n";
}

/*
 * Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen
 *
 * Wozu:      Eine Konfigdatei enthält eine Liste gleichartiger Einträge (hier: Suchanfragen pro Portal), die
 *            ein Mensch pflegt. Ein Tippfehler in einem von zwanzig Einträgen soll weder still verschluckt
 *            werden noch den ganzen Lauf kosten. Jeder Adapter beschreibt seine Felder als Daten.
 * Ablauf:    1. Schema pro Adapter: Liste von QueryField (key, required).
 *            2. check_query(schema, query) liefert Probleme als Daten: std::variant<Missing, Unknown>.
 *            3. describe macht daraus Text (std::visit).
 *            4. usable_queries filtert beim Lauf: fehlerhafte Einträge fallen mit Warnung heraus.
 *            5. Beim Speichern dieselbe Prüfung streng anwenden: irgendein Problem → nichts schreiben.
 * Herkunft:  eigenes Projekt (privat): lib/query-schema.ts, lib/config-store.ts (validateSources); hier nach C++ übertragen
 * Braucht:   C++20, nur Standardbibliothek
 * Starten:   g++ -std=c++20 -Wall -Wextra query-schema-pruefung-an-der-grenze.cpp -o query-schema && ./query-schema
 * Geprüft:   ja, am 2026-11-15 mit g++ 13 -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 */
#include <algorithm>
#undef NDEBUG  // die Demo prüft mit assert und ruft darin auf; nie wegoptimieren lassen
#include <cassert>
#include <cctype>
#include <functional>
#include <iostream>
#include <string>
#include <utility>
#include <variant>
#include <vector>

struct QueryField {
    std::string key;
    bool required = false;
};

struct Adapter {
    std::string name;
    std::vector<QueryField> query_schema;
};

// Vektor aus Paaren statt std::map: Die Reihenfolge der Datei bleibt erhalten, damit Meldungen in der
// Reihenfolge erscheinen, in der der Mensch die Schlüssel geschrieben hat.
using Query = std::vector<std::pair<std::string, std::string>>;

// Probleme als Datentypen statt als fertige Sätze: Tests vergleichen Werte, und der Aufrufer kann auf
// die Art reagieren. Kommt eine dritte Art dazu, bricht jedes std::visit ohne passenden Zweig beim Übersetzen.
struct Missing {
    std::string key;
    bool operator==(const Missing&) const = default;
};
struct Unknown {
    std::string key;
    std::vector<std::string> expected;
    bool operator==(const Unknown&) const = default;
};
using Problem = std::variant<Missing, Unknown>;

static bool is_blank(const std::string& s) {
    return std::all_of(s.begin(), s.end(), [](unsigned char c) { return std::isspace(c) != 0; });
}

/** Leerer Vektor = in Ordnung. */
std::vector<Problem> check_query(const std::vector<QueryField>& schema, const Query& query) {
    std::vector<std::string> known;
    for (const auto& f : schema) known.push_back(f.key);

    std::vector<Problem> problems;
    for (const auto& f : schema) {
        if (!f.required) continue;
        auto it = std::find_if(query.begin(), query.end(), [&](const auto& kv) { return kv.first == f.key; });
        // Nur Leerzeichen zählt als fehlend, sonst geht eine leere Suche hinaus.
        if (it == query.end() || is_blank(it->second)) problems.emplace_back(Missing{f.key});
    }
    for (const auto& [key, value] : query) {
        (void)value;
        // Unbekannte Schlüssel sind fast immer Tippfehler ("locaton").
        if (std::find(known.begin(), known.end(), key) == known.end()) problems.emplace_back(Unknown{key, known});
    }
    return problems;
}

template <class... Ts> struct overloaded : Ts... { using Ts::operator()...; };

std::string describe(const Problem& p) {
    return std::visit(overloaded{
        [](const Missing& m) { return "Pflichtfeld \"" + m.key + "\" fehlt"; },
        [](const Unknown& u) {
            std::string list;
            for (const auto& e : u.expected) list += (list.empty() ? "" : ", ") + e;
            return "unbekannter Schlüssel \"" + u.key + "\", erwartet: " + list;
        },
    }, p);
}

/**
 * Beim Lauf nachsichtig: Der Rest läuft weiter. `warn` ist ein Parameter, damit Tests die Meldungen
 * einsammeln können, ohne std::cerr umzuleiten.
 */
std::vector<Query> usable_queries(const Adapter& adapter, const std::vector<Query>& queries,
                                  const std::function<void(const std::string&)>& warn) {
    std::vector<Query> usable;
    for (std::size_t i = 0; i < queries.size(); ++i) {
        const auto problems = check_query(adapter.query_schema, queries[i]);
        if (problems.empty()) {
            usable.push_back(queries[i]);
            continue;
        }
        std::string text;
        for (const auto& p : problems) text += (text.empty() ? "" : "; ") + describe(p);
        warn("[" + adapter.name + "] Anfrage " + std::to_string(i + 1) + " übersprungen: " + text);
    }
    return usable;
}

/** Beim Speichern streng: Ist das Ergebnis nicht leer, wird nichts geschrieben. */
std::vector<std::string> validate_for_save(const Adapter& adapter, const std::vector<Query>& queries) {
    std::vector<std::string> errors;
    for (std::size_t i = 0; i < queries.size(); ++i)
        for (const auto& p : check_query(adapter.query_schema, queries[i]))
            errors.push_back("Anfrage " + std::to_string(i + 1) + ": " + describe(p));
    return errors;
}

int main() {
    const Adapter jobs{"jobs", {{"keyword", true}, {"location", false}}};

    assert(check_query(jobs.query_schema, {{"keyword", "python"}, {"location", "Wien"}}).empty());
    const auto problems = check_query(jobs.query_schema, {{"keyword", "   "}, {"locaton", "Wien"}});
    assert((problems == std::vector<Problem>{Missing{"keyword"}, Unknown{"locaton", {"keyword", "location"}}}));

    std::vector<std::string> warnings;
    const std::vector<Query> queries{{{"keyword", "python"}}, {{"location", "Graz"}}, {{"keyword", "java"}, {"location", "Linz"}}};
    const auto usable = usable_queries(jobs, queries, [&](const std::string& m) { warnings.push_back(m); });
    assert((usable == std::vector<Query>{queries[0], queries[2]}));  // zwei von drei laufen
    assert((warnings == std::vector<std::string>{"[jobs] Anfrage 2 übersprungen: Pflichtfeld \"keyword\" fehlt"}));

    assert(validate_for_save(jobs, {queries[0]}).empty());
    assert((validate_for_save(jobs, {{{"keyword", "x"}, {"page", "2"}}}) ==
            std::vector<std::string>{"Anfrage 1: unbekannter Schlüssel \"page\", erwartet: keyword, location"}));

    std::cout << "ok: Probleme als Daten, Lauf überspringt, Speichern lehnt ab\n";
}

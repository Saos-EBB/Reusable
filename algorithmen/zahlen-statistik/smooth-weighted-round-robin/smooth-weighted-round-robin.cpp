/*
 * Gewichteter Ablaufplan: Smooth Weighted Round-Robin
 *
 * Wozu:      Mehrere Ziele (Endpunkte im Lasttest, Server hinter einem Load-Balancer, Job-Arten) sollen
 *            in festen Anteilen drankommen, z. B. 70/20/10. Naiv hintereinander gelegt (7x A, 2x B, 1x C)
 *            entstehen Blöcke; dieser Algorithmus verstreut die Einträge gleichmäßig und ist dabei
 *            vollständig deterministisch (kein Zufall, wiederholbare Läufe).
 * Ablauf:    1. Gewichte je Ziel bestimmen (hier: je Key oder je Gruppe, Gruppenanteil gleich aufgeteilt).
 *            2. Ziele mit Gewicht 0 entfernen. Sind alle Gewichte gleich: einfaches Reihum, fertig.
 *            3. Sonst pro Slot: zu JEDEM Zähler sein Gewicht addieren, das Ziel mit dem größten Zähler
 *               gewinnt den Slot, sein Zähler wird um die GewichtsSUMME verringert.
 *            4. Den Plan (Liste von Indizes) zyklisch abarbeiten.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/endpoints.cpp (apply_weights, build_schedule),
 *            targets/yourbrand/weights.tsv; JS-Gegenstück engine/cpp/ui/mix.js
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra smooth-weighted-round-robin.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cstdint>
#include <iostream>
#include <map>
#include <numeric>
#include <string>
#include <vector>

// Warum es funktioniert: Die Summe aller Zähler ist nach jedem Slot wieder 0 (es kommt die Gewichtssumme
// dazu und wird einmal abgezogen). Wer gerade dran war, fällt weit zurück und muss sich erst wieder
// "hocharbeiten"; ein schweres Ziel schafft das schneller. Nach sum(weights) Slots stehen alle Zähler
// wieder auf 0 und das Muster wiederholt sich.
//
// Ganzzahlige Gewichte (Promille, Prozent mal 100 ...) statt double: mit Gleitkomma sammeln sich über
// tausende Slots Rundungsreste an, und der Plan kann von Rechner zu Rechner anders ausfallen.
std::vector<std::size_t> build_schedule(const std::vector<std::int64_t>& weights, std::size_t length) {
    std::vector<std::size_t> schedule;
    if (weights.empty()) return schedule;

    // Abkürzung: Alle gleich schwer heißt schlichtes Reihum, ein Durchgang genügt als Plan.
    if (std::ranges::all_of(weights, [&](std::int64_t w) { return w == weights.front(); })) {
        schedule.resize(weights.size());
        std::iota(schedule.begin(), schedule.end(), std::size_t{0});
        return schedule;
    }

    const std::int64_t total = std::accumulate(weights.begin(), weights.end(), std::int64_t{0});
    std::vector<std::int64_t> current(weights.size(), 0);
    schedule.reserve(length);
    for (std::size_t slot = 0; slot < length; ++slot) {
        std::size_t best = 0;
        for (std::size_t i = 0; i < weights.size(); ++i) {
            current[i] += weights[i];
            // Striktes ">": bei Gleichstand gewinnt der kleinere Index. Das macht den Plan eindeutig.
            // Der Vergleich mit current[best] stimmt, weil best < i bereits erhöht wurde.
            if (current[i] > current[best]) best = i;
        }
        current[best] -= total;
        schedule.push_back(best);
    }
    return schedule;
}

// --- Gewichte auflösen: Anteil je Key oder je Gruppe ---
struct Endpoint {
    std::string key;
    std::string group;
    bool sendable = true;      // false z. B. wenn ein Platzhalter im Pfad nicht gefüllt werden kann
    std::int64_t weight = 0;   // wird von resolve_weights gesetzt
};

struct WeightRules {
    std::map<std::string, std::int64_t> by_key;    // gilt genau für diesen Endpunkt
    std::map<std::string, std::int64_t> by_group;  // wird auf die Endpunkte der Gruppe aufgeteilt
    std::int64_t rest = 0;                         // für Gruppen ohne eigene Zeile (Standard 0 = fällt weg)
};

// Gibt nur die Endpunkte zurück, die im Plan vorkommen sollen.
std::vector<Endpoint> resolve_weights(std::vector<Endpoint> endpoints, const WeightRules& rules) {
    // Nicht sendbare ZUERST entfernen: nur so verteilt sich ihr Gruppenanteil auf die übrigen der Gruppe,
    // statt verloren zu gehen.
    std::erase_if(endpoints, [](const Endpoint& ep) { return !ep.sendable; });

    std::map<std::string, std::int64_t> group_size;  // nur Mitglieder OHNE eigenen Key-Anteil teilen sich den Gruppenanteil
    for (const auto& ep : endpoints)
        if (!rules.by_key.contains(ep.key)) ++group_size[ep.group];

    for (auto& ep : endpoints) {
        if (const auto it = rules.by_key.find(ep.key); it != rules.by_key.end()) {
            ep.weight = it->second;
        } else {
            const auto group = rules.by_group.find(ep.group);
            const std::int64_t share = group != rules.by_group.end() ? group->second : rules.rest;
            // Ganzzahlige Division: Gewichte so fein wählen (z. B. Promille), dass der Teilungsrest
            // keine Rolle spielt. group_size ist hier nie 0, weil ep selbst mitgezählt wurde.
            ep.weight = share / group_size[ep.group];
        }
    }
    std::erase_if(endpoints, [](const Endpoint& ep) { return ep.weight <= 0; });
    return endpoints;
}

static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

int main() {
    // Das klassische Beispiel 5:1:1. Geblockt wäre es "aaaaabc".
    std::string pattern;
    for (std::size_t i : build_schedule({5, 1, 1}, 7)) pattern += "abc"[i];
    std::cout << pattern << '\n';
    check(pattern == "aabacaa", "5:1:1 ergibt aabacaa");

    check(build_schedule({3, 3, 3}, 10000) == std::vector<std::size_t>{0, 1, 2}, "gleiche Gewichte: Reihum");
    check(build_schedule({}, 10).empty(), "keine Ziele");

    // Anteile stimmen exakt, wenn die Planlänge ein Vielfaches der Gewichtssumme ist.
    const auto schedule = build_schedule({70, 20, 10}, 10000);
    std::vector<int> counts(3, 0);
    for (std::size_t i : schedule) ++counts[i];
    check(counts == std::vector<int>{7000, 2000, 1000}, "Anteile 70/20/10");
    // Gleichmäßig verstreut: das seltene Ziel (10 %) kommt nie zweimal direkt hintereinander.
    for (std::size_t s = 1; s < schedule.size(); ++s) check(!(schedule[s] == 2 && schedule[s - 1] == 2), "kein Block");

    // Gewichte in Promille. chat_send hat einen eigenen Anteil, die übrigen Chat-Endpunkte teilen sich 300.
    const WeightRules rules{{{"chat_send", 200}}, {{"chat", 300}, {"profile", 500}}, 0};
    const auto resolved = resolve_weights(
        {{"chat_list", "chat"}, {"chat_read", "chat"}, {"chat_send", "chat"}, {"chat_export", "chat", false},
         {"profile_view", "profile"}, {"admin_stats", "admin"}},
        rules);
    std::string summary;
    for (const auto& ep : resolved) summary += ep.key + "=" + std::to_string(ep.weight) + " ";
    std::cout << summary << '\n';
    // chat_export ist nicht sendbar und fällt weg; admin hat keine Zeile und rest = 0, fällt auch weg.
    check(summary == "chat_list=150 chat_read=150 chat_send=200 profile_view=500 ", "Gewichte aufgelöst");

    // Benutzung: Der Plan wird einmal gebaut und dann zyklisch gelesen. Mehrere Threads teilen sich
    // dafür einen std::atomic<size_t>-Zähler: schedule[counter.fetch_add(1) % schedule.size()].
    std::cout << "ok\n";
}

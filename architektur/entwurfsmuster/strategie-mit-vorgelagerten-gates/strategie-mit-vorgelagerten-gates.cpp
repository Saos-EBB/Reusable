/*
 * Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil
 * Wozu:      Eine Entscheidung ("passt diese Stellenanzeige?") kann billig per Regex oder teuer per
 *            Sprachmodell getroffen werden. Beide Wege sollen austauschbar sein und dasselbe Ergebnis
 *            liefern; eindeutige Fälle sollen den teuren Weg nicht erreichen; und ein Fehler darf nie
 *            dazu führen, dass etwas still aussortiert wird.
 * Ablauf:    1. decide() prüft zuerst deterministische Gates (Ausschlusswörter im Titel).
 *               Treffer -> sofort FilteredOut, die Strategie wird nicht aufgerufen.
 *            2. Sonst ruft decide() die gewählte Strategie auf. Eine Strategie ist hier ein
 *               std::function<Decision(const Posting&)>; eine Klassenhierarchie braucht es nicht.
 *            3. Jede Strategie liefert dieselbe Decision: Matched | Uncertain | FilteredOut (+ Grund).
 *            4. Die Modell-Strategie lässt das Modell nur Einzelkriterien mit Ja/Nein/Unsicher
 *               beantworten; die Abbildung auf die Entscheidung macht Code (map_judgment).
 *            5. Ungültige Antwort oder Fehler -> Uncertain (Prüfstapel), nie Ablehnung.
 * Herkunft:  eigenes Projekt (privat): lib/filter-decide.ts, lib/filter-types.ts, lib/filter-regex.ts,
 *            lib/filter-nimble.ts, lib/filter-judgment.ts, lib/title-filter.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: lib/filter-decide.ts, lib/filter-llm.ts
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20). Das Modell ist hier eine eingesetzte Funktion.
 * Starten:   g++ -std=c++20 -Wall -Wextra strategie-mit-vorgelagerten-gates.cpp -o /tmp/filter && /tmp/filter
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./filter
 */
#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <functional>
#include <map>
#include <optional>
#include <regex>
#include <stdexcept>
#include <string>
#include <utility>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

struct Posting {
    std::string title;
    std::string text;
};

enum class Status { Matched, Uncertain, FilteredOut };

// Dieses Urteil getrennt vom Arbeitsstatus des Datensatzes speichern, sonst überschreibt der
// nächste Arbeitsschritt, warum etwas im Stapel gelandet ist.
struct Decision {
    Status status;
    std::string rejected_by;  // nachvollziehbarer Grund, nur bei FilteredOut
};

using Strategy = std::function<Decision(const Posting&)>;

static std::string to_lower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return s;
}

// ---------- Gate: billig, deterministisch, für alle Strategien gleich ----------
std::optional<Decision> title_gate(const std::string& title) {
    // Vereinfachung gegenüber dem Original: Suche im ganzen Titel statt pro Wort.
    const std::string lower = to_lower(title);
    for (const char* term : {"senior", "lead", "principal"}) {
        if (lower.find(term) != std::string::npos)
            return Decision{Status::FilteredOut, std::string("Titel enthaelt '") + term + "'"};
    }
    return std::nullopt;
}

// ---------- Strategie 1: Regex ----------
Decision regex_strategy(const Posting& posting) {
    // static: std::regex zu bauen ist teuer, deshalb nur einmal.
    static const std::regex years(R"(mindestens (\d+) jahre)", std::regex::icase);
    static const std::regex junior(R"(\bjunior\b|berufseinsteiger)", std::regex::icase);
    std::smatch m;
    if (std::regex_search(posting.text, m, years) && std::stoi(m[1]) >= 3)
        return {Status::FilteredOut, "Erfahrung: '" + m.str() + "'"};
    if (std::regex_search(posting.text, junior)) return {Status::Matched, ""};
    // Die Regex-Strategie lehnt nur ab, was sie SICHER erkennt. Alles andere ist Uncertain.
    return {Status::Uncertain, ""};
}

// ---------- Strategie 2: Modell urteilt über Einzelkriterien, Code entscheidet ----------
enum class Tri { Ja, Nein, Unsicher };
struct Judgment {
    Tri relevant_role;
    Tri needs_senior_experience;
};
using RawAnswer = std::map<std::string, std::string>;
using Judge = std::function<RawAnswer(const Posting&)>;  // schickt den Text ans Modell

static std::optional<Tri> parse_tri(const RawAnswer& raw, const std::string& key) {
    const auto it = raw.find(key);
    if (it == raw.end()) return std::nullopt;
    if (it->second == "ja") return Tri::Ja;
    if (it->second == "nein") return Tri::Nein;
    if (it->second == "unsicher") return Tri::Unsicher;
    return std::nullopt;
}

// Die Antwort eines Modells ist fremde Eingabe: strikt prüfen.
std::optional<Judgment> parse_judgment(const RawAnswer& raw) {
    const auto role = parse_tri(raw, "relevant_role");
    const auto experience = parse_tri(raw, "needs_senior_experience");
    if (!role || !experience) return std::nullopt;
    return Judgment{*role, *experience};
}

// Kriterien -> Entscheidung, rein. Das Modell sagt nie "ablehnen", es beantwortet Fragen.
Decision map_judgment(const std::optional<Judgment>& j) {
    if (!j) return {Status::Uncertain, ""};  // nie wegen eines Fehlers ablehnen
    if (j->relevant_role == Tri::Nein) return {Status::FilteredOut, "Rolle passt nicht"};
    if (j->needs_senior_experience == Tri::Ja) return {Status::FilteredOut, "Erfahrung gefordert"};
    if (j->relevant_role == Tri::Ja && j->needs_senior_experience == Tri::Nein) return {Status::Matched, ""};
    return {Status::Uncertain, ""};
}

Strategy make_model_strategy(Judge judge, int retries = 1) {
    // judge per Wert in die Lambda kopieren: eine Referenz würde hängen, sobald der Aufrufer
    // sein Objekt wegräumt und die Strategie weiterlebt.
    return [judge = std::move(judge), retries](const Posting& posting) {
        for (int attempt = 0; attempt <= retries; ++attempt) {
            try {
                if (const auto judgment = parse_judgment(judge(posting))) return map_judgment(judgment);
            } catch (const std::exception&) {
                // Netz- oder Serverfehler: wie ungültige Antwort behandeln. In echt loggen.
            }
        }
        return map_judgment(std::nullopt);
    };
}

// ---------- Orchestrator ----------
Decision decide(const Posting& posting, const Strategy& strategy) {
    if (auto gated = title_gate(posting.title)) return *gated;
    return strategy(posting);
}

Strategy resolve_strategy(const std::string& mode, Judge judge) {
    if (mode == "regex") return regex_strategy;
    if (mode == "model") return make_model_strategy(std::move(judge));
    throw std::invalid_argument("Ungueltiger Modus '" + mode + "'. Erlaubt: regex, model");
}

int main() {
    int calls = 0;
    std::deque<std::optional<RawAnswer>> answers;  // nullopt = "Modell wirft"
    Judge fake_judge = [&](const Posting&) {
        ++calls;
        auto next = std::move(answers.front());
        answers.pop_front();
        if (!next) throw std::runtime_error("Verbindung weg");
        return *next;
    };
    const Strategy model = resolve_strategy("model", fake_judge);

    // 1. Gate greift: das Modell wird nicht aufgerufen.
    CHECK(decide({"Senior Developer", ""}, model).status == Status::FilteredOut && calls == 0);

    // 2. Gültige Antwort -> Code bildet ab.
    answers.push_back(RawAnswer{{"relevant_role", "ja"}, {"needs_senior_experience", "nein"}});
    CHECK(decide({"Developer", ""}, model).status == Status::Matched);
    answers.push_back(RawAnswer{{"relevant_role", "ja"}, {"needs_senior_experience", "unsicher"}});
    CHECK(decide({"Developer", ""}, model).status == Status::Uncertain);

    // 3. Erst kaputt, dann gültig: der zweite Versuch zählt.
    calls = 0;
    answers.push_back(RawAnswer{{"relevant_role", "vielleicht"}});
    answers.push_back(RawAnswer{{"relevant_role", "nein"}, {"needs_senior_experience", "nein"}});
    CHECK(decide({"Koch", ""}, model).status == Status::FilteredOut && calls == 2);

    // 4. Zweimal Fehler -> Uncertain, nie FilteredOut.
    answers.push_back(std::nullopt);
    answers.push_back(RawAnswer{});
    CHECK(decide({"Developer", ""}, model).status == Status::Uncertain);

    // 5. Dieselbe Decision-Form aus der Regex-Strategie.
    const Strategy regex = resolve_strategy("regex", fake_judge);
    CHECK(decide({"Dev", "Mindestens 5 Jahre Erfahrung"}, regex).status == Status::FilteredOut);
    CHECK(decide({"Dev", "Junior willkommen"}, regex).status == Status::Matched);
    CHECK(decide({"Dev", "Wir suchen dich"}, regex).status == Status::Uncertain);
    std::puts("ok");
}

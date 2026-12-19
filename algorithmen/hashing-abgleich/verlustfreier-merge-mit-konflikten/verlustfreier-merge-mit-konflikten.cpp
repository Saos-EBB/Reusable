/*
 * Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden
 * Wozu:      Ein Bestand (hier: ein Lebenslauf-Profil) bekommt einen zweiten Import, etwa aus einem neueren
 *            Dokument. Der Import darf nur hinzufügen oder anreichern. Wo beide Seiten etwas Verschiedenes
 *            behaupten, entscheidet nicht der Code: der bestehende Wert bleibt, der Widerspruch geht als
 *            Konflikt an die Oberfläche. Falsch geraten stünde sonst eine falsche Angabe im Profil.
 * Ablauf:    1. Für jeden neuen Eintrag den passenden bestehenden suchen (normalisierter Name, bei Zeiträumen
 *               zusätzlich Überlappung).
 *            2. Kein Treffer: anhängen (bei ID-Kollision neue ID vergeben).
 *            3. Treffer: Feld für Feld zusammenführen. Leer + Wert = Wert. Gleich = bleibt. Verschieden = Konflikt
 *               melden, bestehender Wert bleibt. Listen werden vereinigt.
 *            4. Ergebnis: neuer Bestand, Konfliktliste, Zähler. Der alte Bestand wird nicht verändert.
 * Herkunft:  eigenes Projekt (privat): profile/merge.ts, test/merge.test.ts (TypeScript, hier nach C++ übertragen)
 * Braucht:   C++20 (geprüft mit g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra verlustfreier-merge-mit-konflikten.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 *
 * Einschränkung: normalize_name() kennt nur ASCII; "Müller" und "Muller" gelten hier als verschieden (alle
 * Nicht-ASCII-Bytes werden verworfen, also "mller" gegen "muller"). Für echte Namen eine Unicode-Bibliothek
 * (ICU) nehmen. Die neue ID bei Kollision ist ein Zähler statt einer UUID (die Standardbibliothek hat keine).
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <cstddef>
#include <iostream>
#include <limits>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

struct Conflict {
    std::string id, label, field, existing, incoming;  // label: lesbar für die Oberfläche
    bool operator==(const Conflict&) const = default;
};

// ---- Bausteine ----
// "ACME GmbH" und "Acme-GmbH " sind derselbe Name: klein, nur Buchstaben und Ziffern.
std::string normalize_name(const std::string& value) {
    std::string out;
    for (unsigned char ch : value)
        if (ch < 0x80 && std::isalnum(ch)) out += static_cast<char>(std::tolower(ch));
    return out;
}

// Kurzformen, die Leute wirklich schreiben. Absichtlich klein gehalten: eine lange Liste fängt an, Dinge
// zusammenzulegen, die sich nur ähnlich sehen.
std::string normalize_skill(const std::string& name) {
    static const std::map<std::string, std::string> aliases{
        {"js", "javascript"}, {"ts", "typescript"}, {"postgres", "postgresql"}, {"k8s", "kubernetes"}};
    const std::string key = normalize_name(name);
    const auto it = aliases.find(key);
    return it == aliases.end() ? key : it->second;
}

// Monate seit dem Jahr 0. Damit lassen sich "2021" und "2021-03" vergleichen: ein bloßes Jahr steht als Anfang
// für Januar und als Ende für Dezember.
static long to_month(const std::string& point, bool as_end) {
    const auto dash = point.find('-');
    if (dash == std::string::npos) return std::stol(point) * 12 + (as_end ? 11 : 0);
    return std::stol(point.substr(0, dash)) * 12 + std::stol(point.substr(dash + 1)) - 1;
}

using OptString = std::optional<std::string>;  // leer = nicht angegeben; bei "to" heißt leer "läuft noch"

bool periods_overlap(const std::string& a_from, const OptString& a_to, const std::string& b_from, const OptString& b_to) {
    const long a_end = a_to ? to_month(*a_to, true) : std::numeric_limits<long>::max();
    const long b_end = b_to ? to_month(*b_to, true) : std::numeric_limits<long>::max();
    return to_month(a_from, false) <= b_end && to_month(b_from, false) <= a_end;
}

// Vereinigt zwei Listen; die Schreibweise des ersten Vorkommens bleibt ("TypeScript" vor "typescript").
std::vector<std::string> unite(const std::vector<std::string>& a, const std::vector<std::string>& b) {
    std::set<std::string> seen;
    std::vector<std::string> out;
    for (const auto* source : {&a, &b})
        for (const std::string& value : *source) {
            const std::string key = normalize_name(value);
            if (!key.empty() && seen.insert(key).second) out.push_back(value);
        }
    return out;
}

// Sammelt Konflikte für EINEN bestehenden Eintrag.
struct ConflictSink {
    std::vector<Conflict>& conflicts;
    std::string id, label;

    // Das Herz des Musters. Übernimmt den neuen Wert nur, wo vorher nichts stand. Zwei verschiedene gefüllte
    // Werte sind ein Konflikt; der bestehende bleibt, bis ein Mensch entscheidet.
    // Achtung: ein leeres optional zählt als "leer". Ein Feld, in dem leer eine eigene Aussage ist (to leer heißt
    // "läuft noch"), wird deshalb von einem Enddatum aus dem Import gefüllt. Das ist hier gewollt.
    OptString merge_field(const std::string& field, const OptString& existing, const OptString& incoming) {
        const bool existing_empty = !existing || existing->empty();
        const bool incoming_empty = !incoming || incoming->empty();
        if (existing_empty) return incoming_empty ? existing : incoming;
        if (incoming_empty || *existing == *incoming) return existing;
        conflicts.push_back({id, label, field, *existing, *incoming});
        return existing;
    }
};

template <typename T>
struct ListResult {
    std::vector<T> list;
    int added = 0, merged = 0;
};

// Allgemeiner Listen-Merge. Was "derselbe Eintrag" heißt und wie zwei Einträge verschmelzen, kommt als Funktion
// herein; der Ablauf (suchen, anhängen oder verschmelzen, zählen) ist für alle Arten gleich.
// "existing" kommt als Kopie herein (by value): der Bestand des Aufrufers bleibt unverändert.
template <typename T, typename Matches, typename Label, typename Merge>
ListResult<T> merge_list(std::vector<T> existing, const std::vector<T>& incoming, Matches matches, Label label,
                         Merge merge, std::vector<Conflict>& conflicts) {
    ListResult<T> result{std::move(existing)};
    std::set<std::string> used_ids;
    for (const T& e : result.list) used_ids.insert(e.id);
    int next_id = 1;
    for (const T& candidate : incoming) {
        const auto it = std::find_if(result.list.begin(), result.list.end(), [&](const T& e) { return matches(e, candidate); });
        if (it == result.list.end()) {
            T entry = candidate;
            // Zwei Einträge mit derselben ID: beim nächsten Zugriff über die ID wäre einer still verschwunden.
            while (used_ids.contains(entry.id)) entry.id = candidate.id + "-" + std::to_string(next_id++);
            used_ids.insert(entry.id);
            result.list.push_back(std::move(entry));
            ++result.added;
        } else {
            ConflictSink sink{conflicts, it->id, label(*it)};
            *it = merge(*it, candidate, sink);
            ++result.merged;
        }
    }
    return result;
}

// ---- Anwendung auf zwei Arten von Einträgen ----
struct Experience {
    std::string id, company, from;
    OptString to;  // leer = läuft noch
    std::string position;
    std::vector<std::string> technologies;
    OptString confirmed_at;  // vom Menschen bestätigt?
    bool operator==(const Experience&) const = default;
};

enum class Level { None, Basic, Good, Expert };  // aufsteigend, damit < und > als Rangvergleich taugen

struct Skill {
    std::string id, name;
    Level level = Level::None;
    bool operator==(const Skill&) const = default;
};

struct Profile {
    std::vector<Experience> experience;
    std::vector<Skill> skills;
    bool operator==(const Profile&) const = default;
};

struct MergeResult {
    Profile profile;
    std::vector<Conflict> conflicts;
    int experience_added, experience_merged, skills_added, skills_merged;
};

MergeResult merge_profile(const Profile& base, const Profile& incoming) {
    std::vector<Conflict> conflicts;
    auto experience = merge_list(
        base.experience, incoming.experience,
        // Name allein reicht nicht: wer zweimal bei derselben Firma war, hat zwei Einträge. Erst Name UND
        // überlappender Zeitraum heißt "dieselbe Station".
        [](const Experience& a, const Experience& b) {
            return normalize_name(a.company) == normalize_name(b.company) && periods_overlap(a.from, a.to, b.from, b.to);
        },
        [](const Experience& e) { return e.company + ", " + e.position; },
        [](const Experience& old, const Experience& neu, ConflictSink& sink) {
            Experience out = old;
            out.position = *sink.merge_field("position", old.position, neu.position);
            out.to = sink.merge_field("to", old.to, neu.to);
            out.technologies = unite(old.technologies, neu.technologies);
            if (!out.confirmed_at) out.confirmed_at = neu.confirmed_at;  // bestätigt schlägt unbestätigt
            return out;
        },
        conflicts);
    auto skills = merge_list(
        base.skills, incoming.skills,
        [](const Skill& a, const Skill& b) { return normalize_skill(a.name) == normalize_skill(b.name); },
        [](const Skill& s) { return s.name; },
        // Beim Niveau gewinnt das höhere OHNE Konflikt: zwei Belege für dieselbe Fähigkeit widersprechen sich
        // nicht. Welche Regel gilt, ist eine fachliche Entscheidung je Feld.
        [](const Skill& old, const Skill& neu, ConflictSink&) {
            Skill out = old;
            out.level = std::max(old.level, neu.level);
            return out;
        },
        conflicts);
    return {{std::move(experience.list), std::move(skills.list)}, std::move(conflicts),
            experience.added, experience.merged, skills.added, skills.merged};
}

int main() {
    assert(periods_overlap("2020", "2021", "2021-12", std::nullopt));    // "2021" endet im Dezember
    assert(!periods_overlap("2020", "2021-06", "2021-07", std::nullopt));

    const Profile base{
        {{"e1", "Acme GmbH", "2020", std::nullopt, "Developer", {"TypeScript"}, std::nullopt}},
        {{"s1", "JS", Level::Basic}},
    };
    const Profile snapshot = base;

    const MergeResult result = merge_profile(base, Profile{
        {
            // dieselbe Station, anders geschrieben: füllt "to", widerspricht bei "position", bringt eine Technologie mit
            {"x1", "ACME-GmbH", "2021-03", "2022-06", "Senior Developer", {"typescript", "Docker"}, "2026-01-01"},
            // gleiche Firma, aber Jahre früher: eigene Station. Ihre ID kollidiert mit der bestehenden.
            {"e1", "Acme GmbH", "2015", "2016", "Intern", {}, std::nullopt},
        },
        {{"x2", "JavaScript", Level::Expert}, {"x3", "Rust", Level::None}},
    });

    assert(base == snapshot);  // der alte Bestand ist unverändert
    assert(result.experience_added == 1 && result.experience_merged == 1);
    assert(result.skills_added == 1 && result.skills_merged == 1);

    const Experience& station = result.profile.experience[0];
    assert(station.to == "2022-06");          // Lücke gefüllt
    assert(station.position == "Developer");  // bestehender Wert bleibt ...
    assert((result.conflicts == std::vector<Conflict>{  // ... und der Widerspruch wird gemeldet
        {"e1", "Acme GmbH, Developer", "position", "Developer", "Senior Developer"}}));
    assert((station.technologies == std::vector<std::string>{"TypeScript", "Docker"}));
    assert(station.confirmed_at == "2026-01-01");

    const Experience& intern = result.profile.experience[1];
    assert(intern.position == "Intern" && intern.id != "e1");  // kollidierende ID wurde ersetzt
    assert(result.profile.skills[0].level == Level::Expert && result.profile.skills[1].name == "Rust");
    std::cout << "ok\n";
}

/*
 * Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen
 * Wozu:      Im Bestand liegen Datensätze doppelt, weil sich die Regel für die ID geändert hat oder weil
 *            dieselbe Sache zweimal eingesammelt wurde. Dieses Muster findet die Gruppen, entscheidet
 *            nachvollziehbar, welcher Datensatz bleibt, und räumt erst dann auf. Finden und Planen ändern nichts.
 * Ablauf:    1. find_duplicates: Schlüssel für jeden Datensatz NEU berechnen (nicht die gespeicherte ID nehmen),
 *               danach gruppieren. Datensätze mit zu wenig Angaben überspringen.
 *            2. plan_merge (reine Funktion): der neueste bleibt, übernimmt aber das älteste Erstdatum; alle anderen gehen.
 *            3. merge_groups: Plan ausführen. Abhängige Dateien (hier: ein Anhang je Datensatz) über übergebene
 *               Funktionen retten, dann den zusammengeführten Datensatz unter dem alten Datum SPEICHERN, erst danach
 *               die alten Stände löschen. Schlägt das Speichern fehl (Exception), ist noch nichts gelöscht.
 * Herkunft:  eigenes Projekt (privat): lib/duplicates.ts, test/duplicates.test.ts (TypeScript, hier nach C++ übertragen)
 * Braucht:   C++20 (geprüft mit g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra duplikate-finden-und-mergen.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo; Reihenfolge speichern-dann-löschen
 *            und Fehlerfall (save wirft) am 2026-11-25
 *
 * Einschränkung: key_of() normalisiert nur ASCII (std::tolower kennt keine Umlaute in UTF-8). Für echte Daten
 * die Schlüsselregel mit einer Unicode-Bibliothek (ICU) bauen; das Muster darum herum bleibt gleich.
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <functional>
#include <iostream>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

struct Item {
    std::string id;          // gespeicherte ID; kann aus einer älteren Fassung der Schlüsselregel stammen
    std::string title;
    std::string company;
    std::string first_seen;  // ISO-Zeitstempel; ISO-Strings sortieren als Text richtig
    std::string updated_at;
};

// Gruppen und Pläne halten Zeiger auf die Datensätze des Aufrufers, keine Kopien. "Derselbe Datensatz" heißt
// damit: dieselbe Adresse. Der Aufrufer darf seinen Container solange nicht verändern (ein vector, der wächst,
// verschiebt seine Elemente).
struct DuplicateGroup {
    std::string key;
    std::vector<const Item*> items;  // aufsteigend nach first_seen
};

struct MergePlan {
    const Item* keep = nullptr;
    std::string first_seen;
    std::vector<const Item*> remove;
};

static std::string norm(const std::string& s) {
    std::string out;
    bool pending_space = false;
    for (unsigned char ch : s) {  // unsigned char: std::isalnum mit negativem char ist undefiniertes Verhalten
        if (std::isalnum(ch) || ch >= 0x80) {  // Bytes >= 0x80 (UTF-8-Folgen) unverändert durchlassen
            if (pending_space && !out.empty()) out += ' ';
            pending_space = false;
            out += static_cast<char>(std::tolower(ch));
        } else {
            pending_space = true;
        }
    }
    return out;
}

// Aktuelle Schlüsselregel (bewusst simpel). '\x1f' als Feldgrenze kann in norm() nicht vorkommen.
std::string key_of(const Item& item) { return norm(item.title) + '\x1f' + norm(item.company); }

// Reine Leseoperation. Gruppiert nach key_of(item) statt item.id: Datensätze, die VOR einer Änderung der
// Schlüsselregel gespeichert wurden, tragen noch die alte ID und würden über die ID nie zusammenfinden.
std::vector<DuplicateGroup> find_duplicates(const std::vector<Item>& items) {
    std::map<std::string, std::vector<const Item*>> by_key;
    for (const Item& item : items) {
        // Fehlt ein Schlüsselfeld, trägt der Schlüssel zu wenig: zwei verschiedene "Entwickler" ohne Firma
        // würden verschmolzen. Ein Merge löscht Daten, ein übersehenes Duplikat nicht. Im Zweifel nicht mergen.
        if (norm(item.company).empty() || norm(item.title).empty()) continue;
        by_key[key_of(item)].push_back(&item);
    }
    std::vector<DuplicateGroup> groups;
    for (auto& [key, group] : by_key) {
        if (group.size() < 2) continue;
        // stable_sort: bei gleichem Datum bleibt die Eingabereihenfolge, das Ergebnis ist reproduzierbar.
        std::stable_sort(group.begin(), group.end(),
                         [](const Item* a, const Item* b) { return a->first_seen < b->first_seen; });
        groups.push_back({key, std::move(group)});
    }
    return groups;
}

// Rein funktional: entscheidet nur. So lässt sich der Plan anzeigen ("Probelauf") und ohne Dateisystem testen.
// Der neueste Datensatz bleibt (frischester Inhalt), das Erstdatum kommt vom ältesten.
MergePlan plan_merge(const DuplicateGroup& group) {
    MergePlan plan{group.items.back(), group.items.front()->first_seen, {}};
    // Zeigervergleich mit Absicht, kein Vergleich der id: wurde dieselbe Sache zweimal eingesammelt, tragen
    // beide Datensätze dieselbe id, und es bliebe nichts zum Löschen übrig.
    for (const Item* item : group.items)
        if (item != plan.keep) plan.remove.push_back(item);
    return plan;
}

// Alles, was nach außen wirkt, kommt als Funktion herein. Der Anhang liegt nicht im Datensatz, sondern als eigene
// Datei; wie man ihn findet und umhängt, weiß der Aufrufer. Damit läuft der Ablauf im Test gegen Attrappen.
struct MergeOps {
    std::function<void(const Item&)> save;
    std::function<void(const Item&)> remove;  // löscht genau diesen gespeicherten Stand
    std::function<std::optional<std::string>(const Item&)> find_attachment;
    std::function<void(const std::string& from, const Item& to)> carry_attachment;
    std::function<std::string()> now;         // Uhr injiziert, für Tests mit festem Datum
};

std::size_t merge_groups(const std::vector<DuplicateGroup>& groups, const MergeOps& ops) {
    for (const DuplicateGroup& group : groups) {
        const MergePlan plan = plan_merge(group);
        // Hat der behaltene Datensatz keinen Anhang, den des JÜNGSTEN entfernten übernehmen (remove ist aufsteigend
        // sortiert, darum rückwärts). Das muss VOR dem Löschen passieren.
        if (!ops.find_attachment(*plan.keep)) {
            for (auto it = plan.remove.rbegin(); it != plan.remove.rend(); ++it) {
                if (const auto found = ops.find_attachment(**it)) {
                    ops.carry_attachment(*found, *plan.keep);
                    break;
                }
            }
        }
        // ERST speichern, DANN löschen: wirft save (Platte voll, Absturz), sind alle alten Stände noch da. In der
        // umgekehrten Reihenfolge wäre bei einem Fehler der ganze Gruppenbestand weg.
        Item merged = *plan.keep;
        merged.first_seen = plan.first_seen;
        merged.updated_at = ops.now();
        ops.save(merged);
        // Alte Stände exakt löschen, NICHT "update": der Dateiname hängt vom Datum ab, ein geändertes first_seen
        // schriebe eine neue Datei und ließe die alte liegen. Ausnahme: gleiche id UND gleiches first_seen wie der
        // neue Stand = dieselbe Datei, die save schon überschrieben hat; löschen würde den neuen Datensatz entfernen.
        std::vector<const Item*> old(plan.remove);
        old.push_back(plan.keep);
        for (const Item* item : old) {
            if (item->id == merged.id && item->first_seen == merged.first_seen) continue;
            ops.remove(*item);
        }
    }
    return groups.size();
}

// ---- Demo ----
static Item make(std::string id, std::string title, std::string company, const std::string& day) {
    const std::string stamp = "2026-07-" + day + "T08:00:00Z";
    return {std::move(id), std::move(title), std::move(company), stamp, stamp};
}

int main() {
    // Der vector wird nach dem Befüllen nicht mehr verändert, die Zeiger in den Gruppen bleiben gültig.
    const std::vector<Item> items{
        make("new-rule-9", "JUNIOR DEVELOPER - m/w/d", "Test GmbH", "05"),  // [0] b: gleiche Stelle, andere ID
        make("x", "Senior Developer", "Test GmbH", "02"),                   // [1]
        make("old-rule-1", "Junior Developer (m/w/d)", "Test GmbH", "01"),  // [2] a: ID nach alter Regel
        make("y", "Developer", "", "01"),                                   // [3] ohne Firma
        make("new-rule-9", "Junior Developer (m/w/d)", "Test GmbH", "03"),  // [4] c: erneut eingesammelt, ID wie b
        make("z", "Developer", " ", "02"),                                  // [5] ohne Firma
    };
    const Item *b = &items[0], *a = &items[2], *c = &items[4];

    const auto groups = find_duplicates(items);
    assert(groups.size() == 1);  // die beiden ohne Firma bilden KEINE Gruppe
    assert((groups[0].items == std::vector<const Item*>{a, c, b}));  // aufsteigend nach first_seen

    const MergePlan plan = plan_merge(groups[0]);
    assert(plan.keep == b && plan.first_seen == a->first_seen);
    assert((plan.remove == std::vector<const Item*>{a, c}));  // c hat dieselbe id wie b und wird trotzdem entfernt

    // Attrappen: "Dateien" in einer map, Dateiname aus Datum + id wie im echten Speicher.
    std::map<std::string, Item> files;
    auto file_name = [](const Item& i) { return i.first_seen.substr(0, 10) + "_" + i.id + ".json"; };
    for (const Item& i : {items[0], items[1], items[2], items[4]}) files[file_name(i)] = i;
    const std::map<const Item*, std::string> notes{{a, "note-a.md"}, {c, "note-c.md"}};  // b hat keinen Anhang
    std::vector<std::string> carried;

    MergeOps ops;
    ops.save = [&](const Item& i) { files[file_name(i)] = i; };
    ops.remove = [&](const Item& i) { files.erase(file_name(i)); };
    ops.find_attachment = [&](const Item& i) -> std::optional<std::string> {
        const auto it = notes.find(&i);
        return it == notes.end() ? std::nullopt : std::optional(it->second);
    };
    ops.carry_attachment = [&](const std::string& from, const Item& to) { carried.push_back(from + " -> " + to.id); };
    ops.now = [] { return std::string("2026-08-01T00:00:00Z"); };

    assert(merge_groups(groups, ops) == 1);
    assert((carried == std::vector<std::string>{"note-c.md -> new-rule-9"}));  // vom jüngsten Zwilling mit Anhang
    assert(files.size() == 2 && files.contains("2026-07-02_x.json"));          // keine Leiche vom 05.
    const Item& kept = files.at("2026-07-01_new-rule-9.json");
    assert(kept.title == b->title && kept.first_seen == a->first_seen);        // Inhalt neu, Erstdatum alt
    assert(kept.updated_at == "2026-08-01T00:00:00Z");

    // Fehlerfall: save wirft (Platte voll). Nichts darf gelöscht sein, alle Datensätze bleiben da.
    std::map<std::string, Item> broken;
    for (const Item& i : {items[0], items[1], items[2], items[4]}) broken[file_name(i)] = i;
    const std::size_t before = broken.size();
    MergeOps failing = ops;
    failing.save = [](const Item&) { throw std::runtime_error("Platte voll"); };
    failing.remove = [&](const Item& i) { broken.erase(file_name(i)); };
    bool threw = false;
    try { merge_groups(groups, failing); } catch (const std::runtime_error&) { threw = true; }
    assert(threw && broken.size() == before);  // alle vier Dateien noch da

    // Gleicher Dateiname: der behaltene Stand hat schon das älteste Datum. Nichts darf versehentlich gelöscht werden.
    const std::vector<Item> twins{make("same", "Dev", "Co", "01"), make("same", "DEV", "Co", "01")};
    std::map<std::string, Item> same{{file_name(twins[0]), twins[0]}};
    MergeOps keep_ops = ops;
    keep_ops.save = [&](const Item& i) { same[file_name(i)] = i; };
    keep_ops.remove = [&](const Item& i) { same.erase(file_name(i)); };
    keep_ops.find_attachment = [](const Item&) { return std::optional<std::string>{}; };
    merge_groups(find_duplicates(twins), keep_ops);
    assert(same.size() == 1 && same.contains("2026-07-01_same.json"));
    std::cout << "ok\n";
}

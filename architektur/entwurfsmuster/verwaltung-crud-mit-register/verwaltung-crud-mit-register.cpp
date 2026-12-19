/*
 * Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen
 * Wozu:      Grundgerüst für "mehrere benannte Sammlungen von Dingen" (Standorte mit Personen,
 *            Projekte mit Aufgaben): oben ein Register nach Namen, darunter je eine Liste mit
 *            Anlegen, Suchen und Löschen. Die Bedienschicht (Konsole, HTTP) liegt darüber und
 *            enthält keine Regeln.
 * Ablauf:    1. Registry hält Directory-Objekte in einer std::map nach Name; add() legt nur an, wenn
 *               der Name frei ist, und meldet das als bool.
 *            2. Directory hält seine Personenliste privat; create() mit Vorgabeargument.
 *            3. Suche liefert einen Zeiger (nullptr = nicht gefunden), Löschen liefert, ob etwas entfernt wurde.
 *            4. Nach außen geht die Liste nur als const-Referenz.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/PM.java, PM_Appl.java;
 *            Bedienschicht: java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra verwaltung-crud-mit-register.cpp -o /tmp/registry && /tmp/registry
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./registry
 */
#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

struct Person {
    std::string first_name;
    std::string last_name;
    std::string city;
};

// trim + Kleinschreibung an EINER Stelle, für Schlüssel und Vergleiche.
// Nur ASCII: std::tolower kennt keine UTF-8-Umlaute ("Ö" bleibt "Ö"). Für echte Namen ICU nehmen.
static std::string norm(std::string_view text) {
    const auto begin = text.find_first_not_of(" \t");
    if (begin == std::string_view::npos) return {};
    std::string out(text.substr(begin, text.find_last_not_of(" \t") - begin + 1));
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

// Untere Ebene: eine benannte Sammlung.
class Directory {
public:
    explicit Directory(std::string name) : name_(std::move(name)) {}

    // Statt überladener Methoden (Java): Vorgabeargument.
    const Person& create(std::string first_name, std::string last_name, std::string city = "") {
        // emplace_back liefert seit C++17 eine Referenz auf das neue Element.
        // Fallstrick: diese Referenz wird ungültig, sobald der vector wächst (nächstes create).
        return persons_.emplace_back(Person{std::move(first_name), std::move(last_name), std::move(city)});
    }

    // Zeiger als "kann fehlen": nullptr = nicht gefunden, ein normales Ergebnis einer Suche.
    // (std::optional<Person> würde kopieren, std::optional<Person&> gibt es nicht.)
    // Gleicher Fallstrick wie oben: nicht über das nächste create()/remove() hinaus aufbewahren.
    const Person* find_by_last_name(std::string_view last_name) const {
        const std::string wanted = norm(last_name);
        const auto it = std::find_if(persons_.begin(), persons_.end(),
                                     [&](const Person& p) { return norm(p.last_name) == wanted; });
        return it == persons_.end() ? nullptr : &*it;
    }

    // Liefert, ob jemand entfernt wurde. Die ältere Fassung im Original verglich per contains() auf dem
    // ganzen Namen ("Li" löschte auch "Lindner") und druckte danach immer "Nicht im System".
    bool remove(std::string_view last_name) {
        const std::string wanted = norm(last_name);
        // std::erase_if (C++20) ersetzt das alte erase(remove_if(...)) und liefert die Anzahl.
        return std::erase_if(persons_, [&](const Person& p) { return norm(p.last_name) == wanted; }) > 0;
    }

    // const-Referenz: keine Kopie, und der Aufrufer kann die Liste nicht ändern.
    const std::vector<Person>& persons() const { return persons_; }
    const std::string& name() const { return name_; }

private:
    std::string name_;
    std::vector<Person> persons_;
};

// Obere Ebene: Register nach Namen.
class Registry {
public:
    // false statt Ausnahme: ein belegter Name ist eine erwartbare Antwort, kein Programmfehler.
    bool add(std::string_view name) {
        const std::string key = norm(name);
        if (key.empty()) return false;
        // try_emplace baut das Directory nur, wenn der Schlüssel frei ist; .second sagt, ob eingefügt wurde.
        return directories_.try_emplace(key, std::string(name)).second;
    }

    // Nicht directories_[key]: operator[] legt bei unbekanntem Schlüssel still einen Eintrag an.
    Directory* get(std::string_view name) {
        const auto it = directories_.find(norm(name));
        return it == directories_.end() ? nullptr : &it->second;
    }

private:
    // std::map: Zeiger auf Werte bleiben gültig, auch wenn weitere Einträge dazukommen
    // (bei unordered_map ebenfalls, bei einem vector nicht).
    std::map<std::string, Directory> directories_;
};

int main() {
    Registry registry;
    CHECK(registry.add("Wien"));
    CHECK(!registry.add("  wien "));  // gleicher Name, andere Schreibweise
    CHECK(!registry.add("  "));
    CHECK(registry.get("Graz") == nullptr);

    Directory* vienna = registry.get("WIEN");
    CHECK(vienna != nullptr);
    vienna->create("Ada", "Lovelace");
    vienna->create("Alan", "Turing", "Linz");
    vienna->create("Emil", "Lindner", "Wien");

    const Person* found = vienna->find_by_last_name(" turing ");
    CHECK(found != nullptr && found->first_name == "Alan");
    CHECK(vienna->find_by_last_name("Hopper") == nullptr);  // kein Fehler

    CHECK(!vienna->remove("Li"));  // Teilwort löscht nichts
    CHECK(vienna->remove("Lovelace") && !vienna->remove("Lovelace"));
    CHECK(vienna->persons().size() == 2);
    // So sähe die Bedienschicht aus: sie übersetzt nur Rückgabewerte in Meldungen.
    std::puts(vienna->remove("Hopper") ? "Geloescht." : "Nicht im System.");
    for (const Person& p : vienna->persons()) std::printf("%s %s\n", p.first_name.c_str(), p.last_name.c_str());
    std::puts("ok");
}

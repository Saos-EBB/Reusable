/*
 * Ein Schlüssel, viele Werte: unordered_map mit unordered_set als Wert
 *
 * Wozu:      Eine Map hält pro Schlüssel genau einen Wert. Gehören zu einem Schlüssel mehrere
 *            Werte ohne Doppelte (Autor -> seine Titel, Tag -> Artikel, Nutzer -> Rollen), nimmt
 *            man als Wert eine Menge.
 * Ablauf:    1. Einfügen: Menge zum Schlüssel holen oder neu anlegen, dann den Wert hineinlegen.
 *               insert() meldet selbst, ob der Wert neu war.
 *            2. Lesen: Werte zum Schlüssel liefern; für unbekannte Schlüssel eine leere Liste.
 *            3. Löschen: Wert aus der Menge nehmen; wird sie leer, den Schlüssel mit entfernen.
 *            4. Rückwärtssuche (Wert -> Schlüssel): entweder alle Schlüssel durchgehen (langsam)
 *               oder eine zweite Map in Gegenrichtung mitführen (schnell).
 * Herkunft:  java-learning: first-steps-in-java/src/BibFixed.java (Vorfassung Bibliothek.java), dort Java
 * Braucht:   nichts (g++ 13, C++20, nur Standardbibliothek)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o demo map-von-sets.cpp && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <iostream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace {

// Hinweis: std::unordered_multimap<string, string> sieht nach der fertigen Lösung aus, erlaubt
// aber dasselbe Paar mehrfach. Das "ohne Doppelte" leistet erst die Menge als Wert.
using Index = std::unordered_map<std::string, std::unordered_set<std::string>>;

class Library {
public:
    /** Liefert true, wenn der Titel für diesen Autor neu war. */
    bool add(const std::string& author, const std::string& title) {
        const std::string key = author_key(author);
        // operator[] legt für einen fehlenden Schlüssel von selbst eine leere Menge an. Zum
        // Einfügen ist das genau das Gewünschte. insert() liefert ein Paar, dessen .second
        // sagt, ob wirklich eingefügt wurde; ein contains() davor ist überflüssig.
        authors_by_title_[title].insert(key);
        return titles_by_author_[key].insert(title).second;
    }

    /** Für unbekannte Autoren eine leere Liste. Sortiert, weil unordered_set keine Reihenfolge hat. */
    std::vector<std::string> titles_of(const std::string& author) const {
        return sorted_values(titles_by_author_, author_key(author));
    }

    /** Rückwärtssuche über die zweite Map: ein Zugriff, egal wie viele Autoren es gibt. */
    std::vector<std::string> authors_of(const std::string& title) const {
        return sorted_values(authors_by_title_, title);
    }

    /**
     * Rückwärtssuche ohne zweite Map, wie im Original: jeden Autor fragen. Ein Schritt pro Autor.
     * Für seltene Abfragen und kleine Datenmengen reicht das und spart die Pflege der zweiten Map.
     */
    std::vector<std::string> authors_of_by_scan(const std::string& title) const {
        std::vector<std::string> authors;
        for (const auto& [author, titles] : titles_by_author_) {
            if (titles.contains(title)) authors.push_back(author);
        }
        std::sort(authors.begin(), authors.end());
        return authors;
    }

    bool remove(const std::string& author, const std::string& title) {
        const std::string key = author_key(author);
        if (!erase_value(titles_by_author_, key, title)) return false;
        erase_value(authors_by_title_, title, key);
        return true;
    }

    std::vector<std::string> authors() const {
        std::vector<std::string> names;
        for (const auto& entry : titles_by_author_) names.push_back(entry.first);
        std::sort(names.begin(), names.end());
        return names;
    }

private:
    // Eine Funktion für alle Zugriffe, damit die Vereinheitlichung nirgends vergessen wird.
    // toupper arbeitet byteweise und trifft nur ASCII; Umlaute in UTF-8 bleiben unverändert.
    static std::string author_key(std::string author) {
        std::transform(author.begin(), author.end(), author.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
        return author;
    }

    static std::vector<std::string> sorted_values(const Index& index, const std::string& key) {
        // FALLE: Zum LESEN niemals operator[] nehmen. index["TIPPFEHLER"] legt einen Eintrag mit
        // leerer Menge an, der danach in authors() auftaucht. Der Compiler hilft hier mit: In
        // einer const-Methode lässt sich operator[] gar nicht aufrufen. Also find().
        const auto position = index.find(key);
        if (position == index.end()) return {};
        std::vector<std::string> values(position->second.begin(), position->second.end());
        std::sort(values.begin(), values.end());
        return values;
    }

    static bool erase_value(Index& index, const std::string& key, const std::string& value) {
        const auto position = index.find(key);
        if (position == index.end() || position->second.erase(value) == 0) return false;
        // Leere Mengen mit entfernen. Sonst bleibt der Schlüssel stehen und taucht in authors()
        // weiter auf, obwohl nichts mehr dazugehört.
        if (position->second.empty()) index.erase(position);
        return true;
    }

    Index titles_by_author_;
    // Dieselbe Bauart in Gegenrichtung. Auch hier Mengen, weil ein Titel mehrere Autoren haben kann.
    Index authors_by_title_;
};

// Eigene Prüfung statt assert(): assert verschwindet, sobald mit -DNDEBUG gebaut wird.
void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

} // namespace

int main() {
    using List = std::vector<std::string>;
    Library library;
    check(library.add("Kafka", "Der Prozess"), "erster Titel eines neuen Autors");
    check(library.add("kafka", "Das Schloss"), "Schreibweise des Autors egal");
    check(!library.add("KAFKA", "Der Prozess"), "doppelter Titel wird abgelehnt");
    library.add("Orwell", "1984");
    library.add("Autorin A", "Gemeinsames Werk");
    library.add("Autor B", "Gemeinsames Werk");

    check(library.titles_of("Kafka") == List{"Das Schloss", "Der Prozess"}, "zwei Titel, kein Doppelter");
    check(library.titles_of("Unbekannt").empty(), "unbekannter Autor: leere Liste");
    check(library.authors_of("1984") == List{"ORWELL"}, "Rückwärtssuche über zweite Map");
    check(library.authors_of("Gemeinsames Werk") == List{"AUTOR B", "AUTORIN A"}, "ein Titel, zwei Autoren");
    for (const char* title : {"1984", "Gemeinsames Werk", "Gibt es nicht"}) {
        check(library.authors_of(title) == library.authors_of_by_scan(title), "beide Rückwärtssuchen gleich");
    }

    check(library.remove("Orwell", "1984"), "löschen");
    check(!library.remove("Orwell", "1984"), "zweimal löschen geht nicht");
    const List authors = library.authors();
    check(std::find(authors.begin(), authors.end(), "ORWELL") == authors.end(), "Autor ohne Titel verschwindet");
    check(library.authors_of("1984").empty(), "Gegenrichtung ist mit aufgeräumt");
    std::cout << "ok\n";
}

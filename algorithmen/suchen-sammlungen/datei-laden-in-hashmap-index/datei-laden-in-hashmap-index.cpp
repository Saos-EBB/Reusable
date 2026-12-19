/*
 * Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen
 *
 * Wozu:      Stammdaten (Artikel, Figuren, Länder ...) liegen als Textdatei vor und werden im
 *            Programm ständig nachgeschlagen, mal über die Nummer, mal über den Namen. Einmal
 *            beim Start laden und in zwei Maps ablegen macht jeden Zugriff zu O(1), statt bei
 *            jeder Frage einen vector zu durchsuchen.
 * Ablauf:    1. Datei zeilenweise lesen, Leer- und Kommentarzeilen überspringen.
 *            2. Jede Zeile über eine Fabrikfunktion (Item::parse) in ein Objekt verwandeln.
 *            3. Das Objekt gehört der Map "nach Nummer"; die Map "nach Name" hält nur einen Zeiger
 *               darauf. So gibt es jeden Datensatz genau einmal.
 *            4. Nachschlagen über den passenden Schlüssel; "nicht gefunden" ist nullptr.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/PokemonData.java (Namenssuche: src/UI/Menu.java, pokeChoice), dort Java
 * Braucht:   nichts (g++ 13, C++20, nur Standardbibliothek)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o demo datei-laden-in-hashmap-index.cpp && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <charconv>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace {

std::string_view trim(std::string_view text) {
    const auto is_space = [](unsigned char c) { return std::isspace(c) != 0; };
    while (!text.empty() && is_space(text.front())) text.remove_prefix(1);
    while (!text.empty() && is_space(text.back())) text.remove_suffix(1);
    return text;
}

int parse_int(std::string_view text) {
    int value = 0;
    // from_chars statt stoi: stoi("12abc") liefert stillschweigend 12. Hier muss der ganze
    // Text verbraucht sein, sonst ist die Zeile kaputt.
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (error != std::errc{} || end != text.data() + text.size()) {
        throw std::invalid_argument("keine ganze Zahl: '" + std::string(text) + "'");
    }
    return value;
}

/** Ein Datensatz. Zeilenformat der Datei: id;name;stock */
struct Item {
    int id;
    std::string name;
    int stock;

    /** Fabrikfunktion: Nur hier steht, wie eine Zeile aufgebaut ist. */
    static Item parse(std::string_view line) {
        std::vector<std::string_view> parts;
        for (std::size_t start = 0;;) {
            const std::size_t end = line.find(';', start);
            parts.push_back(trim(line.substr(start, end - start)));
            if (end == std::string_view::npos) break;
            start = end + 1;
        }
        if (parts.size() != 3) {
            throw std::invalid_argument("erwartet 3 Felder, gefunden " + std::to_string(parts.size()));
        }
        return Item{parse_int(parts[0]), std::string(parts[1]), parse_int(parts[2])};
    }
};

// Der Schlüssel wird beim Eintragen UND beim Suchen durch dieselbe Funktion geschickt. Im Original
// stand der Name so in der Map, wie er in der Datei stand, das Menü suchte aber kleingeschrieben.
// Achtung: tolower arbeitet byteweise und trifft nur ASCII. Umlaute in UTF-8 bleiben, wie sie sind
// ("ÄPFEL" und "äpfel" gelten als verschieden); wer das braucht, nimmt eine Bibliothek wie ICU.
std::string name_key(std::string_view name) {
    std::string key(trim(name));
    std::transform(key.begin(), key.end(), key.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return key;
}

class Catalog {
public:
    /**
     * Lädt in einen NEUEN Katalog und gibt ihn erst zurück, wenn alles gelesen ist. So sieht
     * niemand einen halb gefüllten Katalog, wenn Zeile 500 kaputt ist.
     * Wirft std::runtime_error bei Dateiproblemen, std::invalid_argument bei Inhaltsfehlern.
     */
    static Catalog load(const std::filesystem::path& path) {
        // ifstream schließt die Datei im Destruktor, also auch wenn unten eine Ausnahme fliegt.
        std::ifstream file(path);
        // Ein ifstream wirft nicht, wenn die Datei fehlt: Ohne diese Prüfung läse die Schleife
        // einfach null Zeilen und man bekäme einen leeren Katalog ohne jede Meldung.
        if (!file) throw std::runtime_error("Datei nicht lesbar: " + path.string());

        Catalog catalog;
        std::string line;
        int line_number = 0;
        // getline als Schleifenbedingung: endet sauber am Dateiende. "while (!file.eof())"
        // verarbeitet die letzte Zeile doppelt bzw. eine leere Zeile zu viel.
        while (std::getline(file, line)) {
            ++line_number;
            const std::string_view content = trim(line); // entfernt auch das \r aus Windows-Dateien
            if (content.empty() || content.front() == '#') continue;
            try {
                catalog.add(Item::parse(content));
            } catch (const std::invalid_argument& error) {
                throw std::invalid_argument(path.filename().string() + " Zeile " + std::to_string(line_number) + ": " + error.what());
            }
        }
        return catalog;
    }

    /** Erst beide Schlüssel prüfen, dann in beide Maps schreiben, sonst laufen sie auseinander. */
    void add(Item item) {
        std::string key = name_key(item.name);
        if (by_id_.contains(item.id)) throw std::invalid_argument("Nummer doppelt: " + std::to_string(item.id));
        if (by_name_.contains(key)) throw std::invalid_argument("Name doppelt: " + item.name);
        const int id = item.id;
        // emplace liefert den Iterator auf das Element IN der Map. Dessen Adresse merkt sich die
        // zweite Map. Die Adresse von "item" selbst wäre falsch: Das ist eine lokale Kopie.
        const auto position = by_id_.emplace(id, std::move(item)).first;
        by_name_.emplace(std::move(key), &position->second);
    }

    Item* find(int id) {
        const auto position = by_id_.find(id);
        return position == by_id_.end() ? nullptr : &position->second;
    }

    Item* find(std::string_view name) {
        // find() statt operator[]: by_name_[key] würde bei einem unbekannten Namen stillschweigend
        // einen Eintrag mit nullptr anlegen.
        const auto position = by_name_.find(name_key(name));
        return position == by_name_.end() ? nullptr : position->second;
    }

    std::size_t size() const { return by_id_.size(); }

    // Verschieben ist erlaubt (die Knoten wandern mit, die Zeiger bleiben gültig). Kopieren ist
    // verboten: In der Kopie würde by_name_ weiter auf die Elemente des Originals zeigen.
    Catalog() = default;
    Catalog(Catalog&&) = default;
    Catalog& operator=(Catalog&&) = default;
    Catalog(const Catalog&) = delete;
    Catalog& operator=(const Catalog&) = delete;

private:
    // Zeiger auf Elemente einer unordered_map bleiben gültig, auch wenn die Map wächst und neu
    // gehasht wird (nur Iteratoren werden dabei ungültig). Bei std::vector gilt das NICHT: Dort
    // ziehen die Elemente beim Wachsen um. Ungültig wird der Zeiger erst, wenn das Element
    // gelöscht wird; ein remove() müsste deshalb immer beide Maps anfassen.
    std::unordered_map<int, Item> by_id_;
    std::unordered_map<std::string, Item*> by_name_;
};

void write_file(const std::filesystem::path& path, std::string_view content) {
    std::ofstream(path, std::ios::binary) << content;
}

template <typename Exception>
std::string message_of_failed_load(const std::filesystem::path& path) {
    try {
        Catalog::load(path);
    } catch (const Exception& error) {
        return error.what();
    }
    return "";
}

} // namespace

int main() {
    const std::filesystem::path path = std::filesystem::temp_directory_path() / "items-demo.txt";
    write_file(path, "# id;name;stock\r\n1;Hammer;12\r\n2;Wasserwaage;3\n\n3;Zange;7\n");
    Catalog catalog = Catalog::load(path);

    // Eigene Prüfung statt assert(): assert verschwindet, sobald mit -DNDEBUG gebaut wird.
    const auto check = [](bool condition, const char* what) {
        if (!condition) {
            std::cerr << "FEHLER: " << what << '\n';
            std::exit(1);
        }
    };

    check(catalog.size() == 3, "drei Datensätze");
    check(catalog.find(2)->name == "Wasserwaage", "Suche nach Nummer");
    check(catalog.find("  ZANGE ")->id == 3, "Suche nach Name, Schreibweise egal");
    check(catalog.find(99) == nullptr && catalog.find("Saege") == nullptr, "unbekannt ist nullptr");

    // Beide Wege führen zum selben Objekt, nicht zu zwei Kopien.
    Item* via_id = catalog.find(1);
    Item* via_name = catalog.find("hammer");
    check(via_id == via_name, "dasselbe Objekt");
    via_id->stock -= 2;
    check(via_name->stock == 10, "Änderung über beide Wege sichtbar");

    write_file(path, "1;Hammer;12\n2;Zange\n");
    check(message_of_failed_load<std::invalid_argument>(path).find("Zeile 2") != std::string::npos, "Zeilennummer im Fehler");
    write_file(path, "1;Hammer;12\n2;hammer;5\n");
    check(message_of_failed_load<std::invalid_argument>(path).find("Name doppelt") != std::string::npos, "doppelter Name");

    std::filesystem::remove(path);
    check(!message_of_failed_load<std::runtime_error>(path).empty(), "fehlende Datei wird gemeldet");
    std::cout << "ok\n";
}

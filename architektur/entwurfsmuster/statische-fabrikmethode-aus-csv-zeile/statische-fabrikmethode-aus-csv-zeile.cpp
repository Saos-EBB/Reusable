/*
 * Objekt aus einer Textzeile bauen (statische Fabrikmethode)
 * Wozu:      Datensätze liegen als Textzeilen vor ("7;Squirtle;Water;44;48"). Das Wissen über das
 *            Format (Trennzeichen, Spaltenreihenfolge, Umwandlung) soll in der Modellklasse stehen;
 *            wer die Datei liest, reicht nur Zeile für Zeile durch.
 * Ablauf:    1. Statische Methode Monster::parse(line) zerlegt die Zeile am Trennzeichen.
 *            2. Spaltenzahl prüfen, jedes Feld trimmen und umwandeln.
 *            3. Den privaten Konstruktor aufrufen; abgeleitete Werte (hp_max) setzt der Konstruktor.
 *            4. Fehler als eigene Ausnahme mit der fehlerhaften Zeile melden.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Pokemon.java, src/Persistierung/Attack.java (dort read(csvLine))
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra statische-fabrikmethode-aus-csv-zeile.cpp -o /tmp/monster && /tmp/monster
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./monster
 */
#include <charconv>
#include <cstdio>
#include <cstdlib>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

struct LineFormatError : std::runtime_error {
    using std::runtime_error::runtime_error;
};

class Monster {
public:
    // Das Format ist "CSV" mit Semikolon (so exportiert es ein deutsches Excel).
    static constexpr char SEPARATOR = ';';
    static constexpr std::size_t COLUMNS = 5;

    // Für eine Zeile aus der Datei: "id;name;type;hp;attack".
    // Gibt per Wert zurück: dank Copy Elision/Move kostet das keine Kopie.
    static Monster parse(std::string_view line) {
        const auto fields = split(line);
        // Das Original prüfte die Spaltenzahl nicht. In C++ wäre fields[4] bei einer kurzen Zeile
        // undefiniertes Verhalten, nicht einmal eine Ausnahme.
        if (fields.size() != COLUMNS) {
            throw LineFormatError("Erwartet " + std::to_string(COLUMNS) + " Spalten, gefunden " +
                                  std::to_string(fields.size()) + ": '" + std::string(line) + "'");
        }
        return Monster(to_int(fields[0], line), std::string(fields[1]), std::string(fields[2]),
                       to_int(fields[3], line), to_int(fields[4], line));
    }

    // Für Code, der die Werte schon hat (Tests).
    static Monster of(int id, std::string name, std::string type, int hp, int attack) {
        return Monster(id, std::move(name), std::move(type), hp, attack);
    }

    int id() const { return id_; }
    const std::string& name() const { return name_; }
    int hp() const { return hp_; }
    int hp_max() const { return hp_max_; }
    void damage(int amount) { hp_ = amount >= hp_ ? 0 : hp_ - amount; }

private:
    // Privat: Objekte entstehen nur über die Fabrikmethoden (sprechender Name, Platz für Fehlerbehandlung).
    Monster(int id, std::string name, std::string type, int hp, int attack)
        : id_(id), name_(std::move(name)), type_(std::move(type)), hp_(hp), hp_max_(hp), attack_(attack) {}

    static std::string_view trim(std::string_view s) {
        const auto begin = s.find_first_not_of(" \t\r");  // \r: Zeilen aus Windows-Dateien enden auf \r\n
        if (begin == std::string_view::npos) return {};
        return s.substr(begin, s.find_last_not_of(" \t\r") - begin + 1);
    }

    static std::vector<std::string_view> split(std::string_view line) {
        std::vector<std::string_view> fields;
        std::size_t start = 0;
        while (true) {
            const auto pos = line.find(SEPARATOR, start);
            fields.push_back(trim(line.substr(start, pos - start)));
            if (pos == std::string_view::npos) break;  // letztes Feld, auch wenn es leer ist
            start = pos + 1;
        }
        return fields;
    }

    static int to_int(std::string_view field, std::string_view line) {
        int value = 0;
        // from_chars statt std::stoi: keine Ausnahme, keine Locale, und am Rückgabewert sieht man,
        // ob das GANZE Feld eine Zahl war ("44abc" liest stoi klaglos als 44).
        const auto [end, error] = std::from_chars(field.data(), field.data() + field.size(), value);
        if (error != std::errc{} || end != field.data() + field.size()) {
            throw LineFormatError("Keine ganze Zahl '" + std::string(field) + "' in Zeile: '" + std::string(line) + "'");
        }
        return value;
    }

    int id_;
    std::string name_;
    std::string type_;
    int hp_;
    int hp_max_;  // abgeleitet: steht nicht in der Datei
    int attack_;
};

static bool fails(std::string_view line) {
    try { Monster::parse(line); } catch (const LineFormatError&) { return true; }
    return false;
}

int main() {
    // Der Aufrufer weiß nichts über Spalten: Kopfzeile überspringen, Rest durchreichen.
    // Echte Datei: std::ifstream statt std::istringstream.
    std::istringstream file("id;name;type;hp;attack\n7; Squirtle ;Water; 44 ;48\r\n4;Charmander;Fire;39;52\n");
    std::vector<Monster> monsters;
    std::string line;
    std::getline(file, line);  // Kopfzeile
    while (std::getline(file, line)) {
        if (!line.empty()) monsters.push_back(Monster::parse(line));
    }

    CHECK(monsters.size() == 2 && monsters[0].id() == 7);
    CHECK(monsters[0].name() == "Squirtle" && monsters[0].hp() == 44);  // getrimmt und umgewandelt
    monsters[0].damage(10);
    CHECK(monsters[0].hp() == 34 && monsters[0].hp_max() == 44);       // hp_max im Konstruktor abgeleitet
    CHECK(fails("7;Squirtle;Water"));
    CHECK(fails("7;Squirtle;Water;44;48;extra"));
    CHECK(fails("7;Squirtle;Water;viel;48"));
    CHECK(fails("7;Squirtle;Water;44;"));
    CHECK(fails("7;Squirtle;Water;44abc;48"));
    CHECK(Monster::of(1, "A", "B", 5, 6).hp_max() == 5);
    std::puts("ok");
}

/*
 * Konstruktoren verketten und Eingaben im Setter prüfen
 * Wozu:      Eine Klasse soll sich auf mehrere Arten erzeugen lassen (nur Name, Name + Geschlecht, alles),
 *            ohne dass die Prüfung der Eingaben mehrfach dasteht oder umgangen werden kann.
 * Ablauf:    1. Kurze Konstruktoren delegieren in der Initialisierungsliste an den Hauptkonstruktor
 *               (delegating constructor, seit C++11) und füllen Vorgabewerte ein.
 *            2. Nur der Hauptkonstruktor enthält Logik.
 *            3. Er und die Setter benutzen dieselbe Prüfroutine (trimmen, Zeichen prüfen, eigene Ausnahme).
 *            4. Optionale Angaben: Vorgabewert (Gender::Other) bzw. std::optional statt Zeiger/Sentinel.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/Person.java, Address.java, Gender.java
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra konstruktor-verkettung-und-pruefende-setter.cpp -o /tmp/person && /tmp/person
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./person
 */
#include <cstdio>
#include <cstdlib>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

enum class Gender { Man, Woman, Other };

struct InvalidPersonName : std::invalid_argument {
    using std::invalid_argument::invalid_argument;
};

class Person {
public:
    // Delegation: steht ein anderer Konstruktor in der Initialisierungsliste, darf dort NICHTS
    // weiter stehen. Die kurzen Konstruktoren enthalten also zwangsläufig nur Vorgabewerte.
    Person(std::string_view first, std::string_view last) : Person(first, last, Gender::Other, std::nullopt) {}

    Person(std::string_view first, std::string_view last, Gender gender) : Person(first, last, gender, std::nullopt) {}

    Person(std::string_view first, std::string_view last, Gender gender, std::optional<int> birth_year)
        // Wirft valid_name hier, entsteht das Objekt gar nicht: es gibt nie eine halb gültige Person.
        : first_name_(valid_name(first, "Vorname")),
          last_name_(valid_name(last, "Nachname")),
          gender_(gender),
          birth_year_(birth_year) {}

    // Dieselbe Routine wie im Konstruktor. Erst prüfen, dann zuweisen: wirft die Prüfung,
    // bleibt der alte Wert stehen (starke Ausnahmegarantie).
    void set_first_name(std::string_view value) { first_name_ = valid_name(value, "Vorname"); }
    void set_last_name(std::string_view value) { last_name_ = valid_name(value, "Nachname"); }

    std::string name() const { return first_name_ + " " + last_name_; }
    Gender gender() const { return gender_; }
    std::optional<int> birth_year() const { return birth_year_; }

private:
    // static: braucht kein Objekt und kann deshalb schon in der Initialisierungsliste laufen.
    // (Virtuelle Methoden im Konstruktor aufzurufen wäre die Falle: dort ist die abgeleitete
    // Klasse noch nicht aufgebaut, es liefe die Basisfassung.)
    static std::string valid_name(std::string_view raw, const char* label) {
        const auto begin = raw.find_first_not_of(" \t");
        if (begin == std::string_view::npos) throw InvalidPersonName(std::string(label) + " ist leer");
        const auto end = raw.find_last_not_of(" \t");
        std::string name(raw.substr(begin, end - begin + 1));  // erst trimmen, dann prüfen

        // Das Original (Regex ^[a-zA-Z ÄäÖöÜüß]+$) wies "Anna-Lena" und "René" ab. std::regex kann
        // kein Unicode; deshalb hier schlicht: ASCII-Ziffern und -Sonderzeichen sind verboten,
        // Trenner (Leerzeichen, ', -) nur zwischen Buchstaben. Bytes >= 0x80 sind UTF-8-Teile von
        // Umlauten/Akzenten und gehen durch. Für strenge Unicode-Prüfung: ICU.
        bool previous_was_letter = false;
        for (unsigned char c : name) {
            const bool letter = c >= 0x80 || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
            const bool separator = c == ' ' || c == '\'' || c == '-';
            if (!letter && !(separator && previous_was_letter))
                throw InvalidPersonName(std::string("Ungueltiger ") + label + ": '" + name + "'");
            previous_was_letter = letter;
        }
        if (!previous_was_letter) throw InvalidPersonName(std::string(label) + " endet mit Trenner");
        return name;
    }

    std::string first_name_;
    std::string last_name_;
    Gender gender_;
    std::optional<int> birth_year_;
};

template <typename F>
static bool rejects(F&& f) {
    try { f(); } catch (const InvalidPersonName&) { return true; }
    return false;
}

int main() {
    Person minimal("  Anna-Lena ", "Müller");
    CHECK(minimal.name() == "Anna-Lena Müller");   // getrimmt, Bindestrich und Umlaut erlaubt
    CHECK(minimal.gender() == Gender::Other);      // Vorgabewert aus dem kurzen Konstruktor
    CHECK(!minimal.birth_year().has_value());

    Person full("René", "O'Neil", Gender::Man, 1990);
    CHECK(full.birth_year() == 1990);

    CHECK(rejects([] { Person("R2D2", "Müller"); }));  // auch der kurze Konstruktor prüft
    CHECK(rejects([] { Person("   ", "Müller"); }));
    CHECK(rejects([&] { minimal.set_last_name("-Meier"); }));
    CHECK(rejects([&] { minimal.set_last_name("Meier-"); }));
    CHECK(minimal.name() == "Anna-Lena Müller");   // nach abgelehntem Setter unverändert
    std::printf("%s\n%s\nok\n", minimal.name().c_str(), full.name().c_str());
}

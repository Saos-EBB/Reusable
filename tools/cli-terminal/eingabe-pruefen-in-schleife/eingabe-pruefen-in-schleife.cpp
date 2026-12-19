/*
Konsoleneingabe so lange wiederholen, bis sie gültig ist

Wozu:      Ein Konsolenprogramm soll bei Tippfehlern nicht abstürzen und nicht mit halb gültigen Werten
           weiterarbeiten. Kleine Lesefunktionen je Eingabeart fragen so lange nach, bis der Wert passt;
           der restliche Code bekommt nur fertige Werte (int, year_month_day, bool).
Ablauf:    1. Eine allgemeine Schleife `ask(frage, pruefer)`: ganze Zeile mit std::getline lesen, trimmen,
              Prüfer aufrufen.
           2. Der Prüfer liefert `Parsed<T>`: entweder den Wert oder einen Fehlertext.
           3. Fehlertext -> ausgeben und erneut fragen. Wert -> zurückgeben.
           4. Je Eingabeart eine kurze Funktion, die nur ihren Prüfer übergibt.
           5. Eingabeende (getline scheitert) -> Ausnahme statt Endlosschleife.
Herkunft:  eigenes Projekt (privat): src/UI/Menu.java; java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
           (aus Java übertragen)
Braucht:   C++20 (std::chrono-Kalender, std::from_chars); geprüft mit g++ 13
Starten:   g++ -std=c++20 -Wall -Wextra eingabe-pruefen-in-schleife.cpp -o eingabe && ./eingabe
           ./eingabe --interaktiv   (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (ohne Warnungen, Selbsttest mit vorgegebenen Eingaben)

Fallstricke:
- Der Klassiker: `std::cin >> zahl` mit "abc" setzt den Strom in den Fehlerzustand und lässt "abc" im
  Puffer. Jede weitere Leseoperation scheitert sofort -> Endlosschleife. Man müsste clear() und ignore()
  aufrufen. Einfacher: IMMER ganze Zeilen mit std::getline lesen und den Text selbst umwandeln.
- `>>` und getline nicht mischen: `>>` lässt das Zeilenende stehen, das nächste getline liefert "".
- std::from_chars statt std::stoi: wirft nicht, kennt keine Locale, und man sieht am Rückgabezeiger, ob
  der GANZE Text eine Zahl war ("7abc" wird von stoi als 7 angenommen).
- std::regex_match prüft den ganzen Text, std::regex_search nur irgendwo.
- std::regex arbeitet auf Bytes: in UTF-8 ist "ü" zwei Bytes, `[a-zäöü]` funktioniert nicht. Für Namen
  deshalb unten eine Byte-Schleife: ASCII-Buchstaben, ein paar Trennzeichen, und alle Bytes >= 0x80
  (Teile von UTF-8-Zeichen) sind erlaubt. Für echte Unicode-Prüfung braucht es eine Bibliothek (ICU).
- Datum: `year_month_day::ok()` kennt Monatslängen und Schaltjahre; die Regex prüft nur die Form.
- std::isdigit & Co. mit `unsigned char` aufrufen, sonst undefiniertes Verhalten bei Bytes >= 0x80.
*/
#include <cassert>
#include <charconv>
#include <chrono>
#include <functional>
#include <iostream>
#include <optional>
#include <regex>
#include <sstream>
#include <stdexcept>
#include <string>

// Ergebnis eines Prüfers: Wert ODER Fehlertext. (Ab C++23 gibt es dafür std::expected.)
template <typename T>
struct Parsed {
    std::optional<T> value;
    std::string error;
};
template <typename T> Parsed<T> ok(T value) { return {std::move(value), {}}; }
template <typename T> Parsed<T> fail(std::string error) { return {std::nullopt, std::move(error)}; }

static std::string trim(const std::string& s) {
    const auto first = s.find_first_not_of(" \t\r");
    if (first == std::string::npos) return "";
    return s.substr(first, s.find_last_not_of(" \t\r") - first + 1);
}

// Ein- und Ausgabestrom als Referenz: Tastatur im Programm, stringstream im Test.
class ConsoleInput {
public:
    ConsoleInput(std::istream& in, std::ostream& out) : in_(in), out_(out) {}

    // Die eine Schleife.
    template <typename T>
    T ask(const std::string& prompt, const std::function<Parsed<T>(const std::string&)>& parse) {
        for (;;) {
            out_ << prompt << ": " << std::flush;
            std::string line;
            if (!std::getline(in_, line))
                throw std::runtime_error("Eingabe beendet, bevor '" + prompt + "' beantwortet war");
            Parsed<T> result = parse(trim(line));
            if (result.value) return *result.value;
            out_ << "  Fehler: " << result.error << '\n';
        }
    }

    // Grenzen als Parameter statt einer kopierten Funktion pro Bereich.
    int readChoice(const std::string& prompt, int min, int max) {
        return ask<int>(prompt, [=](const std::string& text) {
            int n = 0;
            const char* end = text.data() + text.size();
            auto [ptr, ec] = std::from_chars(text.data(), end, n);
            if (text.empty() || ec != std::errc{} || ptr != end) return fail<int>("bitte eine Zahl eingeben");
            if (n < min || n > max) return fail<int>("nur " + std::to_string(min) + " bis " + std::to_string(max));
            return ok(n);
        });
    }

    std::string readName(const std::string& prompt) {
        return ask<std::string>(prompt, [](const std::string& text) {
            bool valid = text.size() >= 2 && text.size() <= 60;   // Bytes, nicht Zeichen
            for (unsigned char c : text) {
                const bool letter = std::isalpha(c) || c >= 0x80;
                if (!letter && c != ' ' && c != '-' && c != '\'') valid = false;
            }
            return valid ? ok(text) : fail<std::string>("nur Buchstaben, Leerzeichen, - und '");
        });
    }

    // Bleibt Text: eine PLZ "01234" darf ihre führende Null nicht verlieren.
    std::string readDigits(const std::string& prompt, int minLength, int maxLength) {
        const std::regex pattern("[0-9]{" + std::to_string(minLength) + "," + std::to_string(maxLength) + "}");
        return ask<std::string>(prompt, [=](const std::string& text) {
            return std::regex_match(text, pattern) ? ok(text) : fail<std::string>("nur Ziffern, falsche Länge");
        });
    }

    std::chrono::year_month_day readDate(const std::string& prompt) {
        using namespace std::chrono;
        return ask<year_month_day>(prompt, [](const std::string& text) {
            static const std::regex form(R"((\d{4})-(\d{2})-(\d{2}))");
            std::smatch m;
            if (!std::regex_match(text, m, form)) return fail<year_month_day>("Form JJJJ-MM-TT");
            const year_month_day date{year{std::stoi(m[1])}, month{static_cast<unsigned>(std::stoi(m[2]))},
                                      day{static_cast<unsigned>(std::stoi(m[3]))}};
            return date.ok() ? ok(date) : fail<year_month_day>("dieses Datum gibt es nicht");
        });
    }

    bool readYesNo(const std::string& prompt) {
        return ask<bool>(prompt, [](std::string text) {
            for (char& c : text) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
            if (text == "j" || text == "ja" || text == "y" || text == "true") return ok(true);
            if (text == "n" || text == "nein" || text == "no" || text == "false") return ok(false);
            return fail<bool>("nur j oder n");
        });
    }

private:
    std::istream& in_;
    std::ostream& out_;
};

int main(int argc, char** argv) {
    using namespace std::chrono;
    if (argc > 1 && std::string(argv[1]) == "--interaktiv") {
        ConsoleInput console(std::cin, std::cout);
        try {
            const int choice = console.readChoice("Wahl (1-3)", 1, 3);
            const std::string name = console.readName("Name");
            std::cout << choice << " / " << name << '\n';
        } catch (const std::runtime_error& e) {
            std::cerr << '\n' << e.what() << '\n';
            return 1;
        }
        return 0;
    }

    // Selbsttest: jede Frage bekommt erst falsche, dann eine richtige Antwort.
    std::istringstream script(
        "abc\n7\n7abc\n2\nR2D2\n  Zoë Müller-Lüdenscheidt  \n12a\n01234\n"
        "2024-2-3\n2024-02-30\n2024-02-29\nvielleicht\nJ\n");
    ConsoleInput console(script, std::cout);
    assert(console.readChoice("Wahl (1-3)", 1, 3) == 2);
    assert(console.readName("Name") == "Zoë Müller-Lüdenscheidt");
    assert(console.readDigits("PLZ", 4, 5) == "01234");
    assert(console.readDate("Geburtstag (JJJJ-MM-TT)") == year_month_day(year{2024}, month{2}, day{29}));
    assert(console.readYesNo("Regeln bekannt (j/n)"));
    bool ended = false;
    try {
        console.readChoice("Wahl (1-3)", 1, 3);
    } catch (const std::runtime_error&) {
        ended = true;   // Eingabeende erkannt statt endlos zu fragen
    }
    assert(ended);
    std::cout << "\nDemo ok\n";
    return ended ? 0 : 1;
}

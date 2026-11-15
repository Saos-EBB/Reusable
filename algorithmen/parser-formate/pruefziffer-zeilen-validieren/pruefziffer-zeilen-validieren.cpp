/*
 * Datensätze aus Textdatei lesen und per Prüfziffer aussortieren
 *
 * Wozu:      Eine Datei enthält pro Zeile einen Datensatz, dessen letzte Stelle eine Prüfziffer
 *            ist. Beschädigte oder vertippte Zeilen sollen erkannt und getrennt gesammelt werden,
 *            bevor mit den gültigen gerechnet wird.
 *            Format hier: Seriennummer;z1;z2;z3;z4;z5;z6;Prüfziffer   (Lottoschein mit 6 Zahlen)
 * Ablauf:    1. Datei zeilenweise lesen (ifstream schließt sich am Blockende selbst).
 *            2. Je Zeile die Prüfsumme über alles vor der letzten Stelle bilden und vergleichen.
 *            3. Gültige Zeilen in Objekte umwandeln, ungültige mit Seriennummer merken.
 *            4. Gültige auswerten (hier: Anzahl Scheine mit 3, 4, 5, 6 Richtigen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (transferTxtToArray, validate, getTip), dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o validate pruefziffer-zeilen-validieren.cpp && ./validate
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <array>
#include <cassert>
#include <charconv>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

struct Ticket {
    std::string serial;
    std::array<int, 6> numbers{};
};

struct ReadResult {
    std::vector<Ticket> valid;
    std::vector<std::string> invalid_serials;
};

// Summe der ZEICHENCODES modulo 10, nicht der Ziffernwerte. Die Trennzeichen ';' (Code 59) zählen
// mit. Wer hier "c - '0'" rechnet, bekommt andere Ergebnisse als das Programm, das die Datei
// erzeugt hat. Beide Seiten müssen dieselbe Regel verwenden.
int check_digit(std::string_view payload) {
    int sum = 0;
    // unsigned char: char ist auf vielen Plattformen vorzeichenbehaftet, Bytes über 127 würden
    // sonst negativ addiert.
    for (unsigned char c : payload) sum += c;
    return sum % 10;
}

bool is_valid(std::string_view line) {
    if (line.size() < 2) return false;
    char last = line.back();
    // Nur bei der Prüfziffer selbst wird das Zeichen in seinen Ziffernwert umgerechnet.
    return last >= '0' && last <= '9' && check_digit(line.substr(0, line.size() - 1)) == last - '0';
}

std::vector<std::string_view> split(std::string_view text, char separator) {
    std::vector<std::string_view> fields;
    for (;;) {
        size_t pos = text.find(separator);
        fields.push_back(text.substr(0, pos));
        if (pos == std::string_view::npos) return fields;
        text.remove_prefix(pos + 1);
    }
}

// Eine Zeile kann eine passende Prüfziffer haben und trotzdem unbrauchbar sein.
std::optional<Ticket> to_ticket(const std::vector<std::string_view>& fields) {
    if (fields.size() != 8) return std::nullopt;
    Ticket ticket{std::string(fields[0]), {}};
    for (size_t i = 0; i < 6; ++i) {
        std::string_view f = fields[i + 1];
        // from_chars meldet Fehler über den Rückgabewert; std::stoi würde eine Ausnahme werfen
        // und "12abc" als 12 durchgehen lassen.
        auto [end, ec] = std::from_chars(f.data(), f.data() + f.size(), ticket.numbers[i]);
        if (ec != std::errc() || end != f.data() + f.size()) return std::nullopt;
    }
    return ticket;
}

ReadResult read_tickets(const std::filesystem::path& path) {
    ReadResult result;
    std::ifstream file(path); // RAII: wird beim Verlassen der Funktion geschlossen, auch bei Ausnahmen
    if (!file) throw std::runtime_error("Datei nicht lesbar: " + path.string());
    std::string line;
    // getline als Schleifenbedingung. "while (!file.eof())" würde die letzte Zeile doppelt verarbeiten.
    while (std::getline(file, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back(); // Datei mit Windows-Zeilenenden
        if (line.empty()) continue;
        // split statt fester Positionen (substr(0, 5)): die Seriennummer darf beliebig lang sein.
        auto fields = split(line, ';');
        auto ticket = is_valid(line) ? to_ticket(fields) : std::nullopt;
        // Zwei Listen füllen statt mit erase() aus einem vector zu löschen, über den gerade
        // iteriert wird (das macht Iteratoren ungültig).
        if (ticket) result.valid.push_back(std::move(*ticket));
        else result.invalid_serials.emplace_back(fields[0]);
    }
    return result;
}

// hits[n] = Anzahl Scheine mit genau n Richtigen.
std::array<int, 7> count_hits(const std::vector<Ticket>& tickets, const std::array<int, 6>& draw) {
    std::array<int, 7> hits{};
    for (const Ticket& ticket : tickets) {
        auto matches = std::ranges::count_if(ticket.numbers, [&](int n) {
            return std::ranges::find(draw, n) != draw.end();
        });
        ++hits[static_cast<size_t>(matches)];
    }
    return hits;
}

int main() {
    auto with_check_digit = [](const std::string& payload) {
        return payload + std::to_string(check_digit(payload));
    };
    int wrong = (check_digit("100003;6;7;11;27;37;41;") + 1) % 10;

    // Vorgerechnet: Summe der Zeichencodes von "1;" ist 49 + 59 = 108, also Prüfziffer 8.
    assert(check_digit("1;") == 8);

    auto path = std::filesystem::temp_directory_path() / "tickets-demo.txt";
    {
        std::ofstream out(path);
        out << with_check_digit("100001;1;3;13;14;18;44;") << "\n"         // 6 Richtige
            << with_check_digit("100002;1;3;13;20;30;40;") << "\r\n"       // 3 Richtige, Windows-Zeilenende
            << "100003;6;7;11;27;37;41;" << wrong << "\n"                  // falsche Prüfziffer
            << with_check_digit("100004;2;4;6;8;10;12;") << "\n"           // 0 Richtige
            << "\n"
            << with_check_digit("100005;1;3;13;14;") << "\n"               // Prüfziffer stimmt, Zahlen fehlen
            << with_check_digit("100006;1;3;13;14;18;45;") << "\n";        // 5 Richtige
    } // Block schließt die Datei, bevor sie gelesen wird

    ReadResult result = read_tickets(path);
    std::filesystem::remove(path);

    assert(result.valid.size() == 4);
    assert((result.invalid_serials == std::vector<std::string>{"100003", "100005"}));
    auto hits = count_hits(result.valid, {1, 3, 13, 14, 18, 44});
    assert(hits[0] == 1 && hits[3] == 1 && hits[5] == 1 && hits[6] == 1);

    std::cout << "gültig: " << result.valid.size() << ", ungültig: " << result.invalid_serials.size() << "\n"
              << "3er: " << hits[3] << ", 4er: " << hits[4] << ", 5er: " << hits[5] << ", 6er: " << hits[6] << "\nok\n";
}

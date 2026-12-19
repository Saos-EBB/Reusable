/*
 * Rasterspiel mit Feldcodes und Aufdecken im Umkreis
 *
 * Wozu:      Gerüst für Rasterspiele im Terminal (Minesweeper, Schiffe versenken, Brettspiele): ein 2D-Feld aus
 *            Zustandscodes, Eingaben wie "B7" prüfen und in Indizes umrechnen, einen Umkreis um ein Feld bearbeiten,
 *            ohne über den Rand zu greifen, und das Spielende über Zähler bestimmen.
 * Ablauf:    1. Feld füllen: jeder Wert ist ein Code (Mine, sicher mit Radius 0/1/2, aufgedeckt, aufgedeckte Mine).
 *            2. Eingabe lesen, auf Form und Grenzen prüfen, in (Zeile, Spalte) umrechnen.
 *            3. Der Code des gewählten Feldes bestimmt den Radius: 1×1, 3×3 oder 5×5 wird aufgedeckt. Mine = verloren.
 *            4. Im Umkreis jedes Feld innerhalb der Grenzen umsetzen und dabei zwei Zähler führen.
 *            5. Gewonnen, wenn alle sicheren Felder aufgedeckt oder alle Minen im Umkreis sichtbar geworden sind.
 *            Bewusst anders als echtes Minesweeper: keine Nachbarzahlen, kein rekursives Aufdecken.
 * Herkunft:  eigenes Projekt (privat): MineSweaper/MinesweaperV2.java (Java; hier nach C++ übertragen).
 *            Berichtigt gegenüber dem Original: Spaltengrenze gegen die Spaltenzahl statt gegen die Zeilenzahl;
 *            eine schon aufgedeckte Mine zählt als "schon aufgedeckt".
 * Braucht:   nichts (C++20). Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra rasterspiel-aufdecken-im-radius.cpp -o minefield && ./minefield
 *            ./minefield play    (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen), Demo und "play" mit eingespielten Eingaben
 */

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <iostream>
#include <optional>
#include <random>
#include <set>
#include <string>
#include <string_view>
#include <vector>

// Feldzustände mit Namen statt nackter Zahlen. `enum class`: keine stille Umwandlung nach int, kein Namenskonflikt.
enum class Cell { Mine, SafeSmall, SafeMedium, SafeLarge, Revealed, RevealedMine };
enum class Outcome { Continue, AlreadyRevealed, Exploded, Won };

struct Position {
    int row, col;
    bool operator==(const Position&) const = default;
};

class Minefield {
public:
    // Ein zusammenhängender vector statt vector<vector<Cell>>: Zugriff über row * cols + col.
    Minefield(int rows, int cols, std::vector<Cell> cells) : rows_(rows), cols_(cols), cells_(std::move(cells)) {
        hidden_mines_ = static_cast<int>(std::count(cells_.begin(), cells_.end(), Cell::Mine));
        safe_total_ = rows * cols - hidden_mines_;
    }

    // Festes Feld aus Ziffern '0'..'3' je Zelle (0 = Mine), für Tests.
    static Minefield parse(const std::vector<std::string_view>& lines) {
        std::vector<Cell> cells;
        for (auto line : lines) for (char ch : line) cells.push_back(static_cast<Cell>(ch - '0'));
        return {static_cast<int>(lines.size()), static_cast<int>(lines.front().size()), std::move(cells)};
    }

    static Minefield random(int rows, int cols) {
        std::mt19937 engine{std::random_device{}()};
        std::uniform_int_distribution<int> code(0, 3);          // ein Viertel Minen
        std::vector<Cell> cells(static_cast<std::size_t>(rows * cols));
        for (Cell& c : cells) c = static_cast<Cell>(code(engine));
        return {rows, cols, std::move(cells)};
    }

    // "B7" -> Zeile 1, Spalte 7. Leer bei falscher Form oder außerhalb des Feldes.
    // In C++ ist diese Prüfung keine Höflichkeit: ein Index außerhalb des vectors ist undefiniertes Verhalten,
    // kein sauberer Fehler wie in Java.
    std::optional<Position> parse_position(std::string_view input) const {
        std::string s;
        for (unsigned char ch : input) if (!std::isspace(ch)) s += static_cast<char>(std::toupper(ch));
        if (s.size() != 2) return std::nullopt;                 // eine Ziffer: reicht für bis zu 10 Spalten
        const int row = s[0] - 'A', col = s[1] - '0';
        if (row < 0 || row >= rows_ || col < 0 || col >= cols_) return std::nullopt;
        return Position{row, col};
    }

    Outcome pick(Position p) {
        int radius = 0;
        switch (at(p.row, p.col)) {
            case Cell::Mine: return Outcome::Exploded;
            case Cell::Revealed:
            case Cell::RevealedMine: return Outcome::AlreadyRevealed;
            case Cell::SafeSmall: radius = 0; break;
            case Cell::SafeMedium: radius = 1; break;
            case Cell::SafeLarge: radius = 2; break;
        }   // kein default: -Wall warnt dann, wenn ein neuer Enum-Wert hier vergessen wird

        // Umkreis: jede Schleife prüft ihre EIGENE Grenze (Zeilen gegen rows_, Spalten gegen cols_).
        // Mit int rechnen, nicht mit size_t: `row - radius` würde vorzeichenlos zu einer riesigen Zahl statt zu -1.
        for (int r = p.row - radius; r <= p.row + radius; r++) {
            if (r < 0 || r >= rows_) continue;
            for (int c = p.col - radius; c <= p.col + radius; c++) {
                if (c < 0 || c >= cols_) continue;
                Cell& here = at(r, c);
                if (here == Cell::Mine) { here = Cell::RevealedMine; hidden_mines_--; }
                else if (here != Cell::Revealed && here != Cell::RevealedMine) { here = Cell::Revealed; revealed_++; }
                // schon aufgedeckt: nicht doppelt zählen
            }
        }
        return revealed_ == safe_total_ || hidden_mines_ == 0 ? Outcome::Won : Outcome::Continue;
    }

    int revealed() const { return revealed_; }
    int safe_total() const { return safe_total_; }
    int hidden_mines() const { return hidden_mines_; }

    std::string render() const {
        std::string out = "  ";
        for (int c = 0; c < cols_; c++) out += ' ' + std::to_string(c) + ' ';
        out += '\n';
        for (int r = 0; r < rows_; r++) {
            out += static_cast<char>('A' + r);
            out += ' ';
            for (int c = 0; c < cols_; c++) {
                const Cell cell = cells_[index(r, c)];
                out += cell == Cell::Revealed ? "[ ]" : cell == Cell::RevealedMine ? "[*]" : "[?]";
            }
            out += '\n';
        }
        return out;
    }

private:
    std::size_t index(int row, int col) const { return static_cast<std::size_t>(row * cols_ + col); }
    Cell& at(int row, int col) { return cells_[index(row, col)]; }

    int rows_, cols_;
    std::vector<Cell> cells_;
    int hidden_mines_ = 0;   // Minen, die noch nicht sichtbar sind
    int safe_total_ = 0;     // sichere Felder insgesamt
    int revealed_ = 0;       // davon aufgedeckt
};

// ------------------------------------------------------------ Spiel im Terminal
static void play() {
    Minefield field = Minefield::random(10, 10);
    std::set<std::string> tried;                                // Menge statt Liste: Suche ohne Durchlaufen
    std::string input;
    // `std::cin >> input` als Schleifenbedingung: endet sauber, wenn die Eingabe zu ist (Strg+D).
    while (std::cout << field.render() << "Feld (z. B. B7)? " && std::cin >> input) {
        std::transform(input.begin(), input.end(), input.begin(), [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
        const auto position = field.parse_position(input);
        if (!position || !tried.insert(input).second) { std::cout << "Ungültig oder schon versucht.\n"; continue; }
        switch (field.pick(*position)) {
            case Outcome::Exploded: std::cout << "Mine. Verloren.\n"; return;
            case Outcome::Won: std::cout << field.render() << "Gewonnen!\n"; return;
            case Outcome::AlreadyRevealed: std::cout << "Schon aufgedeckt.\n"; break;
            case Outcome::Continue:
                std::cout << field.revealed() << "/" << field.safe_total() << " aufgedeckt, noch " << field.hidden_mines() << " Minen verborgen.\n";
                break;
        }
    }
    std::cout << "\n";
}

// ------------------------------------------------------------ Demo
// Eigenes Makro statt assert(): assert verschwindet mit -DNDEBUG, die Demo soll immer prüfen.
#define REQUIRE(cond) do { if (!(cond)) { std::cerr << "fehlgeschlagen: " #cond "\n"; std::exit(1); } } while (false)

int main(int argc, char** argv) {
    if (argc > 1 && std::string_view(argv[1]) == "play") { play(); return 0; }

    // 4 Zeilen × 6 Spalten, absichtlich nicht quadratisch. Minen (0) auf B1 und D0.
    Minefield f = Minefield::parse({"113111", "101111", "111112", "011111"});
    const auto pick = [&f](std::string_view text) { return f.pick(f.parse_position(text).value()); };
    REQUIRE(f.safe_total() == 22 && f.hidden_mines() == 2);

    REQUIRE((f.parse_position(" b3 ") == Position{1, 3}));
    for (std::string_view bad : {"E0", "A6", "A", "A10", "7B", ""}) REQUIRE(!f.parse_position(bad));

    REQUIRE(pick("A0") == Outcome::Continue && f.revealed() == 1);
    REQUIRE(pick("A0") == Outcome::AlreadyRevealed);

    // C5 hat Radius 1 und liegt am rechten Rand: Zeilen B-D, Spalten 4-5 = 6 Felder.
    // Mit der Spaltengrenze gegen die Zeilenzahl (4) wären die Spalten 4 und 5 nie aufgedeckt worden.
    REQUIRE(pick("C5") == Outcome::Continue && f.revealed() == 7);

    // A2 hat Radius 2 am oberen Rand: Zeilen A-C, Spalten 0-4 = 15 Felder, davon 1 Mine und 3 schon aufgedeckt.
    REQUIRE(pick("A2") == Outcome::Continue);
    REQUIRE(f.revealed() == 18 && f.hidden_mines() == 1);
    REQUIRE(pick("B1") == Outcome::AlreadyRevealed);            // sichtbare Mine ist kein neuer Zug
    REQUIRE(pick("D0") == Outcome::Exploded);

    REQUIRE(Minefield::parse({"31", "11"}).pick({0, 0}) == Outcome::Won);       // alle sicheren Felder aufgedeckt
    REQUIRE(Minefield::parse({"2011", "1111"}).pick({0, 0}) == Outcome::Won);   // alle Minen sichtbar

    std::cout << f.render() << "demo ok: Eingabeprüfung, Umkreis an den Rändern, Zähler und Spielende geprüft\n";
}

/*
Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen

Wozu:      Konsolenprogramme (Spielbrett, Statuskasten, Fehlermeldung) lesbarer machen, ohne Bibliothek:
           Farben sind nur besondere Zeichenfolgen im Text, Rahmen sind Unicode-Linienzeichen.
Ablauf:    1. Farbcodes als Konstanten; `paint(text, farbe)` hängt IMMER ein RESET an.
           2. Zuordnung Zahl -> Farbe per switch (z. B. Spielsteine 1-6).
           3. Sichtbare Länge = Text ohne ANSI-Codes, in Zeichen statt Bytes. Damit auffüllen (`pad_right`),
              nicht mit std::setw.
           4. Rahmen: Breite aus der längsten sichtbaren Zeile berechnen.
           5. Tabelle/Spielbrett: jede Zelle einfärben und auf feste sichtbare Breite bringen.
           6. Farben abschalten, wenn die Ausgabe kein Terminal ist oder NO_COLOR gesetzt ist.
Herkunft:  eigenes Projekt (privat): src/UI/Art.java; eigenes Projekt (privat): MasterMind/MasterMind.java (print, color);
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (printResult) – aus Java übertragen
Braucht:   C++20, g++ 13; POSIX für isatty (unter Windows: _isatty aus <io.h>)
Starten:   g++ -std=c++20 -Wall -Wextra ansi-farben-terminal-ausgabe.cpp -o ansi && ./ansi
Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (ohne Warnungen; in einer Pipe und mit FORCE_COLOR=1)

Fallstricke:
- Nach jeder Farbe RESET, sonst bleibt alles Folgende gefärbt, auch der Shell-Prompt danach.
- std::setw und std::string::size() zählen BYTES. Das trifft doppelt: Farbcodes zählen mit, und ein "─" oder "ä"
  ist in UTF-8 zwei bis drei Bytes lang. Darum zählt visible_length() nur UTF-8-Startbytes außerhalb der Codes.
- "\x1b[31m" + "ab" geht nicht (zwei char-Zeiger); mindestens ein Operand muss std::string sein.
- Vorsicht bei "\x1b" direkt vor Hex-Ziffern: "\x1babc" liest der Compiler als EIN (zu großes) Zeichen.
  Hier folgt immer "[", das ist unkritisch. Alternative: "\033".
- Bildschirm löschen: ESC[2J + ESC[H, nicht system("clear").
*/
#include <algorithm>
#include <cassert>
#include <cstdlib>
#include <iostream>
#include <set>
#include <string>
#include <string_view>
#include <vector>
#include <unistd.h>

namespace ansi {

constexpr std::string_view RESET = "\x1b[0m";
constexpr std::string_view BOLD = "\x1b[1m";
constexpr std::string_view RED = "\x1b[31m", GREEN = "\x1b[32m", YELLOW = "\x1b[33m";
constexpr std::string_view BLUE = "\x1b[34m", PURPLE = "\x1b[35m", CYAN = "\x1b[36m";
constexpr std::string_view CLEAR_SCREEN = "\x1b[2J\x1b[H";

// Rohstring-Literal R"(...)": mehrzeilig, ohne Escapes.
constexpr std::string_view BANNER = R"(╔═╗╔═╗╔╦╗╔═╗
║ ╦╠═╣║║║║╣
╚═╝╩ ╩╩ ╩╚═╝
)";

// Farben nur, wenn ein Mensch am Terminal sitzt. NO_COLOR: Konvention von no-color.org.
inline bool color_enabled = std::getenv("FORCE_COLOR") != nullptr
    || (isatty(STDOUT_FILENO) && std::getenv("NO_COLOR") == nullptr);

// 24-Bit-Schriftfarbe: ESC[38;2;R;G;Bm (48 statt 38 = Hintergrund).
std::string rgb(int r, int g, int b) {
    return "\x1b[38;2;" + std::to_string(r) + ";" + std::to_string(g) + ";" + std::to_string(b) + "m";
}

// Einzige Stelle, die Farbe anhängt, und damit die einzige, die RESET vergessen könnte.
std::string paint(std::string_view text, std::string_view color) {
    if (!color_enabled) return std::string(text);
    return std::string(color).append(text).append(RESET);
}

std::string_view color_of(int n) {
    switch (n) {
        case 1: return RED;
        case 2: return YELLOW;
        case 3: return GREEN;
        case 4: return BLUE;
        case 5: return PURPLE;
        case 6: return CYAN;
        default: return RESET;   // jeder Zweig kehrt zurück: kein break nötig, kein Durchfallen möglich
    }
}

// Zählt sichtbare Zeichen: ANSI-Folgen (ESC [ … m) überspringen, UTF-8-Folgebytes (10xxxxxx) nicht zählen.
std::size_t visible_length(std::string_view text) {
    std::size_t count = 0;
    for (std::size_t i = 0; i < text.size(); ++i) {
        if (text[i] == '\x1b' && i + 1 < text.size() && text[i + 1] == '[') {
            while (i < text.size() && text[i] != 'm') ++i;   // bis einschließlich 'm'
            continue;
        }
        if ((static_cast<unsigned char>(text[i]) & 0xC0) != 0x80) ++count;
    }
    return count;
}

std::string pad_right(std::string_view text, std::size_t width) {
    std::string out(text);
    const std::size_t len = visible_length(text);
    if (len < width) out.append(width - len, ' ');
    return out;
}

std::string repeat(std::string_view piece, std::size_t n) {   // std::string(n, c) kann nur einzelne Bytes
    std::string out;
    out.reserve(piece.size() * n);
    for (std::size_t i = 0; i < n; ++i) out += piece;
    return out;
}

// Rahmen um beliebig viele (auch gefärbte) Zeilen. Liefert Zeilen statt zu drucken: testbar.
std::vector<std::string> box(const std::vector<std::string>& lines) {
    std::size_t inner = 0;
    for (const auto& line : lines) inner = std::max(inner, visible_length(line));
    inner += 2;
    std::vector<std::string> out;
    out.push_back("┌" + repeat("─", inner) + "┐");
    for (const auto& line : lines) out.push_back("│ " + pad_right(line, inner - 2) + " │");
    out.push_back("└" + repeat("─", inner) + "┘");
    return out;
}

// Eine Brettzeile: jede Zelle 3 breit, Stein in seiner Farbe, 0 = leer.
std::string board_row(const std::vector<int>& cells, std::string_view note) {
    std::string row = "|";
    for (int c : cells) {
        row += ' ';
        row += c == 0 ? std::string(" ") : paint(std::to_string(c), color_of(c));
        row += " |";
    }
    return row + ' ' + pad_right(note, 6) + '|';
}

}  // namespace ansi

int main() {
    using namespace ansi;
    std::cout << paint(BANNER, rgb(205, 87, 255));

    const std::string separator = "+---+---+---+---+-------+";
    std::cout << separator << '\n' << board_row({1, 2, 3, 4}, paint("WON!", GREEN)) << '\n'
              << separator << '\n' << board_row({6, 5, 0, 0}, "##+") << '\n' << separator << '\n';
    for (const auto& line : box({"Ergebnis: " + paint("42.00", std::string(BOLD) + std::string(GREEN)),
                                 paint("Fehler: keine", RED)}))
        std::cout << line << '\n';

    // ---- Prüfungen ----
    const bool saved = color_enabled;
    color_enabled = true;
    const std::string red = paint("ab", RED);
    assert(red == "\x1b[31mab\x1b[0m");
    assert(red.size() == 11 && visible_length(red) == 2);
    assert(std::string("─").size() == 3 && visible_length("─ä") == 2);   // Bytes gegen Zeichen
    assert(visible_length(pad_right(red, 6)) == 6);
    assert(visible_length(board_row({1, 2, 3, 4}, paint("WON!", GREEN))) == separator.size());
    std::set<std::size_t> widths;
    for (const auto& line : box({paint("kurz", RED), "eine längere Zeile"})) widths.insert(visible_length(line));
    assert(widths.size() == 1);
    assert(rgb(1, 2, 3) == "\x1b[38;2;1;2;3m");
    color_enabled = false;
    assert(paint("ab", RED) == "ab");
    color_enabled = saved;
    std::cout << "Demo ok\n";
}

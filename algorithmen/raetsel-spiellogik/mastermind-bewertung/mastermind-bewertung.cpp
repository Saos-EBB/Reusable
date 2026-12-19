/*
 * MasterMind: schwarze und weiße Stifte korrekt zählen
 *
 * Wozu:      Einen Tipp gegen den Geheimcode bewerten: schwarz = richtige Zahl an richtiger Stelle,
 *            weiß = richtige Zahl an falscher Stelle. Knifflig sind doppelte Zahlen: jede Stelle
 *            des Codes darf nur einen Stift auslösen. Naives Zählen ("kommt die Zahl irgendwo im
 *            Code vor?") vergibt zu viele weiße Stifte.
 * Ablauf:    1. Auf Kopien von Tipp und Code arbeiten.
 *            2. Durchgang 1: alle exakten Treffer zählen und in beiden Kopien als verbraucht markieren.
 *            3. Durchgang 2: für jede übrige Tipp-Stelle die erste noch freie Code-Stelle mit
 *               derselben Zahl suchen, weiß zählen, Code-Stelle markieren, Suche abbrechen.
 * Herkunft:  eigenes Projekt (privat): MasterMind/MasterMind.java (evaluate), Beschreibung MasterMind/README_MasterMind.md, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o mastermind mastermind-bewertung.cpp && ./mastermind
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <array>
#include <cassert>
#include <iostream>
#include <optional>
#include <string_view>

constexpr size_t kLength = 4;
using Code = std::array<int, kLength>; // feste Länge: Tipp und Code können nie verschieden lang sein

struct Pins {
    int black = 0, white = 0;
    bool operator==(const Pins&) const = default;
};

// Markierungen für "verbraucht". Beide liegen außerhalb des Wertebereichs 1-6 und sind
// VERSCHIEDEN: wären sie gleich, würde in Durchgang 2 eine markierte Tipp-Stelle auf eine
// markierte Code-Stelle passen und einen weißen Stift zu viel ergeben.
constexpr int kUsedInGuess = 0;
constexpr int kUsedInSecret = 7;

// Parameter als Wert übergeben: das sind bereits die Kopien, auf denen markiert werden darf.
// Mit Referenzen (Code&) würde der Geheimcode des Aufrufers zerstört.
Pins evaluate(Code guess, Code secret) {
    Pins pins;
    // Durchgang 1 muss vollständig durchlaufen, bevor weiß gezählt wird. Sonst könnte eine
    // Tipp-Stelle eine Code-Stelle als "weiß" verbrauchen, die weiter hinten ein exakter Treffer
    // gewesen wäre.
    for (size_t i = 0; i < kLength; ++i) {
        if (guess[i] == secret[i]) {
            ++pins.black;
            guess[i] = kUsedInGuess;
            secret[i] = kUsedInSecret;
        }
    }
    for (int value : guess) {
        if (value == kUsedInGuess) continue;
        auto it = std::ranges::find(secret, value); // erste noch freie Code-Stelle mit dieser Zahl
        if (it != secret.end()) {
            ++pins.white;
            *it = kUsedInSecret; // eine Code-Stelle löst höchstens einen Stift aus
        }
    }
    return pins;
}

// Eingabe wie "1234" prüfen und in Zahlen umwandeln.
std::optional<Code> parse_code(std::string_view input) {
    if (input.size() != kLength) return std::nullopt;
    Code code{};
    for (size_t i = 0; i < kLength; ++i) {
        if (input[i] < '1' || input[i] > '6') return std::nullopt;
        code[i] = input[i] - '0'; // Zeichencode ('3' = 51) minus '0' (48) ergibt den Wert 3
    }
    return code;
}

int main() {
    auto check = [](std::string_view guess, std::string_view secret, Pins expected) {
        assert(evaluate(*parse_code(guess), *parse_code(secret)) == expected);
        (void)expected; // falls mit -DNDEBUG übersetzt wird
    };
    check("1234", "1234", {4, 0});
    check("4321", "1234", {0, 4});
    check("5555", "1234", {0, 0});
    // Die Doppel-Falle: der Code enthält nur EINE 1, also nur ein Stift (der schwarze).
    check("1111", "1234", {1, 0});
    // Tipp 1 2 1 1 gegen 1 1 2 2: Stelle 1 schwarz; die 2 und eine der übrigen Einsen weiß.
    check("1211", "1122", {1, 2});
    check("1166", "6611", {0, 4});
    // Die erste 2 darf die 2 im Code nicht als weiß verbrauchen: sie gehört dem exakten Treffer dahinter.
    check("2255", "1234", {1, 0});

    Code secret{1, 1, 2, 2};
    evaluate({1, 2, 1, 1}, secret);
    assert((secret == Code{1, 1, 2, 2})); // Code des Aufrufers unverändert
    assert(!parse_code("1237") && !parse_code("123"));
    std::cout << "ok\n";
}

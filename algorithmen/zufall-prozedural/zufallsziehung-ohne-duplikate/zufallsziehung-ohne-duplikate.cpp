/*
 * Zufallszahlen ohne Wiederholung ziehen
 *
 * Wozu:      Lottozahlen, Bingo-Karten, "zwei verschiedene Angriffe": Zufallswerte aus einem Bereich,
 *            von denen keiner doppelt vorkommen darf.
 * Ablauf:    Variante A, neu ziehen bis es passt (draw_unique):
 *            1. Zahl im Bereich würfeln.
 *            2. Steht sie schon in der Merkliste (std::unordered_set), verwerfen und noch einmal würfeln.
 *            3. Sonst übernehmen und merken, bis genug Zahlen beisammen sind.
 *            Variante B, mischen (draw_by_shuffle): alle Zahlen des Bereichs mischen, die ersten n nehmen.
 *            Darauf aufgebaut: Bingo-Karte (je Spalte ein eigener Zahlenbereich, Mitte frei) und
 *            "irgendein Index außer diesem" (index_except, ganz ohne Wiederholen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (createNumbers),
 *            first-steps-in-java/src/Bingo.java (createCard, verifyCard); eigenes Projekt (privat): src/Logik/GameEngine.java
 *            (rollIdxExcept); dort Java
 * Braucht:   nichts außer der Standardbibliothek (geprüft mit g++ 13, C++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra zufallsziehung-ohne-duplikate.cpp -o draw && ./draw
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 *
 * Fallstricke:
 * - Ein Generator mit festem Seed (std::mt19937 rng(0)) liefert immer dieselbe Ziehung. Gut für Tests,
 *   falsch im Betrieb: dort mit std::random_device{}() starten. Der Generator kommt deshalb als
 *   Parameter herein, und zwar per REFERENZ. Eine Kopie würde dieselben Zahlen noch einmal würfeln.
 * - rand() % n nicht verwenden: schlechte Zufallsqualität und nicht gleichverteilt.
 *   std::uniform_int_distribution nehmen (beide Grenzen inklusive).
 * - Mehr Zahlen verlangen als der Bereich hergibt, endet in einer Endlosschleife. Vorher prüfen.
 * - Die Merkliste als std::vector macht jede Prüfung O(n). unordered_set ist O(1), und insert()
 *   sagt gleich, ob die Zahl neu war.
 * - Variante A wird langsam, wenn fast der ganze Bereich gezogen wird. Dann Variante B nehmen.
 * - Dieselbe Seed-Zahl ergibt mit einer anderen Standardbibliothek andere Ziehungen (die Verteilungen
 *   sind nicht festgelegt). Die Demo prüft deshalb Eigenschaften, keine festen Zahlen.
 */

#include <algorithm>
#include <array>
#include <cstdlib>
#include <iostream>
#include <numeric>
#include <random>
#include <set>
#include <stdexcept>
#include <unordered_set>
#include <vector>

static void require_possible(int count, int span) {
    if (count < 0 || count > span) throw std::invalid_argument("so viele verschiedene Zahlen gibt der Bereich nicht her");
}

// Variante A: count verschiedene Zahlen aus min … max (beide inklusive), in der Reihenfolge der Ziehung.
std::vector<int> draw_unique(int count, int min, int max, std::mt19937& rng) {
    require_possible(count, max - min + 1);
    std::uniform_int_distribution<int> roll(min, max);
    std::unordered_set<int> seen;
    std::vector<int> numbers;
    numbers.reserve(static_cast<std::size_t>(count));
    while (static_cast<int>(numbers.size()) < count) {
        const int candidate = roll(rng);
        if (seen.insert(candidate).second) numbers.push_back(candidate); // .second ist false, wenn schon vorhanden
    }
    return numbers;
}

// Variante B: alle Zahlen mischen und vorne abschneiden. Kein Wiederholen, dafür Speicher für den ganzen Bereich.
std::vector<int> draw_by_shuffle(int count, int min, int max, std::mt19937& rng) {
    require_possible(count, max - min + 1);
    std::vector<int> all(static_cast<std::size_t>(max - min + 1));
    std::iota(all.begin(), all.end(), min); // min, min+1, …
    std::shuffle(all.begin(), all.end(), rng);
    all.resize(static_cast<std::size_t>(count));
    return all;
}

// Bingo-Karte 5 x 5, card[spalte][zeile]. Spalte B hat 1-15, I 16-30, N 31-45, G 46-60, O 61-75, die
// Mitte ist das Freifeld 0. Weil sich die Bereiche der Spalten nicht überschneiden, genügt es, je Spalte
// ohne Wiederholung zu ziehen.
using BingoCard = std::array<std::array<int, 5>, 5>;

BingoCard bingo_card(std::mt19937& rng) {
    BingoCard card{};
    for (int col = 0; col < 5; col++) {
        const std::vector<int> column = draw_unique(5, col * 15 + 1, col * 15 + 15, rng);
        std::copy(column.begin(), column.end(), card[static_cast<std::size_t>(col)].begin());
    }
    card[2][2] = 0;
    return card;
}

// Irgendein Index aus 0 … size-1 außer forbidden. Naheliegend wäre "würfeln, bis etwas anderes kommt";
// das hängt aber für immer, wenn es nur einen Index gibt. Ohne Schleife: aus size-1 Möglichkeiten
// ziehen und alles ab der verbotenen Stelle um eins nach oben schieben.
int index_except(int forbidden, int size, std::mt19937& rng) {
    if (size < 2) throw std::invalid_argument("neben dem verbotenen Index gibt es keinen anderen");
    const int index = std::uniform_int_distribution<int>(0, size - 2)(rng);
    return index >= forbidden ? index + 1 : index;
}

// --- Demo ---
// Eigene Prüfung statt assert(): assert verschwindet mit -DNDEBUG.
static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "Prüfung fehlgeschlagen: " << what << "\n";
        std::exit(1);
    }
}

static bool all_distinct_in_range(const std::vector<int>& numbers, int min, int max) {
    const std::set<int> distinct(numbers.begin(), numbers.end());
    return distinct.size() == numbers.size() && (numbers.empty() || (*distinct.begin() >= min && *distinct.rbegin() <= max));
}

int main() {
    // 6 aus 45. Sortiert wird erst hier: das ist Sache der Anzeige, nicht der Ziehung.
    std::mt19937 fixed(0);
    std::vector<int> lotto = draw_unique(6, 1, 45, fixed);
    std::sort(lotto.begin(), lotto.end());
    std::cout << "6 aus 45 (Seed 0):";
    for (const int n : lotto) std::cout << ' ' << n;
    std::cout << "\n";
    check(lotto.size() == 6 && all_distinct_in_range(lotto, 1, 45), "sechs verschiedene Zahlen im Bereich");

    std::mt19937 same_seed(0);
    std::vector<int> again = draw_unique(6, 1, 45, same_seed);
    std::sort(again.begin(), again.end());
    check(again == lotto, "gleicher Seed, gleiche Ziehung (darum im Betrieb kein fester Seed)");

    // Ganzer Bereich: beide Varianten liefern jede Zahl genau einmal.
    std::mt19937 rng(std::random_device{}()); // so startet man im Betrieb
    check(draw_unique(45, 1, 45, rng).size() == 45 && all_distinct_in_range(draw_unique(45, 1, 45, rng), 1, 45),
          "Variante A schafft den ganzen Bereich");
    const std::vector<int> shuffled = draw_by_shuffle(6, 1, 45, rng);
    check(shuffled.size() == 6 && all_distinct_in_range(shuffled, 1, 45), "Variante B zieht ohne Wiederholung");

    bool threw = false;
    try {
        draw_unique(46, 1, 45, rng);
    } catch (const std::invalid_argument&) {
        threw = true;
    }
    check(threw, "zu viele Zahlen verlangt: Fehler statt Endlosschleife");

    const BingoCard card = bingo_card(rng);
    std::set<int> on_card;
    for (int col = 0; col < 5; col++)
        for (int row = 0; row < 5; row++) {
            const int n = card[static_cast<std::size_t>(col)][static_cast<std::size_t>(row)];
            if (col == 2 && row == 2) {
                check(n == 0, "Mitte ist das Freifeld");
                continue;
            }
            check(n >= col * 15 + 1 && n <= col * 15 + 15, "Zahl liegt im Bereich ihrer Spalte");
            on_card.insert(n);
        }
    check(on_card.size() == 24, "24 verschiedene Zahlen und ein Freifeld");

    std::set<int> hit;
    for (int i = 0; i < 1000; i++) hit.insert(index_except(2, 5, rng));
    check(hit == std::set<int>{0, 1, 3, 4}, "jeder Index außer dem verbotenen kommt vor");
    check(index_except(0, 2, rng) == 1 && index_except(1, 2, rng) == 0, "bei zwei Möglichkeiten bleibt genau eine");
    std::cout << "ok\n";
}

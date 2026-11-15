/*
 * Radixsort über Countingsort je Dezimalstelle
 *
 * Wozu:      Ganze Zahlen ohne einen einzigen Vergleich sortieren. Der Aufwand wächst mit
 *            Anzahl × Stellenzahl statt mit n·log n; das lohnt sich bei vielen Zahlen mit wenigen
 *            Stellen (Postleitzahlen, IDs, Zeitstempel).
 * Ablauf:    1. Größten Wert suchen: er bestimmt, wie viele Stellen es gibt.
 *            2. Für jede Stelle von rechts nach links (Einer, Zehner, Hunderter ...):
 *               a. zählen, wie oft jede Ziffer 0-9 an dieser Stelle vorkommt,
 *               b. die Zähler aufsummieren: Fach d enthält danach die Endposition der Ziffer d,
 *               c. die Zahlen von HINTEN nach vorn in ein Ausgabefeld an ihre Position schreiben.
 *            3. Nach der höchsten Stelle ist das Feld sortiert.
 * Herkunft:  java-learning: first-steps-in-java/src/SortRadix.java (Lehrbuchfassung), dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o radix radix-sort-counting-sort.cpp && ./radix
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <array>
#include <cassert>
#include <cstdint>
#include <iostream>
#include <limits>
#include <random>
#include <vector>

// Vorzeichenloser Typ: damit sind negative Zahlen schon durch den Typ ausgeschlossen. Mit ihnen
// käme die Zifferformel (x / exp) % 10 auf negative Ziffern, also einen Index außerhalb der zehn
// Fächer. Wer negative Zahlen braucht: vorher den kleinsten Wert abziehen, nachher addieren.
using Number = uint32_t;

// exp = 1: Einer, 10: Zehner, 100: Hunderter.
static size_t digit(Number value, uint64_t exp) { return value / exp % 10; }

static void counting_sort_by_digit(std::vector<Number>& numbers, uint64_t exp) {
    std::array<size_t, 10> count{}; // {} belegt mit 0 vor; ohne wären die Werte zufällig
    for (Number value : numbers) ++count[digit(value, exp)];

    // Aus Häufigkeiten werden Endpositionen: count[d] = Anzahl der Zahlen mit Ziffer <= d,
    // also der Index HINTER dem letzten Platz für Ziffer d.
    for (size_t d = 1; d < 10; ++d) count[d] += count[d - 1];

    // Von hinten nach vorn! Die Positionen werden absteigend vergeben (--count). Läuft man dabei
    // auch rückwärts durch die Eingabe, bleiben Zahlen mit gleicher Ziffer in ihrer bisherigen
    // Reihenfolge (stabil). Vorwärts würde sie umgedreht, und die Ordnung der bereits sortierten
    // niedrigeren Stellen wäre zerstört: das ganze Verfahren ginge kaputt.
    std::vector<Number> output(numbers.size());
    // "i-- > 0" statt "i >= 0": size_t ist vorzeichenlos, i >= 0 wäre immer wahr (Endlosschleife).
    for (size_t i = numbers.size(); i-- > 0;) {
        output[--count[digit(numbers[i], exp)]] = numbers[i];
    }
    numbers.swap(output); // tauscht nur die Zeiger, kopiert nichts
}

// Sortiert an Ort und Stelle.
void radix_sort(std::vector<Number>& numbers) {
    if (numbers.size() <= 1) return; // max_element eines leeren Bereichs darf man nicht dereferenzieren
    Number max = *std::ranges::max_element(numbers);
    // exp als 64-Bit-Zahl: mit 32 Bit würde "exp *= 10" bei großen Werten überlaufen und die
    // Schleife mit unsinnigen Ziffern weiterlaufen.
    for (uint64_t exp = 1; max / exp > 0; exp *= 10) {
        counting_sort_by_digit(numbers, exp);
    }
}

int main() {
    std::vector<Number> data{170, 45, 75, 90, 802, 24, 2, 66};
    radix_sort(data);
    assert((data == std::vector<Number>{2, 24, 45, 66, 75, 90, 170, 802}));

    std::mt19937 rng(42);
    std::uniform_int_distribution<Number> dist(0, 99'999);
    std::vector<Number> numbers(1000);
    for (Number& n : numbers) n = dist(rng);
    std::vector<Number> expected = numbers;
    std::ranges::sort(expected);
    radix_sort(numbers);
    assert(numbers == expected);

    const Number top = std::numeric_limits<Number>::max();
    std::vector<Number> large{top, 0, 3'999'999'999u, 7};
    radix_sort(large);
    assert((large == std::vector<Number>{0, 7, 3'999'999'999u, top})); // größte Werte ohne Überlauf

    std::vector<Number> empty, zeros{0, 0};
    radix_sort(empty);
    radix_sort(zeros);
    assert(empty.empty() && (zeros == std::vector<Number>{0, 0}));
    std::cout << "ok\n";
}

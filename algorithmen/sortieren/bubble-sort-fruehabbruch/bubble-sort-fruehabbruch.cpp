/*
 * Bubblesort mit Abbruch, wenn nichts mehr getauscht wurde
 *
 * Wozu:      Das einfachste Sortierverfahren, zum Verstehen und für sehr kleine oder fast sortierte
 *            Listen. In echten Programmen nimmt man die Sortierfunktion der Sprache; Bubblesort
 *            braucht im schlechtesten Fall n²/2 Vergleiche.
 * Ablauf:    1. Von vorn nach hinten je zwei Nachbarn vergleichen; stehen sie falsch herum, tauschen.
 *            2. Nach jedem Durchlauf steht das größte übrige Element am Ende; der nächste Durchlauf
 *               kann eine Stelle früher aufhören.
 *            3. Kam in einem Durchlauf kein Tausch vor, ist alles sortiert: sofort aufhören.
 * Herkunft:  java-learning: first-steps-in-java/src/ListeSortieren.java, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o bubble bubble-sort-fruehabbruch.cpp && ./bubble
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <iostream>
#include <random>
#include <string>
#include <utility>
#include <vector>

// Sortiert an Ort und Stelle und liefert die Zahl der Durchläufe.
// Das Template macht die Funktion für jeden Typ nutzbar, der "<" kann (Zahlen, Strings, eigene
// Typen mit operator<). Im Alltag: std::sort oder std::ranges::sort.
template <typename T>
int bubble_sort(std::vector<T>& items) {
    int passes = 0;
    // Das Flag heißt so, wie es gemeint ist: true = in diesem Durchlauf wurde getauscht.
    // (Im Original hieß es "swapped", bedeutete aber "nichts getauscht".)
    bool swapped = true;
    // end ist die Länge des noch unsortierten Teils, nicht der letzte Index: size() ist
    // vorzeichenlos, "size() - 1" würde bei leerem vector zu einer riesigen Zahl umschlagen.
    for (size_t end = items.size(); end > 1 && swapped; --end) {
        swapped = false;
        ++passes;
        // Nur bis end - 1: dahinter stehen die schon fertigen größten Elemente. Wer immer bis
        // zum Ende läuft, sortiert auch richtig, vergleicht aber doppelt so oft.
        for (size_t j = 0; j + 1 < end; ++j) {
            // Nur bei echtem "größer" tauschen (b < a). Mit "nicht kleiner" würden gleiche Elemente
            // die Plätze wechseln und der Frühabbruch griffe nie, sobald Doppelte vorkommen.
            if (items[j + 1] < items[j]) {
                std::swap(items[j], items[j + 1]);
                swapped = true;
            }
        }
    }
    return passes;
}

int main() {
    std::mt19937 rng(42); // fester Startwert: die Demo läuft jedes Mal gleich
    std::uniform_int_distribution<int> dist(0, 999);
    std::vector<int> numbers(100);
    for (int& n : numbers) n = dist(rng);
    std::vector<int> expected = numbers;
    std::ranges::sort(expected);

    bubble_sort(numbers);
    assert(numbers == expected);

    // Frühabbruch: ein sortierter vector braucht genau einen Durchlauf, keine 99.
    assert(bubble_sort(numbers) == 1);
    // Schlechtester Fall: absteigend sortiert, jeder Durchlauf tauscht.
    std::vector<int> descending{5, 4, 3, 2, 1};
    int passes = bubble_sort(descending);
    assert(passes == 4 && (descending == std::vector<int>{1, 2, 3, 4, 5}));

    std::vector<std::string> words{"Birne", "Apfel", "Zitrone", "Apfel"};
    bubble_sort(words);
    assert((words == std::vector<std::string>{"Apfel", "Apfel", "Birne", "Zitrone"}));

    std::vector<int> empty, single{7};
    assert(bubble_sort(empty) == 0 && bubble_sort(single) == 0);
    (void)passes;
    std::cout << "ok\n";
}

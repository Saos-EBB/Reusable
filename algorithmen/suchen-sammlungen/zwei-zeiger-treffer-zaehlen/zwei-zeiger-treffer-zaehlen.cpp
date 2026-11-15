/*
 * Gemeinsame Elemente zweier sortierter Felder mit zwei Zeigern (C++-Fassung)
 *
 * Wozu:      Zählen, wie viele Werte in zwei Feldern übereinstimmen (z. B. Tipp gegen Ziehung),
 *            in O(n+m) statt O(n·m).
 * Ablauf:    1. Beide Felder müssen aufsteigend sortiert sein.
 *            2. Zwei Iteratoren am Anfang; bei Gleichheit zählen und beide weiter.
 *            3. Sonst nur den Iterator mit dem kleineren Wert weiter.
 *            4. Ende, sobald ein Feld durchlaufen ist.
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (Java-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra zwei-zeiger-treffer-zaehlen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cassert>
#include <iostream>
#include <iterator>
#include <span>
#include <vector>

// Vorher: jedes mit jedem.
std::size_t count_matches_naive(std::span<const int> a, std::span<const int> b) {
    std::size_t count = 0;
    for (int x : a)
        for (int y : b)
            if (x == y) ++count;
    return count;
}

// Nachher: von Hand mit zwei Iteratoren. Unsortierte Eingabe liefert still eine zu kleine Zahl.
std::size_t count_matches_sorted(std::span<const int> a, std::span<const int> b) {
    std::size_t count = 0;
    auto i = a.begin();
    auto j = b.begin();
    while (i != a.end() && j != b.end()) {
        if (*i == *j) {
            ++count;
            ++i;
            ++j;
        } else if (*i < *j) {
            ++i;
        } else {
            ++j;
        }
    }
    return count;
}

// Dasselbe steckt fertig in der Standardbibliothek: set_intersection läuft genau so mit zwei Zeigern.
// Statt die Treffer zu speichern, zählt dieser Ausgabe-Iterator sie nur.
std::size_t count_matches_std(std::span<const int> a, std::span<const int> b) {
    struct Counter {
        std::size_t* n;
        Counter& operator*() { return *this; }
        Counter& operator++() { return *this; }
        Counter operator++(int) { return *this; }
        Counter& operator=(int) { ++*n; return *this; }
    };
    std::size_t n = 0;
    std::set_intersection(a.begin(), a.end(), b.begin(), b.end(), Counter{&n});
    return n;
}

int main() {
    const std::vector<int> tip{3, 11, 17, 24, 38, 45};
    const std::vector<int> draw{5, 11, 24, 30, 38, 41};
    // assert reicht hier, weil ohne -DNDEBUG übersetzt wird (siehe "Starten").
    assert(count_matches_naive(tip, draw) == 3);
    assert(count_matches_sorted(tip, draw) == 3);
    assert(count_matches_std(tip, draw) == 3);
    assert(count_matches_sorted({}, draw) == 0);

    std::vector<int> unsorted{45, 38, 24, 17, 11, 3};
    assert(!std::ranges::is_sorted(unsorted));
    assert(count_matches_sorted(unsorted, draw) < 3);  // der Fallstrick
    std::ranges::sort(unsorted);
    assert(count_matches_sorted(unsorted, draw) == 3);

    std::cout << "ok\n";
}

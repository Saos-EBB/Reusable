/*
 * Mergesort (rekursiv, Teile-und-herrsche)
 *
 * Wozu:      Sortieren mit garantiert n·log n Vergleichen, auch im schlechtesten Fall, und stabil:
 *            Elemente mit gleichem Schlüssel behalten ihre Reihenfolge. Das braucht man, wenn
 *            nacheinander nach mehreren Spalten sortiert wird. Zugleich das Standardbeispiel für
 *            Rekursion nach dem Muster "teilen, Teile lösen, zusammenführen".
 * Ablauf:    1. Abbruch: ein Bereich mit höchstens einem Element ist sortiert.
 *            2. Bereich in der Mitte teilen, beide Hälften rekursiv sortieren.
 *            3. Zusammenführen: beide Hälften kopieren; zwei Lesezeiger wandern durch die Kopien, das
 *               jeweils kleinere Element wird zurückgeschrieben. Bei Gleichstand zuerst das linke.
 *            4. Den Rest der Hälfte anhängen, die noch nicht leer ist.
 * Herkunft:  java-learning: first-steps-in-java/src/SortMerge.java, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o mergesort merge-sort-rekursiv.cpp && ./mergesort
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <functional>
#include <iostream>
#include <random>
#include <string>
#include <vector>

// Sortiert items[left, right): left eingeschlossen, right AUSGESCHLOSSEN. Halboffene Bereiche
// sind in C++ üblich (wie begin/end) und sparen die "+ 1" der Java-Vorlage, an denen man sich
// leicht um eins verzählt.
template <typename T, typename Less>
void merge_sort(std::vector<T>& items, size_t left, size_t right, Less less) {
    if (right - left <= 1) return; // Abbruchbedingung: ohne sie endet die Rekursion nie (Stack-Überlauf)
    // Nicht (left + right) / 2: die Summe kann überlaufen. So herum nicht.
    size_t mid = left + (right - left) / 2;
    merge_sort(items, left, mid, less);
    merge_sort(items, mid, right, less);

    // Beide Hälften kopieren, dann in den Originalbereich zurückschreiben.
    std::vector<T> left_part(items.begin() + left, items.begin() + mid);
    std::vector<T> right_part(items.begin() + mid, items.begin() + right);
    size_t i = 0, j = 0, k = left;
    while (i < left_part.size() && j < right_part.size()) {
        // Das rechte Element kommt nur zuerst, wenn es ECHT kleiner ist. Bei Gleichstand gewinnt
        // das linke: nur so bleiben gleiche Elemente in ihrer Reihenfolge (stabile Sortierung).
        if (less(right_part[j], left_part[i])) items[k++] = std::move(right_part[j++]);
        else items[k++] = std::move(left_part[i++]);
    }
    // Eine der Hälften ist leer, die andere hat noch (bereits sortierte) Elemente übrig.
    while (i < left_part.size()) items[k++] = std::move(left_part[i++]);
    while (j < right_part.size()) items[k++] = std::move(right_part[j++]);
}

// Öffentliche Hülle: versteckt die Indizes der Rekursion.
// Im Alltag: std::stable_sort (ebenfalls Mergesort) oder std::sort (schneller, aber nicht stabil).
template <typename T, typename Less = std::less<T>>
void merge_sort(std::vector<T>& items, Less less = {}) {
    merge_sort(items, 0, items.size(), less);
}

struct Person {
    std::string name;
    int age;
};

int main() {
    std::vector<int> data{38, 27, 43, 10, 3, 9, 82, 10};
    merge_sort(data);
    assert((data == std::vector<int>{3, 9, 10, 10, 27, 38, 43, 82}));

    std::mt19937 rng(42);
    std::uniform_int_distribution<int> dist(0, 499);
    std::vector<int> numbers(1000);
    for (int& n : numbers) n = dist(rng);
    std::vector<int> expected = numbers;
    std::ranges::sort(expected);
    merge_sort(numbers);
    assert(numbers == expected);

    // Stabilität: nach Alter sortiert bleiben Gleichaltrige in der Eingabereihenfolge.
    std::vector<Person> people{{"Dora", 30}, {"Anton", 25}, {"Cäsar", 30}, {"Berta", 25}};
    merge_sort(people, [](const Person& a, const Person& b) { return a.age < b.age; });
    assert(people[0].name == "Anton" && people[1].name == "Berta" && people[2].name == "Dora" && people[3].name == "Cäsar");

    std::vector<int> empty, single{7};
    merge_sort(empty);
    merge_sort(single);
    assert(empty.empty() && single.front() == 7);
    std::cout << "ok\n";
}

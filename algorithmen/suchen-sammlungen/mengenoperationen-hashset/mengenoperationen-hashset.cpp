/*
 * Vereinigung, Schnitt und Differenz mit HashSet
 *
 * Wozu:      Fragen wie "wer steht in beiden Listen?", "wer fehlt in der zweiten?" oder "alle aus
 *            beiden, ohne Doppelte" sind Mengenoperationen. Mit einem HashSet kostet jede davon
 *            nur einen Durchlauf statt zweier verschachtelter Schleifen.
 * Ablauf:    1. Vereinigung A ∪ B: alles aus A und alles aus B; Doppelte fallen von selbst weg.
 *            2. Schnitt A ∩ B: nur was in beiden vorkommt.
 *            3. Differenz A \ B: A ohne alles, was auch in B steht. Nicht symmetrisch: A \ B ≠ B \ A.
 *            Jede Funktion liefert eine NEUE Menge und lässt ihre Eingaben unverändert; nur so
 *            lassen sich die Aufrufe verschachteln, z. B. A ∪ (B ∪ C).
 * Herkunft:  java-learning: first-steps-in-java/src/Mengenlehre.java, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o sets mengenoperationen-hashset.cpp && ./sets
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <iostream>
#include <iterator>
#include <set>
#include <unordered_set>

// Fassung 1: std::unordered_set ist das Gegenstück zu Javas HashSet. Die Parameter kommen als
// const-Referenz, das Ergebnis ist eine neue Menge: die Eingaben können nicht verändert werden.
template <typename T>
std::unordered_set<T> set_union(const std::unordered_set<T>& a, const std::unordered_set<T>& b) {
    std::unordered_set<T> result = a; // Kopie
    result.insert(b.begin(), b.end()); // Doppelte verwirft die Menge selbst
    return result;
}

template <typename T>
std::unordered_set<T> set_intersection(const std::unordered_set<T>& a, const std::unordered_set<T>& b) {
    std::unordered_set<T> result;
    for (const T& value : a) {
        if (b.contains(value)) result.insert(value); // contains gibt es seit C++20, davor count(value) > 0
    }
    return result;
}

template <typename T>
std::unordered_set<T> set_difference(const std::unordered_set<T>& a, const std::unordered_set<T>& b) {
    std::unordered_set<T> result;
    for (const T& value : a) {
        if (!b.contains(value)) result.insert(value);
    }
    return result;
}

int main() {
    using Set = std::unordered_set<int>;
    const Set a{1, 3, 5}, b{3, 5, 7}, c{5, 7, 9};

    // operator== vergleicht bei unordered_set den Inhalt, die Reihenfolge spielt keine Rolle.
    assert((set_union(a, b) == Set{1, 3, 5, 7}));
    assert((set_intersection(a, b) == Set{3, 5}));
    assert((set_difference(a, b) == Set{1}));
    assert((set_difference(b, a) == Set{7})); // Differenz ist nicht symmetrisch

    // Verschachtelt, weil jede Funktion eine neue Menge zurückgibt.
    assert((set_union(a, set_union(b, c)) == Set{1, 3, 5, 7, 9}));
    assert((set_intersection(a, set_intersection(b, c)) == Set{5}));
    // Symmetrische Differenz (in genau einer der beiden Mengen) aus den Bausteinen:
    assert((set_difference(set_union(a, b), set_intersection(a, b)) == Set{1, 7}));

    assert(set_intersection(a, Set{}).empty() && set_union(a, Set{}) == a);
    assert((a == Set{1, 3, 5}) && (b == Set{3, 5, 7})); // Eingaben unverändert

    // Fassung 2: die Standardalgorithmen std::set_union & Co. Sie verlangen SORTIERTE Bereiche,
    // also std::set (sortierter Baum) oder einen sortierten vector. Auf unordered_set angewendet
    // übersetzen sie zwar, liefern aber falsche Ergebnisse.
    const std::set<int> sa(a.begin(), a.end()), sb(b.begin(), b.end());
    std::set<int> merged, common, only_a;
    // std::inserter hängt die Ergebnisse an die Zielmenge an; ohne ihn würde in nicht
    // vorhandenen Speicher geschrieben.
    std::ranges::set_union(sa, sb, std::inserter(merged, merged.end()));
    std::ranges::set_intersection(sa, sb, std::inserter(common, common.end()));
    std::ranges::set_difference(sa, sb, std::inserter(only_a, only_a.end()));
    assert((merged == std::set<int>{1, 3, 5, 7}) && (common == std::set<int>{3, 5}) && (only_a == std::set<int>{1}));

    // unordered_set hat keine feste Reihenfolge; std::set gibt sortiert aus.
    std::cout << "A ∪ B =";
    for (int value : merged) std::cout << ' ' << value;
    std::cout << "\nok\n";
}

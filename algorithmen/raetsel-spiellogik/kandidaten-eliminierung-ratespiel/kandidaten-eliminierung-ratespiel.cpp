/*
 * Suchraum einschränken über Abstands-Rückmeldung (Zahlenraten)
 *
 * Wozu:      Gesucht ist eine geheime Zahl von 0 bis 100. Auf einen Tipp gibt es nur die Auskunft,
 *            wie weit er daneben liegt (1-3, 4-10, 11-20 oder mehr als 20), nicht in welche
 *            Richtung. Trotzdem lässt sich daraus ableiten, welche Zahlen noch möglich sind.
 *            Dasselbe Prinzip steckt in jedem Löser, der mit unscharfen Hinweisen arbeitet:
 *            Kandidatenliste führen und nach jedem Hinweis alles streichen, was nicht dazu passt.
 * Ablauf:    1. Alle Zahlen sind Kandidaten.
 *            2. Tipp wählen: der erste Kandidat ab der Mitte zwischen kleinstem und größtem.
 *            3. Rückmeldung in einen Abstandsbereich [min, max] übersetzen.
 *            4. Streichen: was näher als min am Tipp liegt (innerer Ring) und was weiter als max
 *               entfernt ist (alles außerhalb des äußeren Rings).
 *            5. Wiederholen, bis der Abstand 0 ist.
 * Herkunft:  java-learning: first-steps-in-java/src/ZahlenRatenV2.java, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o guess kandidaten-eliminierung-ratespiel.cpp && ./guess
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <cstdlib>
#include <iostream>
#include <numeric>
#include <stdexcept>
#include <vector>

constexpr int kMax = 100;

// Abstandsbereich, den eine Rückmeldung zulässt.
struct Band {
    int min, max;
    bool is_hit() const { return max == 0; }
};

// Die Auskunft des Spielleiters: nur die Abstandsklasse, keine Richtung.
Band feedback(int guess, int secret) {
    int gap = std::abs(guess - secret);
    if (gap == 0) return {0, 0};
    if (gap <= 3) return {1, 3};
    if (gap <= 10) return {4, 10};
    if (gap <= 20) return {11, 20};
    return {21, kMax};
}

std::vector<int> all_candidates() {
    std::vector<int> candidates(kMax + 1);
    std::iota(candidates.begin(), candidates.end(), 0); // 0, 1, 2, ...
    return candidates;
}

// Streicht in einem Durchgang beide Bereiche: zu nah am Tipp und zu weit weg. Übrig bleiben zwei
// Streifen links und rechts vom Tipp. Der Tipp selbst fällt immer heraus (Abstand 0 < min).
//
// std::erase_if (C++20) ersetzt das alte erase(remove_if(...)). Wer stattdessen in einer Schleife
// einzeln erase() aufruft, macht Iteratoren ungültig und verschiebt jedes Mal den Rest (O(n²)).
void eliminate(std::vector<int>& candidates, int guess, Band band) {
    std::erase_if(candidates, [=](int c) {
        int gap = std::abs(c - guess);
        return gap < band.min || gap > band.max;
    });
}

// Die Mitte zwischen kleinstem und größtem Kandidaten halbiert den Suchraum am ehesten. Der vector
// hat aber Lücken, die rechnerische Mitte ist oft gar kein Kandidat mehr. Deshalb den ersten
// Kandidaten ab der Mitte nehmen. Weil der vector sortiert ist, findet lower_bound ihn per
// binärer Suche.
int next_guess(const std::vector<int>& candidates) {
    // Kann bei ehrlichen Rückmeldungen nicht passieren, bei widersprüchlichen schon.
    // front()/back() auf leerem vector wäre undefiniertes Verhalten.
    if (candidates.empty()) throw std::logic_error("keine Kandidaten mehr: Rückmeldungen widersprechen sich");
    int middle = (candidates.front() + candidates.back()) / 2;
    return *std::lower_bound(candidates.begin(), candidates.end(), middle); // middle <= back(), also nie end()
}

// Lässt den Computer allein raten und liefert die Zahl der Versuche.
int solve(int secret) {
    std::vector<int> candidates = all_candidates();
    for (int round = 1;; ++round) {
        int guess = next_guess(candidates);
        Band band = feedback(guess, secret);
        if (band.is_hit()) return round;
        eliminate(candidates, guess, band);
    }
}

int main() {
    // Tipp 50, Auskunft "4 bis 10 entfernt": es bleiben 40..46 und 54..60.
    std::vector<int> candidates = all_candidates();
    eliminate(candidates, 50, {4, 10});
    assert((candidates == std::vector<int>{40, 41, 42, 43, 44, 45, 46, 54, 55, 56, 57, 58, 59, 60}));
    // Die rechnerische Mitte (40 + 60) / 2 = 50 ist gestrichen; nächster Kandidat darüber ist 54.
    assert(next_guess(candidates) == 54);

    // Am Rand gibt es nur einen Streifen: Tipp 2, "11 bis 20 entfernt" -> 13..22.
    candidates = all_candidates();
    eliminate(candidates, 2, {11, 20});
    assert(candidates.front() == 13 && candidates.size() == 10);

    int worst = 0;
    for (int secret = 0; secret <= kMax; ++secret) worst = std::max(worst, solve(secret));
    std::cout << "jede Zahl gefunden, höchstens " << worst << " Versuche\n";
    assert(worst <= 9); // statt bis zu 101 Versuchen beim Durchzählen
    std::cout << "ok\n";
}

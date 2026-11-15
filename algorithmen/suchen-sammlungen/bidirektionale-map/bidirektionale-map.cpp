/*
 * Nachschlagen in beide Richtungen mit zwei HashMaps
 *
 * Wozu:      Eine Map findet nur vom Schlüssel zum Wert schnell. Soll auch die Gegenrichtung in
 *            O(1) gehen (Wörterbuch Deutsch <-> Englisch, ID <-> Name, Kürzel <-> Langform), führt
 *            man eine zweite Map mit vertauschten Rollen.
 * Ablauf:    1. Einfügen: Paar in beide Maps eintragen ("über Kreuz"). Vorher alte Paare entfernen,
 *               an denen eines der beiden Wörter schon beteiligt ist.
 *            2. Suchen: erst in der einen, dann in der anderen Map nachsehen.
 *            3. Löschen: erst den Gegenwert holen, dann beide Einträge entfernen.
 *            Regel: Jede Schreiboperation fasst immer BEIDE Maps an, sonst laufen sie auseinander.
 * Herkunft:  java-learning: first-steps-in-java/src/Wörterbuch.java, dort Java
 * Braucht:   nichts (C++20, g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra -o bimap bidirektionale-map.cpp && ./bimap
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen der Demo
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <iostream>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>

class BidirectionalDictionary {
public:
    void add(std::string_view german, std::string_view english) {
        // Erst aufräumen: Hat eines der Wörter schon einen Partner, muss dessen Gegeneintrag weg.
        // Sonst bliebe nach add("Haus","house") und add("Haus","home") in der Rückrichtung
        // "house" -> "Haus" stehen, obwohl "Haus" jetzt "home" heißt.
        // Richtungsgenau aufräumen: nur das Paar mit diesem DEUTSCHEN und das mit diesem
        // ENGLISCHEN Wort. remove(english) wäre falsch: es würde auch ein deutsches Wort
        // gleicher Schreibweise löschen ("Gift" beim Eintragen von "Geschenk" -> "gift").
        remove_pair(german_to_english_, english_to_german_, key(german));
        remove_pair(english_to_german_, german_to_english_, key(english));
        // Schlüssel sind vereinheitlicht, die Werte behalten die Schreibweise der Eingabe.
        // insert_or_assign statt operator[]: sagt klar, dass überschrieben werden darf.
        german_to_english_.insert_or_assign(key(german), std::string(english));
        english_to_german_.insert_or_assign(key(english), std::string(german));
    }

    // Sucht in beiden Richtungen. std::optional statt eines Platzhalter-Strings wie "Nope": ein
    // Platzhalter ist von einer echten Übersetzung nicht zu unterscheiden.
    // Steht ein Wort in beiden Sprachen (deutsch "Gift" und englisch "gift"), gewinnt die
    // Richtung Deutsch -> Englisch.
    std::optional<std::string> translate(std::string_view word) const {
        const std::string k = key(word);
        // find statt operator[]: [] würde für unbekannte Wörter einen leeren Eintrag ANLEGEN
        // (und ist deshalb in const-Methoden gar nicht erlaubt).
        if (auto it = german_to_english_.find(k); it != german_to_english_.end()) return it->second;
        if (auto it = english_to_german_.find(k); it != english_to_german_.end()) return it->second;
        return std::nullopt;
    }

    // Entfernt das Wort samt Partner aus beiden Maps. Liefert, ob es etwas zu entfernen gab.
    bool remove(std::string_view word) {
        const std::string k = key(word);
        // Zwei Anweisungen statt "a || b": "||" würde den zweiten Aufruf überspringen, sobald
        // der erste true liefert.
        bool removed_german = remove_pair(german_to_english_, english_to_german_, k);
        bool removed_english = remove_pair(english_to_german_, german_to_english_, k);
        return removed_german || removed_english;
    }

    size_t size() const { return german_to_english_.size(); }

    // Die Zusicherung der Klasse: beide Maps beschreiben dieselben Paare.
    bool is_consistent() const {
        if (german_to_english_.size() != english_to_german_.size()) return false;
        return std::ranges::all_of(german_to_english_, [&](const auto& pair) {
            auto it = english_to_german_.find(key(pair.second));
            return it != english_to_german_.end() && key(it->second) == pair.first;
        });
    }

private:
    using Map = std::unordered_map<std::string, std::string>;

    // Entfernt den Eintrag k aus "forward" und seinen Gegeneintrag aus "backward".
    static bool remove_pair(Map& forward, Map& backward, const std::string& k) {
        auto it = forward.find(k);
        if (it == forward.end()) return false;
        // Reihenfolge wichtig: erst den Gegenwert verwenden, dann den Eintrag löschen. Nach
        // erase(it) ist it->second nicht mehr gültig.
        backward.erase(key(it->second));
        forward.erase(it);
        return true;
    }

    // Schlüssel vereinheitlichen, damit "Haus", "haus" und " HAUS " dasselbe Wort sind.
    // Achtung: std::tolower arbeitet byteweise und kennt nur ASCII. Für Umlaute in UTF-8
    // ("Ärger" gegen "ärger") braucht man eine Unicode-Bibliothek wie ICU.
    static std::string key(std::string_view word) {
        const auto first = word.find_first_not_of(" \t");
        if (first == std::string_view::npos) return "";
        word = word.substr(first, word.find_last_not_of(" \t") - first + 1);
        std::string result(word);
        // unsigned char: tolower mit negativem char ist undefiniertes Verhalten.
        std::ranges::transform(result, result.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return result;
    }

    // Privat: nur die Methoden dieser Klasse schreiben. Sonst könnte jemand nur eine Map ändern.
    Map german_to_english_;
    Map english_to_german_;
};

int main() {
    BidirectionalDictionary dictionary;
    dictionary.add("Haus", "house");
    dictionary.add("Baum", "tree");

    assert(dictionary.translate("haus") == "house"); // Deutsch -> Englisch, Schreibweise egal
    assert(dictionary.translate("TREE") == "Baum");  // Englisch -> Deutsch
    assert(!dictionary.translate("Katze"));

    // Zweite Übersetzung für dasselbe Wort ersetzt die erste, in BEIDEN Richtungen.
    dictionary.add("Haus", "home");
    assert(dictionary.translate("Haus") == "home");
    assert(!dictionary.translate("house")); // kein verwaister Rückeintrag
    assert(dictionary.size() == 2 && dictionary.is_consistent());

    // Löschen über die englische Seite entfernt auch die deutsche.
    bool removed = dictionary.remove("tree");
    assert(removed && !dictionary.translate("Baum") && !dictionary.remove("tree"));
    (void)removed;

    // Gleiches Wort in beiden Sprachen: Deutsch -> Englisch hat Vorrang.
    dictionary.add("Gift", "poison");
    dictionary.add("Geschenk", "gift");
    assert(dictionary.translate("gift") == "poison");
    assert(dictionary.is_consistent());
    std::cout << "ok\n";
}

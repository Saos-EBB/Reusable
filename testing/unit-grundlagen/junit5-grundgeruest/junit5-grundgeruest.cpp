/*
 * Test-Grundgerüst in C++: frisches Objekt je Test, Grundzusicherungen (ohne Test-Bibliothek)
 *
 * Wozu:      Grundgerüst für Tests. Jeder Test prüft genau ein Verhalten und bekommt ein eigenes,
 *            frisches Objekt, damit kein Test vom Ergebnis eines anderen abhängt.
 *            Entspricht JUnit 5: @BeforeEach = Konstruktor der Fixture, @Test = eine Testfunktion.
 * Ablauf:    1. Fixture-Struct hält das Objekt unter Test; pro Test wird eine neue Fixture gebaut.
 *            2. Pro Verhalten eine Testfunktion: vorbereiten, ausführen, zusichern.
 *            3. Ein kleiner Läufer ruft alle Tests auf, fängt Fehlschläge und zählt.
 *            4. Randfälle ausdrücklich: leere Queue, nicht vorhandener Eintrag, Groß-/Kleinschreibung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueueTest.java
 *            java-learning: ausbildung-uebungen/src/test/java/PM/PMTest.java (dort Java/JUnit 5)
 * Braucht:   nichts (g++ 13, C++20, nur Standardbibliothek)
 * Starten:   g++ -std=c++20 -Wall -Wextra junit5-grundgeruest.cpp -o grundgeruest && ./grundgeruest
 * Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (g++ 13)
 *
 * Mit einer echten Test-Bibliothek sieht dasselbe so aus:
 *   GoogleTest: struct QueueTest : ::testing::Test { NameQueue queue; };   // neu je TEST_F
 *               TEST_F(QueueTest, DequeueReturnsOldestFirst) { EXPECT_EQ("Ada", queue.dequeue()); }
 *               EXPECT_THROW(queue.dequeue(), std::out_of_range);  EXPECT_NO_THROW(...);
 *   Catch2:     TEST_CASE("queue") { NameQueue queue; SECTION("...") { REQUIRE(queue.size() == 1); } }
 *               (der Code vor SECTION läuft für jede SECTION neu, das ist dort das @BeforeEach)
 *
 * Fallstricke:
 * - `assert()` aus <cassert> taugt nicht für Tests: mit -DNDEBUG (Release) verschwindet es ganz, und
 *   der erste Fehlschlag bricht das Programm ab, statt die übrigen Tests noch laufen zu lassen.
 * - Eine globale/statische Queue für alle Tests macht das Ergebnis von der Reihenfolge abhängig.
 * - std::vector vergleicht mit == nach Inhalt; rohe Arrays (int a[3]) dagegen nach Adresse.
 * - Kein null wie in Java: ein std::string kann nicht "nichts" sein, der Randfall entfällt hier.
 */

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

// ---- Code unter Test ------------------------------------------------------------------------------------

/** Warteschlange für Namen: vorne entnehmen, hinten anstellen. */
class NameQueue {
public:
    void enqueue(const std::string& name) { items_.push_back(name); }

    std::string dequeue() {
        if (items_.empty()) throw std::out_of_range("queue is empty");
        std::string first = items_.front();
        items_.erase(items_.begin());
        return first;
    }

    std::vector<std::string> dequeue(std::size_t count) {
        std::vector<std::string> out;
        for (std::size_t i = 0; i < count; ++i) out.push_back(dequeue());
        return out;
    }

    /** Entfernt alle Einträge mit diesem Namen, Groß-/Kleinschreibung egal. Unbekanntes: nichts tun. */
    void remove(const std::string& name) {
        std::erase_if(items_, [&](const std::string& item) { return lower(item) == lower(name); });
    }

    std::size_t size() const { return items_.size(); }

    /** Rückgabe als Kopie, damit Aufrufer den inneren Zustand nicht verändern können. */
    std::vector<std::string> items() const { return items_; }

private:
    static std::string lower(std::string text) {
        // unsigned char: std::tolower mit negativem char ist undefiniertes Verhalten.
        std::transform(text.begin(), text.end(), text.begin(),
                       [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return text;
    }

    std::vector<std::string> items_;
};

// ---- Mini-Testgerüst ------------------------------------------------------------------------------------

struct TestFailure : std::runtime_error {
    using std::runtime_error::runtime_error;
};

// Reihenfolge wie in JUnit: erwartet, tatsächlich, Meldung.
template <typename Expected, typename Actual>
void expectEqual(const Expected& expected, const Actual& actual, const std::string& message = "") {
    if (!(actual == expected)) throw TestFailure(message.empty() ? "values differ" : message);
}

template <typename Exception>
void expectThrows(const std::function<void()>& call) {
    try {
        call();
    } catch (const Exception&) {
        return;
    }
    throw TestFailure("expected exception was not thrown");
}

// Entspricht der Testklasse mit @BeforeEach: wird für jeden Test neu gebaut.
struct QueueFixture {
    NameQueue queue;
};

// ---- Tests ----------------------------------------------------------------------------------------------

void enqueueIncreasesSize(QueueFixture& f) {
    f.queue.enqueue("Ada");
    f.queue.enqueue("Bob");

    expectEqual(std::size_t{2}, f.queue.size());
}

void dequeueReturnsOldestFirst(QueueFixture& f) {
    f.queue.enqueue("Ada");
    f.queue.enqueue("Bob");

    const std::string first = f.queue.dequeue();

    expectEqual(std::string("Ada"), first, "first element must be Ada");
    expectEqual(std::size_t{1}, f.queue.size(), "one element must remain");
}

void dequeueManyReturnsVectorInOrder(QueueFixture& f) {
    for (const char* name : {"Ada", "Bob", "Cy"}) f.queue.enqueue(name);

    expectEqual(std::vector<std::string>{"Ada", "Bob"}, f.queue.dequeue(2));
    expectEqual(std::size_t{1}, f.queue.size());
}

void dequeueOnEmptyThrows(QueueFixture& f) {
    // Aufruf als Lambda, damit expectThrows ihn selbst ausführt und die Ausnahme fangen kann.
    expectThrows<std::out_of_range>([&] { f.queue.dequeue(); });
}

void removeIsCaseInsensitive(QueueFixture& f) {
    f.queue.enqueue("Ada");

    f.queue.remove("ADA");

    expectEqual(std::size_t{0}, f.queue.items().size(), "queue must be empty after remove");
}

void removeUnknownChangesNothing(QueueFixture& f) {
    f.queue.enqueue("Ada");

    f.queue.remove("Zoe");

    expectEqual(std::vector<std::string>{"Ada"}, f.queue.items());
}

void startsEmpty(QueueFixture& f) {
    // Wäre die Queue zwischen den Tests geteilt, stünde hier je nach Reihenfolge etwas anderes.
    expectEqual(std::size_t{0}, f.queue.size());
}

// ---- Läufer ---------------------------------------------------------------------------------------------

int main() {
    struct TestCase {
        const char* name;
        void (*run)(QueueFixture&);
    };
    const std::vector<TestCase> tests = {
        {"enqueue increases size", enqueueIncreasesSize},
        {"dequeue returns oldest first", dequeueReturnsOldestFirst},
        {"dequeue many returns vector in order", dequeueManyReturnsVectorInOrder},
        {"dequeue on empty throws", dequeueOnEmptyThrows},
        {"remove is case insensitive", removeIsCaseInsensitive},
        {"remove unknown changes nothing", removeUnknownChangesNothing},
        {"starts empty", startsEmpty},
    };

    int failed = 0;
    for (const TestCase& test : tests) {
        QueueFixture fixture;  // frisch je Test
        try {
            test.run(fixture);
            std::cout << "ok    " << test.name << "\n";
        } catch (const std::exception& error) {
            // Auch unerwartete Ausnahmen zählen als Fehlschlag; die übrigen Tests laufen weiter.
            ++failed;
            std::cout << "FAIL  " << test.name << ": " << error.what() << "\n";
        }
    }
    std::cout << (tests.size() - failed) << "/" << tests.size() << " passed\n";
    return failed == 0 ? 0 : 1;  // Exit-Code ungleich 0, damit CI den Fehlschlag bemerkt
}

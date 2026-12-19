/*
 * Queue als Hülle um die verkettete Liste (Komposition)
 * Wozu:      Eine Warteschlange (FIFO) soll nur "hinten anstellen" und "vorn wegnehmen" können. Die Queue hält
 *            die Liste als privates Element und reicht nur diese Operationen durch, statt von ihr zu erben.
 *            (std::queue ist genau so gebaut: ein Adapter um einen Container.)
 * Ablauf:    1. std::list (doppelt verkettet) ist privates Element.
 *            2. enqueue -> push_back; dequeue -> vorn lesen und entfernen (beides O(1)).
 *            3. dequeue(n) prüft ZUERST, ob n Elemente da sind, und entnimmt erst dann (alles oder nichts).
 *            4. Leere Queue wirft, statt wie std::queue::front() undefiniertes Verhalten zu sein.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueue.java (Java, dort um die eigene Liste gebaut; die eigene
 *            Liste steht im Nachschlagewerk unter datenstrukturen/verkettete-liste)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra queue-auf-verketteter-liste.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <cassert>
#include <cstddef>
#include <iostream>
#include <list>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

template <typename T>
class Queue {
public:
    void enqueue(T value) { items_.push_back(std::move(value)); }

    T dequeue() {
        if (items_.empty()) throw std::logic_error("queue is empty");
        T value = std::move(items_.front());
        items_.pop_front();
        return value;
    }

    // Erst prüfen, dann entnehmen. Würde man n-mal dequeue() rufen und mittendrin scheitern, wären die ersten
    // Elemente schon weg und der Aufrufer hätte sie nie bekommen.
    std::vector<T> dequeue(std::size_t n) {
        if (n > items_.size())
            throw std::out_of_range("not enough elements in queue: wanted " + std::to_string(n) +
                                    ", have " + std::to_string(items_.size()));
        std::vector<T> result;
        result.reserve(n);
        for (std::size_t i = 0; i < n; ++i) result.push_back(dequeue());
        return result;
    }

    std::size_t size() const { return items_.size(); }

private:
    // Komposition statt "class Queue : public std::list<T>": mit öffentlicher Vererbung hätte die Queue auch
    // push_front(), insert() und erase(). Jeder könnte sich vordrängeln und die FIFO-Zusage wäre nichts wert.
    // (Außerdem haben Standardcontainer keinen virtuellen Destruktor und sind nicht zum Beerben gedacht.)
    std::list<T> items_;
};

int main() {
    Queue<int> queue;
    for (int i = 1; i <= 5; ++i) queue.enqueue(i);

    assert(queue.dequeue() == 1);  // FIFO
    assert((queue.dequeue(2) == std::vector<int>{2, 3}));

    bool thrown = false;
    try { queue.dequeue(3); } catch (const std::out_of_range&) { thrown = true; }  // nur 2 da
    assert(thrown && queue.size() == 2);  // fehlgeschlagener Aufruf hat nichts weggenommen

    assert((queue.dequeue(2) == std::vector<int>{4, 5}));
    thrown = false;
    try { queue.dequeue(); } catch (const std::logic_error&) { thrown = true; }
    assert(thrown);
    std::cout << "ok\n";
}

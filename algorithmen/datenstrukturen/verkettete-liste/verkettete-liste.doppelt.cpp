/*
 * Verkettete Liste, Variante: doppelt verkettet mit head/tail (Template)
 * Wozu:      Liste, bei der Einfügen und Entfernen an beiden Enden O(1) kostet, weil jeder Knoten Vorgänger und
 *            Nachfolger kennt. Im Alltag nimmt man std::list oder std::deque; hier geht es um die Zeiger und um
 *            die Frage, wem in C++ der Speicher gehört. Die einfache Vorstufe: verkettete-liste.einfach.cpp.
 * Ablauf:    1. Knoten mit value, next (besitzend, unique_ptr) und prev (nur Beobachter, roher Zeiger).
 *            2. Anhängen: neuen Knoten hinter tail hängen, tail weiterrücken.
 *            3. Einfügen/Entfernen in der Mitte: Knoten vom näheren Ende aus suchen, Zeiger umhängen.
 *            4. Ränder gesondert behandeln: leere Liste, Index 0, Index size, letztes Element.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyDoubleLinkedList.java, datastructures/Node.java (Java)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra verkettete-liste.doppelt.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <cassert>
#include <cstddef>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

template <typename T>
class DoublyLinkedList {
public:
    DoublyLinkedList() = default;
    // Kopieren verboten: eine flache Kopie hätte zwei Besitzer derselben Knoten. (Tiefe Kopie wäre möglich,
    // gehört aber nicht zum Muster.)
    DoublyLinkedList(const DoublyLinkedList&) = delete;
    DoublyLinkedList& operator=(const DoublyLinkedList&) = delete;

    // Ohne diesen Destruktor würde head_ seinen Nachfolger zerstören, der seinen, usw.: eine Rekursion so tief
    // wie die Liste lang ist, bei einigen 100.000 Knoten ein Stack Overflow. Darum von vorn einzeln abbauen.
    ~DoublyLinkedList() {
        while (head_) head_ = std::move(head_->next);
    }

    std::size_t size() const { return size_; }

    // Hinten anhängen, O(1) dank tail_.
    void push_back(T value) {
        auto node = std::make_unique<Node>(std::move(value));
        Node* raw = node.get();
        if (!tail_) {
            head_ = std::move(node);  // leere Liste: der Knoten ist Anfang UND Ende
        } else {
            raw->prev = tail_;
            tail_->next = std::move(node);
        }
        tail_ = raw;
        ++size_;
    }

    // Einfügen vor dem Element an idx; idx == size heißt anhängen.
    void insert(std::size_t idx, T value) {
        if (idx > size_) throw std::out_of_range("index out of bounds: " + std::to_string(idx));
        if (idx == size_) { push_back(std::move(value)); return; }  // deckt auch die leere Liste ab
        Node* after = node_at(idx);
        auto node = std::make_unique<Node>(std::move(value));
        Node* raw = node.get();
        raw->prev = after->prev;
        // "slot" ist der unique_ptr, dem "after" bisher gehört: head_ oder das next des Vorgängers.
        std::unique_ptr<Node>& slot = after->prev ? after->prev->next : head_;
        raw->next = std::move(slot);  // der neue Knoten übernimmt den Rest der Kette ...
        slot = std::move(node);       // ... und wird selbst vom Vorgänger bzw. head_ gehalten
        after->prev = raw;
        ++size_;
    }

    const T& at(std::size_t idx) const {
        check(idx);
        return node_at(idx)->value;
    }

    T pop_front() {
        if (!head_) throw std::out_of_range("list is empty");
        T value = std::move(head_->value);
        head_ = std::move(head_->next);   // alter Kopf wird hier freigegeben
        if (head_) head_->prev = nullptr;
        else tail_ = nullptr;             // letztes Element entfernt: auch tail_ muss weg, sonst hängender Zeiger
        --size_;
        return value;
    }

    T pop_back() {
        if (!tail_) throw std::out_of_range("list is empty");
        if (!tail_->prev) return pop_front();  // nur ein Element
        T value = std::move(tail_->value);
        tail_ = tail_->prev;
        tail_->next.reset();              // gibt den alten Schwanzknoten frei
        --size_;
        return value;
    }

    T erase(std::size_t idx) {
        check(idx);
        if (idx == 0) return pop_front();          // Ränder an die Spezialfälle abgeben,
        if (idx == size_ - 1) return pop_back();   // danach hat der Knoten sicher zwei Nachbarn
        Node* node = node_at(idx);
        T value = std::move(node->value);
        node->next->prev = node->prev;
        node->prev->next = std::move(node->next);  // überschreibt den Besitzer von node: node ist ab hier tot
        --size_;
        return value;
    }

    std::vector<T> to_vector() const {
        std::vector<T> out;
        for (const Node* n = head_.get(); n; n = n->next.get()) out.push_back(n->value);
        return out;
    }

    // Läuft über die prev-Zeiger. Als Probe: fehlt irgendwo ein prev-Zeiger, stimmt nur noch vorwärts.
    std::vector<T> to_vector_reversed() const {
        std::vector<T> out;
        for (const Node* n = tail_; n; n = n->prev) out.push_back(n->value);
        return out;
    }

private:
    // Besitz geht nur in eine Richtung: jeder Knoten besitzt seinen Nachfolger. prev ist ein roher Zeiger.
    // Zwei unique_ptr gegeneinander gehen nicht, zwei shared_ptr gegeneinander wären ein Kreis, der nie frei wird.
    struct Node {
        T value;
        std::unique_ptr<Node> next;
        Node* prev = nullptr;
        explicit Node(T v) : value(std::move(v)) {}
    };

    std::unique_ptr<Node> head_;
    Node* tail_ = nullptr;
    std::size_t size_ = 0;

    // Vom näheren Ende loslaufen: höchstens size/2 Schritte.
    Node* node_at(std::size_t idx) const {
        Node* node;
        if (idx < size_ / 2) {
            node = head_.get();
            for (std::size_t i = 0; i < idx; ++i) node = node->next.get();
        } else {
            node = tail_;
            for (std::size_t i = size_ - 1; i > idx; --i) node = node->prev;
        }
        return node;
    }

    void check(std::size_t idx) const {
        if (idx >= size_) throw std::out_of_range("index out of bounds: " + std::to_string(idx));
    }
};

int main() {
    using Strings = std::vector<std::string>;
    DoublyLinkedList<std::string> list;
    list.push_back("b");
    list.push_back("d");
    list.insert(0, "a");
    list.insert(2, "c");
    list.insert(list.size(), "e");
    assert((list.to_vector() == Strings{"a", "b", "c", "d", "e"}));
    assert((list.to_vector_reversed() == Strings{"e", "d", "c", "b", "a"}));
    assert(list.at(1) == "b" && list.at(3) == "d");

    assert(list.erase(2) == "c");
    assert(list.pop_front() == "a" && list.pop_back() == "e");
    assert((list.to_vector_reversed() == Strings{"d", "b"}));

    list.erase(1);
    list.erase(0);  // letztes Element
    assert(list.size() == 0 && list.to_vector().empty());
    list.push_back("x");  // nach dem Leeren wieder benutzbar
    assert((list.to_vector_reversed() == Strings{"x"}));

    bool thrown = false;
    try { list.at(1); } catch (const std::out_of_range&) { thrown = true; }
    assert(thrown);

    DoublyLinkedList<int> big;  // der Destruktor darf bei langen Listen nicht rekursiv abbauen
    for (int i = 0; i < 500000; ++i) big.push_back(i);
    std::cout << "ok\n";
}

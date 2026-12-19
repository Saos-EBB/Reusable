/*
 * Verkettete Liste, Variante: einfach verkettet (Vorstufe, mit den typischen Fehlern)
 * Wozu:      Kleinste Form der verketteten Liste: jeder Knoten kennt nur seinen Nachfolger (wie std::forward_list).
 *            Zeigt, warum Anhängen und hinten Entfernen hier teuer sind und welche Fehler beim ersten Versuch
 *            fast immer passieren. Das Gegenstück mit prev-Zeiger: verkettete-liste.doppelt.cpp.
 * Ablauf:    1. Knoten mit value und next (unique_ptr: jeder Knoten besitzt seinen Nachfolger).
 *            2. Anhängen: die ganze Kette bis zum letzten Knoten ablaufen (O(n)).
 *            3. Einfügen/Entfernen an idx: den ZEIGER finden, der auf den Knoten idx zeigt (head oder das next
 *               des Vorgängers), und diesen umhängen.
 *            4. Hinten entfernen ist damit nur ein Sonderfall von "entfernen an idx".
 * Herkunft:  eigenes Projekt (privat): LinkedList/src/MyLinkedList.java, LinkedList/src/Node.java (Java)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra verkettete-liste.einfach.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <cassert>
#include <cstddef>
#include <iostream>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>

template <typename T>
class SinglyLinkedList {
public:
    SinglyLinkedList() = default;
    SinglyLinkedList(const SinglyLinkedList&) = delete;
    SinglyLinkedList& operator=(const SinglyLinkedList&) = delete;

    // Einzeln abbauen statt rekursiv (sonst Stack Overflow bei langen Listen).
    ~SinglyLinkedList() {
        while (head_) head_ = std::move(head_->next);
    }

    std::size_t size() const { return size_; }

    // O(n): ohne tail jedes Mal bis ans Ende laufen. n-mal anhängen kostet O(n²).
    void push_back(T value) { insert(size_, std::move(value)); }

    // Einfügen vor dem Element an idx; idx == size heißt anhängen.
    void insert(std::size_t idx, T value) {
        if (idx > size_) throw std::out_of_range("index out of bounds: " + std::to_string(idx));
        // SO NICHT (Java-Original): bis zum Knoten idx laufen und dahinter einfügen; das landet eine Stelle zu
        // weit hinten. Man braucht den Vorgänger. In C++ geht es noch einfacher: link_at liefert den Zeiger,
        // der auf den Knoten idx zeigt. Für idx 0 ist das head_, sonst das next des Vorgängers. Damit fällt
        // der Sonderfall "vorn einfügen" weg.
        std::unique_ptr<Node>& link = link_at(idx);
        auto node = std::make_unique<Node>(std::move(value));
        node->next = std::move(link);  // erst den Rest an den neuen Knoten hängen,
        link = std::move(node);        // dann den Vorgänger umbiegen. Andersherum wäre der Rest freigegeben.
        ++size_;
    }

    // SO NICHT: "idx > size" prüfen; dann ist idx == size erlaubt und dereferenziert einen Nullzeiger.
    // Lesen und Entfernen brauchen ">=", nur Einfügen darf "== size".
    const T& at(std::size_t idx) const {
        check(idx);
        const Node* node = head_.get();
        for (std::size_t i = 0; i < idx; ++i) node = node->next.get();
        return node->value;
    }

    T erase(std::size_t idx) {
        check(idx);
        std::unique_ptr<Node>& link = link_at(idx);
        T value = std::move(link->value);
        link = std::move(link->next);  // der entfernte Knoten wird hier freigegeben
        --size_;
        return value;
    }

    T pop_front() {
        if (!head_) throw std::out_of_range("list is empty");  // Ausnahme statt Konsolenausgabe wie im Original
        return erase(0);
    }

    // O(n): der Zeiger auf den letzten Knoten liegt im vorletzten, und zurücklaufen geht nicht.
    T pop_back() {
        if (!head_) throw std::out_of_range("list is empty");
        return erase(size_ - 1);
    }

    // SO NICHT: vor jedes Element ", " setzen und den Überschuss vorn wieder wegschneiden.
    // SO RICHTIG: Trennzeichen nur, wenn schon ein Element davor steht. Leere Liste ist "[]".
    std::string to_string() const {
        std::ostringstream out;
        out << "[";
        for (const Node* n = head_.get(); n; n = n->next.get()) {
            if (n != head_.get()) out << ", ";
            out << n->value;
        }
        out << "]";
        return out.str();
    }

private:
    struct Node {
        T value;
        std::unique_ptr<Node> next;
        explicit Node(T v) : value(std::move(v)) {}
    };

    // SO NICHT: ein Feld "tail" anlegen und nur in manchen Methoden pflegen (das Original setzte es beim
    // Anhängen nie). In C++ wäre das ein hängender Zeiger. Entweder überall nachführen oder weglassen.
    std::unique_ptr<Node> head_;
    std::size_t size_ = 0;

    std::unique_ptr<Node>& link_at(std::size_t idx) {
        std::unique_ptr<Node>* link = &head_;
        for (std::size_t i = 0; i < idx; ++i) link = &(*link)->next;
        return *link;
    }

    void check(std::size_t idx) const {
        if (idx >= size_) throw std::out_of_range("index out of bounds: " + std::to_string(idx));
    }
};

int main() {
    SinglyLinkedList<int> list;
    assert(list.to_string() == "[]");
    list.push_back(10);
    list.push_back(30);
    list.insert(1, 20);  // genau zwischen 10 und 30
    list.insert(0, 5);
    list.insert(list.size(), 40);
    assert(list.to_string() == "[5, 10, 20, 30, 40]");

    assert(list.erase(2) == 20 && list.pop_back() == 40 && list.pop_front() == 5);
    assert(list.to_string() == "[10, 30]" && list.size() == 2);
    assert(list.erase(1) == 30 && list.pop_back() == 10 && list.size() == 0);

    int thrown = 0;
    try { list.at(0); } catch (const std::out_of_range&) { ++thrown; }
    try { list.pop_back(); } catch (const std::out_of_range&) { ++thrown; }
    assert(thrown == 2);
    std::cout << "ok\n";
}

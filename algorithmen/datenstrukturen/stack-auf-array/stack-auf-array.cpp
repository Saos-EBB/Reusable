/*
 * Stack auf wachsendem Array
 * Wozu:      Stapel (LIFO) für double-Werte, wie ihn ein UPN-Rechner braucht: push, pop, peek und ein Blick auf
 *            tiefere Ebenen, ohne sie zu entfernen.
 * Ablauf:    1. Werte liegen in einem std::vector; das oberste Element steht am Ende.
 *            2. push/pop arbeiten nur am Ende, beides O(1). Der vector wächst von selbst (Verdopplung von Hand:
 *               ../dynamisches-array-verdopplung).
 *            3. peek(i): von oben zählen, also Index size - 1 - i.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyStack.java (Java, hier nach C++ übertragen)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra stack-auf-array.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <cassert>
#include <cstddef>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

class Stack {
public:
    void push(double value) { items_.push_back(value); }

    // std::stack trennt top() und pop(), und beide sind auf leerem Stack undefiniertes Verhalten.
    // Hier liefert pop den Wert und wirft bei leerem Stack. Zwei Fehlerarten: "leer" ist ein falscher Zustand
    // (logic_error), ein falscher Index ein falsches Argument (out_of_range).
    double pop() {
        require_not_empty();
        double top = items_.back();
        items_.pop_back();
        return top;
    }

    double peek() const {
        require_not_empty();
        return items_.back();
    }

    // 0 = oberstes Element, 1 = das darunter.
    double peek(std::size_t index_from_top) const {
        if (index_from_top >= items_.size())
            throw std::out_of_range("invalid index for peek: " + std::to_string(index_from_top));
        return items_[items_.size() - 1 - index_from_top];
    }

    std::size_t size() const { return items_.size(); }
    void clear() { items_.clear(); }

private:
    std::vector<double> items_;

    void require_not_empty() const {
        if (items_.empty()) throw std::logic_error("stack empty");
    }
};

int main() {
    Stack stack;
    stack.push(3);
    stack.push(4);
    stack.push(5);
    assert(stack.peek() == 5 && stack.peek(2) == 3);

    // UPN: "3 4 5 + *" -> 3 * (4 + 5). Achtung: in "a.pop() + a.pop()" ist die Auswertungsreihenfolge der
    // Operanden in C++ nicht festgelegt. Bei + und * egal, bei - und / die Werte erst in Variablen holen.
    double b = stack.pop(), a = stack.pop();
    stack.push(a + b);
    b = stack.pop(); a = stack.pop();
    stack.push(a * b);
    assert(stack.pop() == 27 && stack.size() == 0);

    bool empty_thrown = false, index_thrown = false;
    try { stack.pop(); } catch (const std::logic_error&) { empty_thrown = true; }
    try { stack.peek(0); } catch (const std::out_of_range&) { index_thrown = true; }
    assert(empty_thrown && index_thrown);
    std::cout << "ok\n";
}

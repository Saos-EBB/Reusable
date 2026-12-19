/*
 * Dynamisches Array mit Verdopplung (eigener std::vector)
 * Wozu:      Zeigt, was std::vector intern tut: ein Speicherblock fester Länge, der bei Bedarf durch einen
 *            doppelt so großen ersetzt wird. Im Alltag nimmt man std::vector.
 * Ablauf:    1. Kapazität und Größe getrennt führen.
 *            2. push_back: ist der Block voll, neuen mit doppelter Länge anlegen, umkopieren, alten freigeben.
 *            3. insert: Elemente dahinter von hinten nach vorn nach rechts schieben.
 *            4. erase: Elemente dahinter von vorn nach hinten nach links schieben.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyList.java (Java, hier nach C++ übertragen)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra dynamisches-array-verdopplung.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 */
#include <cassert>
#include <cstddef>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>

class DynamicArray {
public:
    std::size_t size() const { return size_; }
    std::size_t capacity() const { return capacity_; }  // nur für die Demo

    // Amortisiert O(1): Umkopiert wird nur bei 1, 2, 4, 8 ... Elementen, zusammen höchstens 2n Kopien.
    void push_back(double value) {
        if (size_ == capacity_) grow();
        data_[size_++] = value;
    }

    // pos == size ist erlaubt (anhängen), darum "pos > size".
    void insert(std::size_t pos, double value) {
        if (pos > size_) throw std::out_of_range("invalid index: " + std::to_string(pos));
        if (size_ == capacity_) grow();
        // Von hinten nach vorn; vorwärts würde der Wert an pos alle folgenden überschreiben.
        for (std::size_t i = size_; i > pos; --i) data_[i] = data_[i - 1];
        data_[pos] = value;
        ++size_;
    }

    // Lesen: idx == size ist NICHT erlaubt. Ohne Prüfung wäre das in C++ undefiniertes Verhalten, kein Fehler.
    double at(std::size_t idx) const {
        check(idx);
        return data_[idx];
    }

    double erase(std::size_t idx) {
        check(idx);
        double removed = data_[idx];
        for (std::size_t i = idx; i + 1 < size_; ++i) data_[i] = data_[i + 1];  // "i + 1 < size_": size_t ist
        --size_;                                                                // vorzeichenlos, size_-1 liefe über
        return removed;
    }

    // Bei double reicht das. Bei Objekten müssten hier die Destruktoren laufen.
    void clear() { size_ = 0; }

private:
    // unique_ptr<double[]> gibt den Block von selbst frei: kein delete[], kein Leck, wenn grow() wirft.
    // Kopieren der Klasse ist damit automatisch verboten (sonst bräuchte man Kopierkonstruktor und Zuweisung).
    std::size_t capacity_ = 1;  // Startkapazität 1 zeigt die Verdopplung früh
    std::size_t size_ = 0;
    std::unique_ptr<double[]> data_ = std::make_unique<double[]>(capacity_);

    void check(std::size_t idx) const {
        if (idx >= size_) throw std::out_of_range("invalid index: " + std::to_string(idx));
    }

    void grow() {
        auto bigger = std::make_unique<double[]>(capacity_ * 2);
        for (std::size_t i = 0; i < size_; ++i) bigger[i] = data_[i];
        data_ = std::move(bigger);  // der alte Block wird hier freigegeben
        capacity_ *= 2;
    }
};

int main() {
    DynamicArray list;
    for (int i = 1; i <= 5; ++i) list.push_back(i * 10);
    assert(list.size() == 5 && list.capacity() == 8);  // 1 -> 2 -> 4 -> 8

    list.insert(0, 5);
    list.insert(list.size(), 60);
    const double expected[] = {5, 10, 20, 30, 40, 50, 60};
    for (std::size_t i = 0; i < list.size(); ++i) assert(list.at(i) == expected[i]);

    assert(list.erase(1) == 10);
    assert(list.at(1) == 20);

    bool thrown = false;
    try { list.at(list.size()); } catch (const std::out_of_range&) { thrown = true; }
    assert(thrown);

    list.clear();
    assert(list.size() == 0 && list.capacity() == 8);  // clear behält den Speicher
    std::cout << "ok\n";
}

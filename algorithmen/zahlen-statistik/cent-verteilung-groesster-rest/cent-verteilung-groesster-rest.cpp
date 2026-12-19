/*
 * Beträge centgenau verteilen (Methode des größten Rests) (C++-Fassung)
 *
 * Wozu:      Einen Geldbetrag proportional aufteilen (Versandkosten auf Steuersätze, Rabatt auf Positionen),
 *            ohne dass durch Runden ein Cent fehlt oder zu viel ist.
 * Ablauf:    1. Jeden Anteil ganzzahlig ABRUNDEN: total * gewicht / summe.
 *            2. Rest = total minus Summe der abgerundeten Anteile.
 *            3. Die Rest-Cents einzeln an die Teile mit dem größten Divisionsrest geben; bei Gleichstand
 *               gewinnt der kleinere Index.
 *            4. Darauf aufbauend: MwSt aus Brutto herausrechnen, Netto als Differenz.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-invoice.ts (TypeScript-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra cent-verteilung-groesster-rest.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cstdint>
#include <iostream>
#include <map>
#include <numeric>
#include <random>
#include <stdexcept>
#include <vector>

// Geld immer als ganze Cents in einem 64-Bit-Typ, nie als double.
using Cents = std::int64_t;

std::vector<Cents> distribute(Cents total, const std::vector<Cents>& weights) {
    if (total < 0 || std::ranges::any_of(weights, [](Cents w) { return w < 0; })) {
        throw std::invalid_argument("Betrag und Gewichte müssen >= 0 sein");
    }
    if (weights.empty()) {
        if (total != 0) throw std::invalid_argument("Betrag ohne Empfänger");  // ginge sonst verloren
        return {};
    }
    const Cents sum = std::accumulate(weights.begin(), weights.end(), Cents{0});
    std::vector<Cents> parts(weights.size(), 0);
    if (sum == 0) {  // alle Gewichte 0: nicht durch 0 teilen, alles dem ersten Teil geben
        parts[0] = total;
        return parts;
    }

    std::vector<Cents> remainders(weights.size());
    Cents rest = total;
    for (std::size_t i = 0; i < weights.size(); ++i) {
        // Überlauf von int64 ist undefiniertes Verhalten und fällt nicht auf. Bei Cent-Beträgen
        // reicht der Platz (9e18); für große Faktoren __int128 nehmen oder vorher prüfen.
        const Cents product = total * weights[i];
        parts[i] = product / sum;  // für nichtnegative Zahlen ist "/" das Abrunden
        remainders[i] = product % sum;
        rest -= parts[i];
    }

    std::vector<std::size_t> order(weights.size());
    std::iota(order.begin(), order.end(), std::size_t{0});
    // Größter Rest zuerst, bei Gleichstand der kleinere Index. std::sort ist nicht stabil, deshalb
    // gehört der Index ausdrücklich in den Vergleich.
    std::ranges::sort(order, [&](std::size_t a, std::size_t b) {
        return remainders[a] != remainders[b] ? remainders[a] > remainders[b] : a < b;
    });
    for (Cents k = 0; k < rest; ++k) ++parts[order[static_cast<std::size_t>(k)]];
    return parts;
}

// MwSt-Anteil im Bruttobetrag: brutto * satz / (100 + satz), kaufmännisch gerundet, ohne double.
Cents vat_of(Cents gross, int rate_percent) {
    const Cents divisor = 100 + rate_percent;
    return (2 * gross * rate_percent + divisor) / (2 * divisor);  // ganzzahlig "halb aufrunden"
}

struct Line {
    Cents gross;
    int vat_rate;
};
struct VatRow {
    int rate;
    Cents gross, net, vat;
    bool operator==(const VatRow&) const = default;
};

// Versand ist Nebenleistung und teilt sich im Verhältnis der Warenwerte auf die Steuersätze auf.
std::vector<VatRow> vat_breakdown(const std::vector<Line>& lines, Cents shipping) {
    std::map<int, Cents, std::greater<>> gross_by_rate;  // höchster Satz zuerst, feste Reihenfolge
    for (const auto& line : lines) gross_by_rate[line.vat_rate] += line.gross;

    std::vector<Cents> weights;
    for (const auto& [rate, gross] : gross_by_rate) weights.push_back(gross);
    const auto shares = distribute(shipping, weights);

    std::vector<VatRow> rows;
    std::size_t i = 0;
    for (const auto& [rate, goods] : gross_by_rate) {
        const Cents gross = goods + shares[i++];
        const Cents vat = vat_of(gross, rate);
        // Netto NIE getrennt runden, sondern als Differenz bilden: nur so gilt netto + mwst = brutto.
        rows.push_back({rate, gross, gross - vat, vat});
    }
    return rows;
}

static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

int main() {
    using V = std::vector<Cents>;
    check(distribute(100, {1, 1, 1}) == V{34, 33, 33}, "ein Drittel");
    check(distribute(10, {1, 1, 1, 1}) == V{3, 3, 2, 2}, "Gleichstand: kleinere Indizes zuerst");
    check(distribute(490, {1000, 0}) == V{490, 0}, "Gewicht 0");
    check(distribute(7, {0, 0}) == V{7, 0}, "Summe 0");
    check(distribute(0, {1, 2}) == V{0, 0}, "nichts zu verteilen");

    std::mt19937 rng(12345);  // fester Seed: der Test ist wiederholbar
    for (int run = 0; run < 2000; ++run) {
        V weights(1 + rng() % 6);
        for (auto& w : weights) w = rng() % 5000;
        const Cents total = rng() % 100000;
        const auto parts = distribute(total, weights);
        check(std::accumulate(parts.begin(), parts.end(), Cents{0}) == total, "Summe geht auf");
    }

    check(vat_of(1190, 19) == 190, "19 % aus 11,90 brutto");
    const auto rows = vat_breakdown({{1000, 19}, {500, 7}}, 490);
    check(rows == std::vector<VatRow>{{19, 1327, 1115, 212}, {7, 663, 620, 43}}, "Versand anteilig");
    std::cout << "ok\n";
}

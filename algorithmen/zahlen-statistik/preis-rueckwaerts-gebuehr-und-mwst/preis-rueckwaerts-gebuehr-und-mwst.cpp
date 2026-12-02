/*
 * Preis rückwärts rechnen: Wunschbetrag rein, Verkaufspreis raus (nach Zahlungsgebühr und MwSt), dazu der
 * effektive Stundenlohn (C++-Fassung)
 *
 * Wozu:      Kosten und Wunsch-Stundenlohn sind bekannt; gesucht ist der Bruttopreis, bei dem nach MwSt und
 *            Zahlungsgebühr (Prozent plus Fixbetrag) genau das übrig bleibt. Umgekehrt: Was bleibt bei einem
 *            festen Preis pro Stunde?
 * Ablauf:    1. Netto-Wunsch = (Material + Arbeitszeit * Stundenlohn + Verpackung) * (1 + Aufschlag).
 *            2. Vom Preis p bleibt p / (1 + v) - (p * g + fix); nach p aufgelöst:
 *               p = (Netto + fix) / (1 / (1 + v) - g), dann auf den Rundungsschritt aufrunden.
 *            3. Aufschlüsselung eines festen Preises bis zum effektiven Stundenlohn.
 *            Alles in Cent.
 * Herkunft:  myWebLib: skeletons/s3-shop/frontend/lib/price-calc.ts (TypeScript, hier nach C++ übertragen;
 *            Vorschlagsformel exakt umgekehrt statt MwSt vor der Gebühr)
 * Braucht:   nichts (C++17; geprüft mit g++ 16).
 * Starten:   g++ -std=c++17 -Wall -Wextra preis-rueckwaerts-gebuehr-und-mwst.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-12-02 mit g++ -std=c++17 -Wall -Wextra (ohne Warnung) und Ausführen; Ausgabe
 *            zeichengleich mit der TypeScript- und Python-Fassung
 *
 * Gebührensätze sind Beispielwerte: den eigenen Vertrag eintragen. Kleinunternehmer ohne MwSt: vatPct = 0.
 */
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>

struct Fee {
    double pct;
    long fixedCents;
};

struct PriceInput {
    long materialCents;
    long minutes;
    long hourlyCents; // gewünschter Stundenlohn
    long packagingCents;
    double marginPct; // Aufschlag für Rücklagen (Werkzeug, Ausschuss, Proben)
};

// Wie Math.round in JS (halb nach oben). std::round rundet halb von der Null weg, bei negativen Werten anders.
long jsRound(double x) { return static_cast<long>(std::floor(x + 0.5)); }

long laborCents(const PriceInput& c) { return jsRound(c.minutes / 60.0 * c.hourlyCents); }

/** Was vom Preis netto übrig bleiben soll. */
double targetNetCents(const PriceInput& c) {
    return (c.materialCents + laborCents(c) + c.packagingCents) * (1 + c.marginPct / 100);
}

/** Was von einem Bruttopreis nach MwSt und Gebühr bleibt (ungerundet). */
double keptCents(double price, double vatPct, const Fee& fee) {
    return price / (1 + vatPct / 100) - (price * fee.pct / 100 + fee.fixedCents);
}

/** Kleinster Preis (aufgerundet auf stepCents), bei dem mindestens der Netto-Wunsch bleibt. */
long suggestPrice(const PriceInput& c, double vatPct, const Fee& fee, long stepCents = 100) {
    double keepShare = 1 / (1 + vatPct / 100) - fee.pct / 100;
    if (!(keepShare > 0)) throw std::range_error("Gebühr und MwSt fressen den ganzen Preis");
    double exact = (targetNetCents(c) + fee.fixedCents) / keepShare;
    // 1e-9: 1500.0000000001 nicht auf 1600 heben
    return static_cast<long>(std::ceil(exact / stepCents - 1e-9)) * stepCents;
}

struct Breakdown {
    long fees, vat, material, packaging;
    long labor;   // tatsächlich für die Arbeit, höchstens wie geplant
    long reserve; // was darüber hinaus bleibt
    std::optional<long> effectiveHourlyCents; // leer ohne Arbeitszeit
};

Breakdown breakdown(const PriceInput& c, long priceCents, double vatPct, const Fee& fee) {
    long fees = jsRound(priceCents * fee.pct / 100 + fee.fixedCents);
    long vat = jsRound(priceCents - priceCents / (1 + vatPct / 100));
    long forWork = priceCents - fees - vat - c.materialCents - c.packagingCents;
    long planned = laborCents(c);
    Breakdown b{fees, vat, c.materialCents, c.packagingCents,
                std::max(0L, std::min(planned, forWork)), std::max(0L, forWork - planned), std::nullopt};
    if (c.minutes > 0) b.effectiveHourlyCents = jsRound(forWork / (c.minutes / 60.0));
    return b;
}

// --- Demo und Prüfungen --------------------------------------------------------------------------------
void check(bool condition, const std::string& what) {
    if (!condition) throw std::runtime_error("Prüfung fehlgeschlagen: " + what);
}

std::string euro(double cents) {
    char buf[64];
    std::snprintf(buf, sizeof buf, "%.2f", cents / 100);
    std::string s = buf;
    std::replace(s.begin(), s.end(), '.', ',');
    return s + " €";
}

int main() {
    const Fee FEE{1.5, 25}; // Beispielwert
    const PriceInput item{840, 75, 1800, 150, 10};
    const double VAT = 19;

    double net = targetNetCents(item);
    long price = suggestPrice(item, VAT, FEE);
    std::cout << "Netto-Wunsch " << euro(net) << " -> Preis " << euro(price) << " (bleibt "
              << euro(keptCents(price, VAT, FEE)) << ")\n";
    check(keptCents(price, VAT, FEE) >= net, "beim Vorschlag bleibt mindestens der Wunsch");
    check(keptCents(price - 100, VAT, FEE) < net, "ein Euro weniger reicht nicht (kleinster Preis)");
    long exact = suggestPrice(item, VAT, FEE, 1);
    check(std::abs(keptCents(exact, VAT, FEE) - net) < 1, "auf den Cent genau umgekehrt");

    // Die Formel aus der Quelle: MwSt auf den Betrag vor der Gebühr. Ohne Aufrunden bleibt zu wenig.
    double naive = (net * (1 + VAT / 100) + FEE.fixedCents) / (1 - FEE.pct / 100);
    std::cout << "ohne Rundung: exakt " << euro(exact) << ", Quell-Formel " << euro(jsRound(naive)) << " (bleibt "
              << euro(keptCents(naive, VAT, FEE)) << ")\n";
    check(keptCents(naive, VAT, FEE) < net, "Quell-Formel liegt knapp darunter");

    for (long p : {price, 3500L, 2500L}) {
        Breakdown b = breakdown(item, p, VAT, FEE);
        std::cout << euro(p) << ": Gebühr " << euro(b.fees) << ", MwSt " << euro(b.vat) << ", Arbeit "
                  << euro(b.labor) << ", Rücklage " << euro(b.reserve) << ", Stundenlohn "
                  << euro(*b.effectiveHourlyCents) << "\n";
    }
    check(*breakdown(item, price, VAT, FEE).effectiveHourlyCents >= item.hourlyCents,
          "beim Vorschlag mindestens der Wunsch-Stundenlohn");
    check(*breakdown(item, 2500, VAT, FEE).effectiveHourlyCents < item.hourlyCents, "zu billig: weniger pro Stunde");
    PriceInput noTime = item;
    noTime.minutes = 0;
    check(!breakdown(noTime, 2500, VAT, FEE).effectiveHourlyCents, "ohne Arbeitszeit kein Stundenlohn");
    PriceInput nothing = noTime;
    nothing.materialCents = 0;
    nothing.packagingCents = 0;
    check(suggestPrice(nothing, 0, Fee{0, 0}) == 0, "nichts kostet nichts");
    std::cout << "ok\n";
}

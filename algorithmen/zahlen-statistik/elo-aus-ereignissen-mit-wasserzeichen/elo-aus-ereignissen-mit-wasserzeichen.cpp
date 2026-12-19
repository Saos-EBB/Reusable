/*
 * Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (C++-Fassung, ohne Datenbank)
 *
 * Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick ändern, sondern alle paar Minuten in einem Lauf aus
 *            den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt sich, bis wohin
 *            schon gezählt wurde: nichts doppelt, nichts vergessen.
 * Ablauf:    1. Fenster (letzter Lauf, jetzt] bestimmen.
 *            2. Ereignisse im Fenster holen.
 *            3. Änderung je Spieler nach der Elo-Formel summieren, mit den Wertungen zu Beginn des Laufs.
 *            4. Gerundete Änderungen auf einmal anwenden (nie unter 0).
 *            5. Wasserzeichen auf "jetzt" setzen.
 * Herkunft:  eigenes Projekt (privat): backend/league/services.py (Python/Django-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13). Rechenkern und Fensterlogik im Speicher; mit einer
 *            Datenbank gehören Schritt 1 bis 5 in EINE Transaktion mit gesperrter Wasserzeichen-Zeile
 *            (SELECT ... FOR UPDATE), siehe die .sql-Datei daneben.
 * Starten:   g++ -std=c++20 -Wall -Wextra elo-aus-ereignissen-mit-wasserzeichen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <map>
#include <optional>
#include <vector>

enum class Kind { Like, Superlike, Skip, Win };

using PlayerId = std::int64_t;
using Seconds = std::int64_t;  // Zeitpunkt als Sekunden seit einem festen Nullpunkt

// Bei Win ist giver der Verlierer und receiver der Gewinner; so passen alle Arten in eine Form.
struct RatingEvent {
    Seconds at;
    PlayerId giver;
    PlayerId receiver;
    Kind kind;
};

struct Config {
    double k = 16;       // Gewicht für like/skip
    double k_win = 24;   // Gewicht für Siege
    Seconds first_window = 15 * 60;
};

// Erwartungswert des Empfängers gegen den Geber (0..1); gleiche Wertung -> 0.5.
double expected(double giver, double receiver) { return 1.0 / (1.0 + std::pow(10.0, (giver - receiver) / 400.0)); }

// Reine Funktion ohne Zustand. Gerechnet wird mit den Wertungen zu BEGINN des Laufs, deshalb ist die
// Reihenfolge der Ereignisse egal. std::map statt unordered_map: feste Durchlaufreihenfolge.
std::map<PlayerId, double> compute_deltas(const std::vector<RatingEvent>& events,
                                          const std::map<PlayerId, int>& rating, const Config& cfg) {
    std::map<PlayerId, double> delta;
    for (const auto& ev : events) {
        const auto giver = rating.find(ev.giver);
        const auto receiver = rating.find(ev.receiver);
        if (giver == rating.end() || receiver == rating.end()) continue;  // gelöschte Konten überspringen
        const double e = expected(giver->second, receiver->second);
        switch (ev.kind) {
            case Kind::Skip:
                delta[ev.receiver] -= cfg.k * e;  // ein erwarteter Korb kostet wenig
                break;
            case Kind::Win: {  // Nullsummenspiel: der Verlierer zahlt den Gewinn
                const double gain = cfg.k_win * (1 - e);
                delta[ev.receiver] += gain;
                delta[ev.giver] -= gain;
                break;
            }
            case Kind::Like:
                delta[ev.receiver] += cfg.k * (1 - e);
                break;
            case Kind::Superlike:
                delta[ev.receiver] += cfg.k * (1 - e) * 2;
                break;
        }
    }
    return delta;
}

class RatingJob {
public:
    explicit RatingJob(Config cfg) : cfg_(cfg) {}

    std::map<PlayerId, int> ratings;
    std::vector<RatingEvent> events;

    // Ein Lauf; gibt zurück, wie viele Wertungen sich geändert haben.
    int run(Seconds now) {
        const Seconds since = watermark_.value_or(now - cfg_.first_window);
        // Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
        if (now <= since) return 0;
        std::vector<RatingEvent> window;
        // Links offen (>), rechts geschlossen (<=): ein Ereignis genau auf der Grenze gehört zu genau einem Lauf.
        std::ranges::copy_if(events, std::back_inserter(window),
                             [&](const RatingEvent& ev) { return ev.at > since && ev.at <= now; });

        int changed = 0;
        // compute_deltas ist fertig, bevor die erste Wertung geändert wird.
        for (const auto& [id, raw] : compute_deltas(window, ratings, cfg_)) {
            const long delta = std::lround(raw);  // erst summieren, dann einmal runden
            if (delta == 0) continue;
            int& rating = ratings[id];
            rating = static_cast<int>(std::max(0L, rating + delta));
            ++changed;
        }
        // Erst nach dem erfolgreichen Anwenden weiterschieben (in der Datenbank: dieselbe Transaktion).
        watermark_ = now;
        return changed;
    }

private:
    Config cfg_;
    std::optional<Seconds> watermark_;  // "Ereignisse bis hierher sind gezählt"
};

static void check(bool condition, const char* what) {
    if (!condition) {
        std::cerr << "FEHLER: " << what << '\n';
        std::exit(1);
    }
}

int main() {
    const Seconds t0 = 1'000'000;  // feste Zeiten: die Demo rechnet immer gleich
    RatingJob job{Config{}};
    for (PlayerId id = 1; id <= 6; ++id) job.ratings[id] = 1000;
    job.events = {
        {t0 - 300, 2, 1, Kind::Like},
        {t0 - 240, 3, 4, Kind::Skip},
        {t0 - 180, 4, 2, Kind::Superlike},
        {t0 - 120, 6, 5, Kind::Win},   // 5 schlägt 6
        {t0, 2, 3, Kind::Like},        // genau auf der Grenze des ersten Laufs
        {t0 + 300, 1, 3, Kind::Like},  // gehört erst zum nächsten Lauf
        {t0 - 3600, 1, 6, Kind::Like}, // vor dem ersten Fenster: zählt nie
    };

    check(expected(1000, 1000) == 0.5, "gleiche Wertung");
    check(16 * (1 - expected(1400, 1000)) > 16 * (1 - expected(600, 1000)), "Zuspruch von oben zählt mehr");

    check(job.run(t0) == 6, "erster Lauf");
    check(job.ratings == std::map<PlayerId, int>{{1, 1008}, {2, 1016}, {3, 1008}, {4, 992}, {5, 1012}, {6, 988}},
          "Wertungen nach Lauf 1");
    check(job.run(t0) == 0, "leeres Fenster: nichts doppelt");
    check(job.run(t0 + 900) == 1, "nur das neue Ereignis");
    check(job.run(t0 + 300) == 0, "älterer Zeitpunkt: Wasserzeichen wandert nicht zurück");
    check(job.ratings[3] == 1016, "Grenz-Ereignis nicht doppelt");

    // Zehn Körbe gegen eine Wertung von 3: rechnerisch -80, die Wertung bleibt bei 0 stehen.
    job.ratings[4] = 3;
    job.ratings[7] = 0;
    for (int i = 0; i < 10; ++i) job.events.push_back({t0 + 1200, 7, 4, Kind::Skip});
    job.run(t0 + 1800);
    check(job.ratings[4] == 0, "nie unter 0");
    std::cout << "ok\n";
}

/*
 * Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (C++-Fassung)
 *
 * Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht, Abschlussbericht,
 *            Nachauswertung). Damit alle dieselben Zahlen zeigen, gibt es EINE festgelegte Rechenregel,
 *            die in jeder Sprache genau so umgesetzt wird.
 * Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
 *               (5xx und 0 = keine Verbindung/Timeout).
 *            2. Dauern aufsteigend sortieren.
 *            3. Perzentil p: Element bei Index n * p / 100 (ganzzahlig), geklemmt auf n - 1. Leere Liste -> 0.
 *            4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
 *            5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/summary.cpp, engine/cpp/src/summary.hpp; Gegenstücke
 *            engine/dashboard/lib/aggregator.js und engine/login-capacity.sh
 * Braucht:   nichts (C++20; geprüft mit g++ 13).
 * Starten:   g++ -std=c++20 -Wall -Wextra perzentile-und-fehlerklassen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <cstdio>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

// Ein gemessener Request. status 0 = keine Antwort (curl schreibt dafür "000").
struct Sample {
    int status;
    long duration_ms;
};

enum class StatusClass { Success, Rejected, Error };

// 4xx ist bei einem Lasttest eine richtige Antwort eines gesunden Servers und kein Fehler.
// Im Original zählte die C++-Fassung 1xx/3xx stillschweigend als Erfolg, die JS-Fassung als Fehler:
// genau solche Abweichungen verhindert eine gemeinsame, ausgeschriebene Regel.
StatusClass classify_status(int status) {
    if (status >= 200 && status < 300) return StatusClass::Success;
    if (status >= 400 && status < 500) return StatusClass::Rejected;
    return StatusClass::Error;
}

// Ganzzahlig rechnen (n * 95 / 100), nicht size_t(n * 0.95): Gleitkomma liegt bei manchen
// Prozentwerten knapp daneben (100 * 0.57 = 56.99999999999999).
long percentile(const std::vector<long>& sorted, std::size_t percent) {
    if (sorted.empty()) return 0;
    return sorted[std::min(sorted.size() - 1, sorted.size() * percent / 100)];
}

struct Summary {
    std::size_t n = 0, ok = 0, rejected = 0, errors = 0;
    double error_rate = 0;  // 0..1
    long avg = 0, p50 = 0, p95 = 0, max = 0;
};

Summary summarize(const std::vector<Sample>& samples) {
    Summary s;
    s.n = samples.size();
    std::vector<long> durations;
    durations.reserve(samples.size());
    for (const Sample& sample : samples) {
        durations.push_back(sample.duration_ms);
        switch (classify_status(sample.status)) {
            case StatusClass::Success: ++s.ok; break;
            case StatusClass::Rejected: ++s.rejected; break;
            case StatusClass::Error: ++s.errors; break;
        }
    }
    if (s.n == 0) return s;  // alle Kennzahlen bleiben 0, keine Division durch 0

    std::ranges::sort(durations);
    const long sum = std::accumulate(durations.begin(), durations.end(), 0L);
    const long n = static_cast<long>(s.n);
    s.error_rate = static_cast<double>(s.errors) / static_cast<double>(s.n);
    s.avg = (2 * sum + n) / (2 * n);  // ganzzahlig "halb aufrunden", wie Math.round in JavaScript
    s.p50 = percentile(durations, 50);
    s.p95 = percentile(durations, 95);
    s.max = durations.back();
    return s;
}

// Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle:
// F1, %.1f und toFixed runden je Sprache verschieden (6.25 -> 6.3 oder 6.2), das macht die Zeilen unvergleichbar.
std::string percent_text(std::size_t errors, std::size_t n) {
    const std::size_t tenths = n == 0 ? 0 : (2 * errors * 1000 + n) / (2 * n);
    return std::to_string(tenths / 10) + "." + std::to_string(tenths % 10);
}

// Eine Zeile in festem Format: die Ausgaben aller Sprachfassungen lassen sich per diff vergleichen.
std::string format_summary(const Summary& s) {
    char buffer[200];
    std::snprintf(buffer, sizeof buffer, "n=%zu ok=%zu rejected=%zu errors=%zu error_rate=%s avg=%ld p50=%ld p95=%ld max=%ld",
                  s.n, s.ok, s.rejected, s.errors, percent_text(s.errors, s.n).c_str(), s.avg, s.p50, s.p95, s.max);
    return buffer;
}

// Dieselben 20 Messwerte wie in allen anderen Sprachfassungen.
std::vector<Sample> sample_rows() {
    std::vector<Sample> rows;
    for (int i = 1; i <= 20; ++i) {
        int status = 200;
        if (i % 10 == 0) status = 500;
        else if (i == 7) status = 0;
        else if (i % 4 == 1) status = 404;
        rows.push_back({status, (i * 7) % 20 + 1});  // 1..20 in gemischter Reihenfolge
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
    const std::string line = format_summary(summarize(sample_rows()));
    std::cout << line << '\n';
    check(line == "n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20", "Summary-Zeile");
    check(format_summary(summarize({})) == "n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0",
          "leere Liste");
    check(percent_text(1, 16) == "6.3" && percent_text(2, 3) == "66.7", "6,25 Prozent wie in allen Fassungen");
    check(classify_status(302) == StatusClass::Error && classify_status(429) == StatusClass::Rejected, "Klassen");
    check(percentile({42}, 95) == 42, "ein Wert: Index wird geklemmt");
    std::cout << "ok\n";
}

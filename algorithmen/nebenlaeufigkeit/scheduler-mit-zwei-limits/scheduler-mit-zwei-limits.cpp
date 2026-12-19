/*
 * Ein Scheduler für zwei gekoppelte Limits ohne Verhungern
 * Wozu:      Aufgaben laufen parallel, aber höchstens N insgesamt UND höchstens M von einer teuren Sorte
 *            (hier: "browser"). Zwei getrennte Semaphoren hintereinander lösen das nicht: eine Aufgabe hält
 *            dann den knappen Browser-Platz, während sie auf einen Gesamt-Platz wartet, und sperrt damit
 *            andere aus, die sofort laufen könnten.
 * Ablauf:    1. Alle Aufgaben starten sofort als eigener Thread, jede legt zuerst einen Slot an.
 *            2. Unter einem Mutex werden BEIDE Limits geprüft; belegt wird nur, wenn beide frei sind.
 *            3. Geht es nicht: condition_variable::wait mit Prädikat.
 *            4. Der Destruktor des Slots gibt frei (auch bei einer Exception) und weckt mit notify_all.
 *            5. Jedes future wird einzeln abgeholt; ein Fehler stoppt die anderen nicht.
 *            6. Erst danach wird der Reihe nach dedupliziert.
 * Herkunft:  eigenes Projekt (privat): lib/scrape-runner.ts; eigenes Projekt (privat)/tools/scrape-to-mail: lib/scrape-runner.ts
 *            (dort TypeScript mit Promises)
 * Braucht:   C++17 oder neuer, -pthread. Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra -pthread scheduler-mit-zwei-limits.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra -pthread ... && ./demo
 */
#include <algorithm>
#include <atomic>
#include <cassert>
#include <chrono>
#include <condition_variable>
#include <future>
#include <iostream>
#include <map>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

class TwoLimitScheduler {
public:
    TwoLimitScheduler(int max_concurrent, int max_browsers) : max_concurrent_(max_concurrent), max_browsers_(max_browsers) {}

    // RAII: der Platz hängt an der Lebensdauer des Slots. Verlässt die Aufgabe ihren Block, egal ob normal
    // oder per Exception, wird freigegeben. Ein vergessenes release kann es so nicht geben.
    class Slot {
    public:
        Slot(TwoLimitScheduler& scheduler, bool is_browser) : scheduler_(scheduler), is_browser_(is_browser) {
            std::unique_lock lock(scheduler_.mutex_);
            // wait mit Prädikat ist die while-Schleife: nach jedem Wecken (auch einem grundlosen) wird neu
            // geprüft, und Prüfen und Belegen passieren unter demselben Lock.
            scheduler_.changed_.wait(lock, [&] {
                return scheduler_.active_ < scheduler_.max_concurrent_ &&
                       !(is_browser_ && scheduler_.active_browsers_ >= scheduler_.max_browsers_);
            });
            scheduler_.active_++;
            if (is_browser_) scheduler_.active_browsers_++;
        }
        ~Slot() {
            {
                std::lock_guard lock(scheduler_.mutex_);
                scheduler_.active_--;
                if (is_browser_) scheduler_.active_browsers_--;
            }
            // notify_all, nicht notify_one: der eine Geweckte könnte ein Browser-Auftrag sein, der wegen des
            // Browser-Limits nicht darf. Dann bliebe der freie Platz ungenutzt.
            scheduler_.changed_.notify_all();
        }
        Slot(const Slot&) = delete;  // ein kopierter Slot würde doppelt freigeben
        Slot& operator=(const Slot&) = delete;

    private:
        TwoLimitScheduler& scheduler_;
        bool is_browser_;
    };

private:
    const int max_concurrent_;
    const int max_browsers_;
    int active_ = 0;
    int active_browsers_ = 0;
    std::mutex mutex_;
    std::condition_variable changed_;
};

// ---- Demo ----
struct Item {
    std::string id;
    std::string source;
};

static std::atomic<int> g_running{0}, g_running_browsers{0}, g_peak{0}, g_peak_browsers{0};

static void raise_peak(std::atomic<int>& peak, int value) {
    int seen = peak.load();
    while (value > seen && !peak.compare_exchange_weak(seen, value)) {}
}

static std::vector<Item> scrape(const std::string& name, bool is_browser, const std::vector<std::string>& ids, bool fail) {
    raise_peak(g_peak, ++g_running);
    if (is_browser) raise_peak(g_peak_browsers, ++g_running_browsers);
    std::this_thread::sleep_for(std::chrono::milliseconds(5));  // steht für die eigentliche Arbeit
    --g_running;
    if (is_browser) --g_running_browsers;
    if (fail) throw std::runtime_error(name + " nicht erreichbar");
    std::vector<Item> items;
    for (const std::string& id : ids) items.push_back({id, name});
    return items;
}

struct Source {
    std::string name;
    bool is_browser;
    std::vector<std::string> ids;
    bool fail = false;
};

int main() {
    const std::vector<Source> sources = {
        {"browser-a", true, {"1", "2"}}, {"browser-b", true, {"2", "3"}}, {"http-a", false, {"3", "4"}},
        {"http-b", false, {}, true},     {"browser-c", true, {"5"}},      {"http-c", false, {"1"}},
    };
    TwoLimitScheduler scheduler(2, 1);

    std::vector<std::future<std::vector<Item>>> futures;
    for (const Source& s : sources) {
        // std::launch::async erzwingen: ohne die Angabe darf std::async die Arbeit bis zum get() aufschieben,
        // dann liefe alles nacheinander.
        futures.push_back(std::async(std::launch::async, [&scheduler, &s] {
            TwoLimitScheduler::Slot slot(scheduler, s.is_browser);
            return scrape(s.name, s.is_browser, s.ids, s.fail);
        }));
    }

    // Zusammenführen erst NACH der Arbeit und der Reihe nach in einem Thread: die Map braucht keinen Schutz,
    // und zwei Quellen können nicht um dieselbe ID rennen.
    std::map<std::string, std::string> store;  // id -> Quelle
    int failed = 0;
    for (std::size_t i = 0; i < futures.size(); i++) {
        // Jedes get() für sich abfangen: get() wirft die Exception der Aufgabe erneut. Ein gemeinsames try
        // um die Schleife würde beim ersten Fehler die übrigen Ergebnisse verlieren.
        try {
            for (const Item& item : futures[i].get()) store.emplace(item.id, item.source);  // emplace überschreibt nicht
        } catch (const std::runtime_error&) {
            failed++;
        }
    }

    assert(g_peak.load() == 2);           // Gesamtlimit ausgenutzt, nie überschritten
    assert(g_peak_browsers.load() == 1);  // nie zwei Browser gleichzeitig
    assert(failed == 1);
    assert(store.size() == 5);
    assert(store.at("1") == "browser-a");  // die erste Quelle in der Liste gewinnt
    std::cout << "ok\n";
}

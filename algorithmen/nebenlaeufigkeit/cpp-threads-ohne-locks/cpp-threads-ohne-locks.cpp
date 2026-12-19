/*
 * C++-Threads ohne Mutex: eigener Kontext pro Thread, zwei Atomics, Auswertung nach join
 * Wozu:      Mehrere Threads erledigen dieselbe Art Arbeit (hier: Messungen erzeugen und mitschreiben) und
 *            sollen sich nicht gegenseitig ausbremsen. Statt gemeinsame Daten mit einem Mutex zu schützen,
 *            bekommt jeder Thread alles, was er anfasst, für sich allein. Geteilt wird nur, was in ein
 *            einzelnes Atomic passt.
 * Ablauf:    1. main legt pro Thread einen WorkerContext an: Nummer, Zeiger auf die (nur gelesene) Konfig,
 *               eigene CSV-Datei, eigener Vektor für Messwerte.
 *            2. Geteilt sind genau zwei Atomics: Stopp-Flag (Strg+C) und Zähler fertiger Aufträge.
 *            3. Jeder Thread arbeitet nur auf seinem Kontext und zählt am Ende sich selbst als "fertig" ab.
 *            4. main zeigt währenddessen den Fortschritt (liest nur die Atomics).
 *            5. Erst nach join() liest main die Messwerte aller Kontexte und wertet aus.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/main.cpp, engine/cpp/src/worker.hpp, engine/cpp/src/logs.hpp,
 *            engine/cpp/src/logs.cpp
 * Braucht:   C++17 oder neuer, POSIX (localtime_r, sigaction), -pthread. Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra -pthread cpp-threads-ohne-locks.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra -pthread ... && ./demo
 */
#include <atomic>
#include <cassert>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

// ---- Der gesamte geteilte Zustand ----
// Mehr teilen sich die Threads nicht. Beides sind einzelne Werte, für die ein Atomic reicht. Sobald zwei
// Werte ZUSAMMEN stimmen müssen (z. B. Summe und Anzahl für einen Mittelwert), reicht das nicht mehr:
// dann entweder Mutex oder, wie hier, pro Thread sammeln und nach join zusammenzählen.
static std::atomic<bool> g_stop{false};
static std::atomic<long> g_total_done{0};

// Ein Signal-Handler darf fast nichts: kein printf, kein new, kein Mutex. Ein lock-freies Atomic zu setzen
// ist erlaubt. Die Threads fragen das Flag in ihrer Schleife ab und hören von selbst auf.
static_assert(std::atomic<bool>::is_always_lock_free);
static void on_sigint(int) { g_stop.store(true); }

static void install_sigint_handler() {
    struct sigaction action {};
    action.sa_handler = on_sigint;
    sigaction(SIGINT, &action, nullptr);
}

struct Config {  // wird vor dem Start gefüllt und danach von allen nur noch gelesen: das ist ohne Schutz sicher
    int threads = 4;
    int jobs_per_thread = 50;
};

struct Sample {
    int status;
    long duration_us;
};

// Alles, was nur einem Thread gehört. main legt es an, der Thread arbeitet darauf, main liest samples erst
// nach join(). Dadurch gibt es nie zwei gleichzeitige Zugriffe, und kein Lock ist nötig.
struct WorkerContext {
    int index = 0;
    const Config* cfg = nullptr;
    std::FILE* csv = nullptr;     // nur dieser Thread schreibt hinein
    std::vector<Sample> samples;
};

// Ortszeit mit Offset: 2026-10-22T03:17:25+02:00
static std::string iso_timestamp(std::time_t when) {
    std::tm local{};
    localtime_r(&when, &local);  // localtime() ohne _r gibt einen Zeiger auf EINEN gemeinsamen Puffer zurück:
                                 // zwei Threads überschreiben sich dort gegenseitig.
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S%z", &local);
    std::string s = buf;
    s.insert(s.size() - 2, ":");  // strftime liefert +0200, ISO 8601 verlangt +02:00
    return s;
}

static void worker_loop(WorkerContext& ctx) {
    for (int i = 0; i < ctx.cfg->jobs_per_thread && !g_stop.load(); i++) {
        auto begin = std::chrono::steady_clock::now();
        std::this_thread::sleep_for(std::chrono::microseconds(200));  // steht für die eigentliche Arbeit
        long us = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - begin).count();

        ctx.samples.push_back({200, us});
        std::fprintf(ctx.csv, "%s,%d,%03d,%ld\n", iso_timestamp(std::time(nullptr)).c_str(), ctx.index, 200, us);
        // Nach jeder Zeile flushen, damit ein mitlesendes Programm (Dashboard, tail -f) die Zeile sofort
        // sieht. Kostet einen Systemaufruf pro Zeile; bei sehr hohen Raten seltener flushen.
        std::fflush(ctx.csv);
        g_total_done.fetch_add(1);
    }
}

int main() {
    Config cfg;
    namespace fs = std::filesystem;
    fs::path log_dir = fs::temp_directory_path() / ("threads-demo-" + std::to_string(std::time(nullptr)));
    fs::create_directories(log_dir);

    install_sigint_handler();

    // Der Vektor bekommt seine endgültige Größe, BEVOR ein Thread startet. Die Threads halten Referenzen auf
    // die Elemente; ein späteres push_back könnte umkopieren und die Referenzen ungültig machen.
    std::vector<WorkerContext> workers(cfg.threads);
    for (int i = 0; i < cfg.threads; i++) {
        workers[i].index = i;
        workers[i].cfg = &cfg;
        workers[i].csv = std::fopen((log_dir / ("worker_" + std::to_string(i) + ".csv")).c_str(), "w");
        if (workers[i].csv == nullptr) {
            std::fprintf(stderr, "kann CSV für Thread %d nicht anlegen\n", i);
            return 1;
        }
    }

    std::atomic<int> running{cfg.threads};
    std::vector<std::thread> threads;
    for (WorkerContext& w : workers) {
        // w als Referenz einfangen, nicht als Kopie: sonst füllt der Thread eine Kopie, und main sieht nichts.
        threads.emplace_back([&w, &running] {
            worker_loop(w);
            running.fetch_sub(1);
        });
    }

    // Fortschritt, bis alle fertig sind. main liest hier nur die Atomics, nie die samples.
    while (running.load() > 0) {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        std::printf("%ld fertig%s\n", g_total_done.load(), g_stop.load() ? " (Stopp)" : "");
    }
    // join() bleibt nötig, auch wenn running schon 0 ist: ein std::thread, der beim Zerstören noch
    // "joinable" ist, beendet das Programm mit std::terminate. (std::jthread aus C++20 joint von selbst.)
    for (std::thread& t : threads) t.join();

    // Ab hier läuft nur noch main. Erst jetzt dürfen die Vektoren der Threads gelesen werden.
    std::vector<Sample> all;
    for (WorkerContext& w : workers) {
        // Von Hand schließen, wie im Original. Jeder frühe return oben würde die Dateien offen lassen; in
        // größerem Code besser ein std::unique_ptr<FILE, Deleter> oder std::ofstream, die sich selbst schließen.
        std::fclose(w.csv);
        all.insert(all.end(), w.samples.begin(), w.samples.end());
    }

    // ---- Prüfung ----
    const long expected = static_cast<long>(cfg.threads) * cfg.jobs_per_thread;
    assert(static_cast<long>(all.size()) == expected);
    assert(g_total_done.load() == expected);  // kein Zählschritt ging verloren
    for (int i = 0; i < cfg.threads; i++) {
        std::ifstream in(log_dir / ("worker_" + std::to_string(i) + ".csv"));
        int lines = 0;
        for (std::string line; std::getline(in, line);) lines++;
        assert(lines == cfg.jobs_per_thread);  // keine zerrissenen oder vermischten Zeilen
    }
    std::string ts = iso_timestamp(0);
    assert(ts.size() == 25 && ts[22] == ':');

    fs::remove_all(log_dir);
    std::cout << "ok\n";
}

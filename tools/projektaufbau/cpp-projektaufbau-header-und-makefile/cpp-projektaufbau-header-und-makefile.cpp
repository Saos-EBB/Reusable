//
// C++-Projekt klein halten: Header/Implementierung je Thema, Config-Struct, Makefile mit einem Aufruf
//
// Wozu:      Ein kleines Kommandozeilen-Werkzeug in C++ (ein paar Tausend Zeilen) braucht weder CMake
//            noch Klassenhierarchien. Diese Aufteilung bleibt überschaubar: pro Thema ein Dateipaar,
//            alle Optionen in einer Struct, Fehler als Rückgabewert, ein einziger Compiler-Aufruf.
// Ablauf:    1. Je Thema `x.hpp` (Kopfkommentar, `#pragma once`, Structs, Deklarationen mit einem Satz
//               Vertrag) und `x.cpp` (Umsetzung, Helfer als `static`).
//            2. Alle CLI-Optionen in `struct Config` mit Defaults direkt am Feld.
//            3. `parse_args`, `validate`, `load_*` geben `bool` zurück und schreiben den Grund in
//               `std::string& error`. Nur `main` gibt Fehler aus und beendet das Programm.
//            4. Geteilter Zustand über Threads: im Header `extern` deklariert, in genau einer .cpp definiert.
//            5. Makefile: alle `src/*.cpp` in einem `g++`-Aufruf.
// Herkunft:  eigenes Projekt (privat): engine/cpp/Makefile, engine/cpp/src/config.hpp, engine/cpp/src/config.cpp,
//            engine/cpp/src/summary.hpp, engine/cpp/src/endpoints.hpp;
//            learn-cpp: 05/player.h, 05/player.cpp, 05/main.cpp (Parameter-Regeln)
// Braucht:   g++ (C++17 oder neuer), make. Geprüft mit g++ 13.
// Starten:   g++ -std=c++20 -Wall -Wextra -pthread cpp-projektaufbau-header-und-makefile.cpp -o demo && ./demo
// Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (zusätzlich mit -std=c++17). Das Makefile unten wurde
//            getrennt in einem Temp-Ordner mit zwei .cpp-Dateien und einem Header ausprobiert (make, make clean).
//
// Diese Datei zeigt alle Teile hintereinander, damit sie allein übersetzbar ist. Im echten Projekt ist
// jeder Block zwischen den Strichen eine eigene Datei:
//
//   Makefile
//   src/config.hpp   src/config.cpp
//   src/stats.hpp    src/stats.cpp
//   src/main.cpp
//
// Makefile (Einrückung vor $(CXX) und rm muss ein TAB sein):
//
//   CXX      = g++
//   CXXFLAGS = -std=c++17 -O2 -Wall -Wextra -pthread
//   SRC      = $(wildcard src/*.cpp)
//   HDR      = $(wildcard src/*.hpp)
//
//   tool: $(SRC) $(HDR)
//   	$(CXX) $(CXXFLAGS) -o $@ $(SRC)
//
//   clean:
//   	rm -f tool
//
//   .PHONY: clean
//
// Warum so: `wildcard` nimmt neue Dateien von selbst auf. Das Ziel hängt von ALLEN Quellen und Headern
// ab, also wird bei jeder Änderung alles neu übersetzt. Dafür gibt es nie den klassischen Fehler
// "Header geändert, alte .o-Datei passt nicht mehr". Bei einem Dutzend Dateien dauert das ein, zwei
// Sekunden; erst wenn es stört, lohnen sich .o-Dateien mit Abhängigkeiten (-MMD) oder CMake.
// `clean` ist .PHONY, damit eine Datei namens "clean" das Ziel nicht blockiert.

// ==================================== src/config.hpp ====================================
// Konfiguration: alle CLI-Optionen in einer Struct, Einlesen aus argv, Prüfen der Werte.
// (Der Kopfkommentar eines Headers sagt in zwei Zeilen, wofür das Thema zuständig ist.)
// #pragma once                      <- in der echten Header-Datei die erste Zeile nach dem Kommentar

#include <atomic>
#include <cstddef>
#include <string>
#include <vector>

struct Config {
    // Defaults stehen am Feld: Eine frisch angelegte Config ist immer gültig befüllt, und der
    // Kommentar daneben ist zugleich die Doku der Option.
    std::string host = "127.0.0.1";   // Ziel-Adresse
    int port = 8080;
    int rate = 0;                     // Anfragen pro Sekunde, Pflicht (0 = nicht gesetzt)
    int threads = 1;
    std::vector<std::string> headers; // "Name: Wert", Option darf mehrfach vorkommen
    bool show_help = false;
};

// Füllt cfg aus argv. Bei falschen Optionen: false und Grund in error.
bool parse_args(int argc, const char* const* argv, Config& cfg, std::string& error);

// Prüft Pflichtfelder und Wertebereiche. Bei Fehler: false und Grund in error.
// Getrennt von parse_args, damit eine Config aus anderer Quelle (Datei, Test) genauso geprüft wird.
bool validate(const Config& cfg, std::string& error);

// Geteilter Zustand: Der Header nennt Besitz und Thread-Regeln, denn am Typ sieht man sie nicht.
// Gesetzt vom Signal-Handler bzw. von main, gelesen von allen Arbeits-Threads; nie zurückgesetzt.
// `extern` = nur Ankündigung. Die Definition (der Speicher) steht in genau EINER .cpp. Ohne `extern`
// bekäme jede .cpp, die den Header einbindet, eine eigene Variable und der Linker meldet
// "multiple definition". (Ab C++17 geht stattdessen `inline std::atomic<bool> stop_requested{false};`.)
extern std::atomic<bool> stop_requested;

// ==================================== src/config.cpp ====================================
// #include "config.hpp"

#include <cerrno>
#include <climits>
#include <cstdlib>

// `static` = nur in dieser Datei sichtbar. Helfer, die nicht im Header stehen, immer so markieren,
// sonst kollidieren zwei gleichnamige Helfer aus verschiedenen .cpp beim Linken.
// Ganze Zahl oder false. std::stoi wirft Exceptions und nimmt "12abc" stillschweigend als 12.
static bool parse_int(const std::string& text, int& out) {
    if (text.empty()) return false;
    char* end = nullptr;
    errno = 0;
    long value = std::strtol(text.c_str(), &end, 10);
    if (errno != 0 || *end != '\0' || value < INT_MIN || value > INT_MAX) return false;
    out = static_cast<int>(value);
    return true;
}

bool parse_args(int argc, const char* const* argv, Config& cfg, std::string& error) {
    for (int i = 1; i < argc; i++) {
        std::string opt = argv[i];
        if (opt == "--help" || opt == "-h") {
            cfg.show_help = true;
            return true;
        }
        // Erst prüfen, ob die Option bekannt ist: sonst hieße es bei "--tpyo" am Ende der Zeile
        // irreführend "braucht einen Wert".
        if (opt != "--host" && opt != "--port" && opt != "--rate" && opt != "--threads" && opt != "--header") {
            error = "unbekannte Option: " + opt;
            return false;
        }
        if (i + 1 >= argc) {
            error = "Option " + opt + " braucht einen Wert";
            return false;
        }
        std::string value = argv[++i];

        bool ok = true;
        if      (opt == "--host")    cfg.host = value;
        else if (opt == "--port")    ok = parse_int(value, cfg.port);
        else if (opt == "--rate")    ok = parse_int(value, cfg.rate);
        else if (opt == "--threads") ok = parse_int(value, cfg.threads);
        else                         cfg.headers.push_back(value);
        if (!ok) {
            error = "keine gültige Zahl für " + opt + ": " + value;
            return false;
        }
    }
    return true;
}

bool validate(const Config& cfg, std::string& error) {
    // Eine Zeile pro Regel, die Meldung nennt die Option so, wie der Nutzer sie tippt.
    if (cfg.port < 1 || cfg.port > 65535) { error = "--port muss zwischen 1 und 65535 liegen"; return false; }
    if (cfg.rate < 1)    { error = "--rate fehlt oder ist kleiner als 1"; return false; }
    if (cfg.threads < 1) { error = "--threads muss mindestens 1 sein"; return false; }
    for (const std::string& h : cfg.headers) {
        std::size_t colon = h.find(':');
        if (colon == std::string::npos || colon == 0 || h.find_first_of("\r\n") != std::string::npos) {
            error = "--header erwartet \"Name: Wert\" ohne Zeilenumbruch: " + h;
            return false;
        }
    }
    return true;
}

// ==================================== src/stats.hpp ====================================
// Auswertung: aus gemessenen Dauern Kennzahlen berechnen. Kennt weder Config noch Threads.
// #pragma once

struct Sample {
    int status;        // 0 = keine Antwort
    long duration_ms;
};

struct Summary {
    long requests = 0;
    long max_ms = 0;
    long errors = 0;   // Status 0 und 5xx; 4xx zählt nicht
};

// Parameter-Regeln (gelten im ganzen Projekt):
//   const T&  nur lesen, ohne Kopie          -> große Dinge wie vector, string, Structs
//   T&        im Original ändern             -> der Aufrufer sieht die Änderung
//   T         kleine Werte (int, double) und alles, was die Funktion ohnehin kopieren müsste
Summary compute_summary(const std::vector<Sample>& samples);

// Index des langsamsten Eintrags. false bei leerer Liste (dann bleibt index unverändert).
bool slowest_index(const std::vector<Sample>& samples, std::size_t& index);

// Zählt in summary ein weiteres Sample mit; ändert das Original.
void add_sample(Summary& summary, const Sample& sample);

// ==================================== src/stats.cpp ====================================
// #include "stats.hpp"

void add_sample(Summary& summary, const Sample& sample) {
    summary.requests++;
    if (sample.duration_ms > summary.max_ms) summary.max_ms = sample.duration_ms;
    if (sample.status == 0 || sample.status >= 500) summary.errors++;
}

Summary compute_summary(const std::vector<Sample>& samples) {
    Summary summary;
    for (const Sample& sample : samples) add_sample(summary, sample);   // const&: keine Kopie je Runde
    return summary;                                                    // Rückgabe per Wert ist hier billig
}

bool slowest_index(const std::vector<Sample>& samples, std::size_t& index) {
    // Leere Liste ausdrücklich behandeln: "0 zurückgeben" sähe wie ein gültiger Index aus, und der
    // Aufrufer griffe mit samples[0] ins Leere.
    if (samples.empty()) return false;
    // size_t für Indizes: Das ist der Typ von size(). Mit int warnt der Compiler beim Vergleich
    // (signed/unsigned), und bei sehr großen Listen läuft int über.
    std::size_t best = 0;
    for (std::size_t i = 1; i < samples.size(); i++) {
        if (samples[i].duration_ms > samples[best].duration_ms) best = i;
    }
    index = best;
    return true;
}

// ==================================== src/main.cpp ====================================
// #include "config.hpp"
// #include "stats.hpp"

#include <cassert>
#include <cstdio>
#include <thread>

// Die eine Definition zum `extern` aus config.hpp.
std::atomic<bool> stop_requested{false};

// So sieht main im echten Werkzeug aus: Nur hier wird ausgegeben und der Exit-Code bestimmt.
// 0 = gut, 1 = Laufzeitfehler, 2 = falscher Aufruf.
static int run(int argc, const char* const* argv) {
    Config cfg;
    std::string error;
    if (!parse_args(argc, argv, cfg, error) || (!cfg.show_help && !validate(cfg, error))) {
        std::fprintf(stderr, "Fehler: %s\n", error.c_str());
        return 2;
    }
    if (cfg.show_help) {
        std::printf("Aufruf: %s --rate <n> [--host <h>] [--port <n>] [--threads <n>] [--header \"Name: Wert\"]\n", argv[0]);
        return 0;
    }
    std::printf("Ziel %s:%d, %d Anfragen/s, %d Threads\n", cfg.host.c_str(), cfg.port, cfg.rate, cfg.threads);
    return 0;
}

int main() {
    // --- Demo und Prüfung ---
    {
        const char* argv[] = {"tool", "--rate", "50", "--port", "9000", "--header", "X-Key: abc", "--header", "X-B: 1"};
        Config cfg;
        std::string error;
        assert(parse_args(9, argv, cfg, error) && validate(cfg, error));
        assert(cfg.rate == 50 && cfg.port == 9000 && cfg.host == "127.0.0.1" && cfg.headers.size() == 2);
        assert(run(9, argv) == 0);
    }
    {
        const char* argv[] = {"tool", "--port", "80x"};
        Config cfg;
        std::string error;
        assert(!parse_args(3, argv, cfg, error) && error == "keine gültige Zahl für --port: 80x");
    }
    {
        const char* argv[] = {"tool", "--tpyo"};
        Config cfg;
        std::string error;
        assert(!parse_args(2, argv, cfg, error) && error == "unbekannte Option: --tpyo");
        const char* missing[] = {"tool", "--rate"};
        assert(!parse_args(2, missing, cfg, error) && error == "Option --rate braucht einen Wert");
    }
    {
        Config cfg;                       // Defaults: rate fehlt
        std::string error;
        assert(!validate(cfg, error) && error == "--rate fehlt oder ist kleiner als 1");
        cfg.rate = 1;
        cfg.headers.push_back("kaputt");
        assert(!validate(cfg, error) && error.rfind("--header erwartet", 0) == 0);
        const char* argv[] = {"tool"};
        assert(run(1, argv) == 2);
    }
    {
        std::vector<Sample> samples = {{200, 12}, {503, 40}, {0, 900}, {404, 7}};
        Summary summary = compute_summary(samples);
        assert(summary.requests == 4 && summary.max_ms == 900 && summary.errors == 2);
        std::size_t index = 99;
        assert(slowest_index(samples, index) && index == 2);
        index = 99;
        assert(!slowest_index({}, index) && index == 99);
    }
    {
        // Das geteilte Flag: ein Thread wartet darauf, main setzt es.
        long rounds = 0;
        std::thread worker([&rounds] {
            while (!stop_requested.load()) rounds++;
        });
        stop_requested.store(true);
        worker.join();
        assert(stop_requested.load() && rounds >= 0);
    }
    std::puts("ok");
    return 0;
}

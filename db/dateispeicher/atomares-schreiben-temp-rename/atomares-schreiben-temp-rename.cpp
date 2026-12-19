/*
 * Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)
 * Wozu:      Ein Abbruch mitten im Schreiben darf keine halbe Datei hinterlassen. Leser sehen immer die
 *            alte oder die neue Fassung.
 * Ablauf:    1. (optional) bisherige Fassung nach <datei>.bak kopieren.
 *            2. Inhalt in eine Temp-Datei mit Zufallssuffix im selben Verzeichnis schreiben und schließen.
 *            3. std::filesystem::rename(temp, ziel) ersetzt das Ziel in einem Schritt.
 *            4. restore_backup() kopiert .bak zurück und löscht es.
 * Herkunft:  eigenes Projekt (privat): storage/json-store.ts, lib/config-store.ts; eigenes Projekt (privat): profile/store.ts
 *            (dort TypeScript, hier nach C++ übertragen)
 * Braucht:   nichts (C++20, <filesystem>), geprüft mit g++ 13 unter Linux
 * Starten:   g++ -std=c++20 -Wall -Wextra atomares-schreiben-temp-rename.cpp -o atomic && ./atomic
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./atomic
 */
#include <algorithm>
#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace fs = std::filesystem;

static std::string random_suffix() {
    std::random_device rd;
    std::ostringstream out;
    out << std::hex << rd() << rd();
    return out.str();
}

void write_atomic(const fs::path& target, const std::string& content, bool backup = false) {
    const fs::path dir = fs::absolute(target).parent_path();
    fs::create_directories(dir);
    if (backup && fs::exists(target)) {
        fs::copy_file(target, target.string() + ".bak", fs::copy_options::overwrite_existing);
    }
    // Im selben Verzeichnis wie das Ziel: rename() über Dateisystemgrenzen scheitert (EXDEV).
    // Der führende Punkt lässt Listings die Datei überspringen.
    const fs::path tmp = dir / (".tmp-" + random_suffix() + "-" + target.filename().string());
    {
        std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
        out << content;
        out.flush();
        if (!out) {
            fs::remove(tmp);
            throw std::runtime_error("Schreiben fehlgeschlagen: " + tmp.string());
        }
    }   // Der Stream muss geschlossen sein, bevor umbenannt wird (unter Windows Pflicht).
    std::error_code ec;
    // POSIX garantiert, dass rename ein bestehendes Ziel atomar ersetzt. Unter Windows ist das nur
    // "meistens" so; wer es dort hart braucht, nimmt ReplaceFileW.
    fs::rename(tmp, target, ec);
    if (ec) {
        fs::remove(tmp);
        throw fs::filesystem_error("rename", tmp, target, ec);
    }
}

bool restore_backup(const fs::path& target) {
    const fs::path bak = target.string() + ".bak";
    if (!fs::exists(bak)) return false;
    fs::copy_file(bak, target, fs::copy_options::overwrite_existing);
    fs::remove(bak);   // einstufig: nach dem Zurückholen gibt es nichts mehr zurückzuholen
    return true;
}

// Datendateien ohne liegengebliebene Temp-Dateien (führender Punkt).
std::vector<std::string> list_files(const fs::path& dir, const std::string& suffix) {
    std::vector<std::string> names;
    for (const auto& entry : fs::directory_iterator(dir)) {
        const std::string name = entry.path().filename().string();
        if (name.ends_with(suffix) && !name.starts_with(".")) names.push_back(name);
    }
    std::sort(names.begin(), names.end());
    return names;
}

static std::string read_all(const fs::path& p) {
    std::ifstream in(p, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

int main() {
    const fs::path dir = fs::temp_directory_path() / ("atomic-" + random_suffix());
    fs::create_directories(dir);
    const fs::path file = dir / "settings.json";

    write_atomic(file, "{\"v\":1}\n", true);
    write_atomic(file, "{\"v\":2}\n", true);
    assert(read_all(file) == "{\"v\":2}\n");
    assert(read_all(file.string() + ".bak") == "{\"v\":1}\n");

    std::ofstream(dir / ".tmp-abc-settings.json") << "{\"v\":";   // Rest eines abgebrochenen Laufs
    assert(list_files(dir, ".json") == std::vector<std::string>{"settings.json"});

    assert(restore_backup(file));
    assert(read_all(file) == "{\"v\":1}\n");
    assert(!restore_backup(file));

    fs::remove_all(dir);
    std::cout << "ok\n";
}

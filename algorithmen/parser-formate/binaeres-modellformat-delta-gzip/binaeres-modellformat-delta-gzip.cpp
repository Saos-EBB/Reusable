/*
 * Großes 3D-Modell als kompaktes Binärformat: Int16, Delta-Kodierung, gzip
 * Wozu:      Ein Modell mit zehntausenden Eckpunkten als Textdatei voller Zahlen ist groß und langsam zu lesen.
 *            Als Binärdatei mit kleinen Ganzzahlen, Differenzen statt absoluter Werte und gzip wird es ein
 *            Bruchteil davon.
 * Ablauf:    1. Kopf: uint32 Anzahl Eckpunkte, uint32 Anzahl Dreiecke.
 *            2. Positionen in Tausendstel runden, als int16 x,y,z.
 *            3. Dreiecks-Indizes als uint16.
 *            4. Jeden Wert durch die Differenz zum Vorgänger ersetzen (Positionen je Achse, also 3 zurück).
 *            5. Mit zlib als gzip-Datei schreiben. Lesen läuft umgekehrt.
 * Herkunft:  horror: src/skull/cranium.ts; kev.dev: src/projects/widgets/renderer-models/cranium.ts
 *            (dort TypeScript, nur der Leser)
 * Braucht:   zlib (Paket zlib1g-dev, linken mit -lz). Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra binaeres-modellformat-delta-gzip.cpp -lz -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... -lz && ./demo
 *
 * Grenzen: Koordinaten nur von -32.768 bis 32.767 (int16 in Tausendsteln), höchstens 65.536 Eckpunkte (uint16).
 * Die Werte werden in der Byte-Reihenfolge der Maschine geschrieben. Das ist praktisch überall Little Endian;
 * static_assert unten hält den Fall fest, in dem es nicht stimmt.
 */
#include <zlib.h>

#include <bit>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

static_assert(std::endian::native == std::endian::little, "Format ist Little Endian; hier müsste man Bytes tauschen");

constexpr int kScale = 1000;

struct Model {
    std::vector<float> positions;         // x,y,z hintereinander
    std::vector<std::uint32_t> indices;   // je drei pro Dreieck
};

// gzFile schließt sich nicht selbst. Die kleine Hülle sorgt dafür, dass auch bei einer Exception geschlossen wird.
struct GzFile {
    gzFile handle;
    GzFile(const std::string& path, const char* mode) : handle(gzopen(path.c_str(), mode)) {
        if (handle == nullptr) throw std::runtime_error("kann " + path + " nicht öffnen");
    }
    ~GzFile() { gzclose(handle); }
    GzFile(const GzFile&) = delete;
    GzFile& operator=(const GzFile&) = delete;
};

void write_model(const Model& model, const std::string& path) {
    const std::size_t vertex_count = model.positions.size() / 3;
    if (vertex_count > 65536) throw std::range_error("uint16-Indizes reichen nur für 65536 Eckpunkte");

    std::vector<std::int16_t> positions(model.positions.size());
    std::int32_t previous[3] = {0, 0, 0};  // letzter Wert je Achse: x wird mit x verglichen, nicht mit dem z davor
    for (std::size_t i = 0; i < positions.size(); i++) {
        const long scaled = std::lround(model.positions[i] * kScale);
        // Die Umwandlung nach int16 schneidet still ab. Deshalb hier selbst prüfen.
        if (scaled < INT16_MIN || scaled > INT16_MAX) throw std::range_error("Koordinate passt nicht in int16");
        // Die Differenz kann außerhalb von int16 liegen. Die Umwandlung speichert sie modulo 65536 (seit C++20
        // garantiert), und beim Aufsummieren mit demselben Überlauf kommt der richtige Wert heraus.
        positions[i] = static_cast<std::int16_t>(scaled - previous[i % 3]);
        previous[i % 3] = static_cast<std::int32_t>(scaled);
    }
    std::vector<std::uint16_t> indices(model.indices.size());
    std::uint32_t last = 0;
    for (std::size_t i = 0; i < indices.size(); i++) {
        indices[i] = static_cast<std::uint16_t>(model.indices[i] - last);  // vorzeichenlos: Überlauf ist definiert
        last = model.indices[i];
    }

    const std::uint32_t header[2] = {static_cast<std::uint32_t>(vertex_count), static_cast<std::uint32_t>(indices.size() / 3)};
    GzFile file(path, "wb9");
    // Felder einzeln schreiben, nicht ein struct am Stück: der Compiler darf in ein struct Füllbytes legen.
    gzwrite(file.handle, header, sizeof(header));
    gzwrite(file.handle, positions.data(), static_cast<unsigned>(positions.size() * sizeof(std::int16_t)));
    gzwrite(file.handle, indices.data(), static_cast<unsigned>(indices.size() * sizeof(std::uint16_t)));
}

Model read_model(const std::string& path) {
    GzFile file(path, "rb");
    // Jede Längenangabe aus einer Datei prüfen: gzread liefert weniger Bytes zurück, wenn die Datei kürzer ist
    // als ihr Kopf behauptet. Ohne die Prüfung rechnet man mit uninitialisiertem Speicher weiter.
    auto read_exact = [&](void* target, std::size_t bytes) {
        if (gzread(file.handle, target, static_cast<unsigned>(bytes)) != static_cast<int>(bytes)) {
            throw std::runtime_error(path + " ist kürzer als ihr Kopf angibt");
        }
    };
    std::uint32_t header[2];
    read_exact(header, sizeof(header));
    if (header[0] > 65536) throw std::runtime_error(path + ": zu viele Eckpunkte");

    std::vector<std::int16_t> positions(header[0] * 3u);
    std::vector<std::uint16_t> indices(static_cast<std::size_t>(header[1]) * 3u);
    read_exact(positions.data(), positions.size() * sizeof(std::int16_t));
    read_exact(indices.data(), indices.size() * sizeof(std::uint16_t));

    // Präfixsumme in place. Über uint16 rechnen: Überlauf bei vorzeichenbehafteten Typen wäre undefiniert.
    for (std::size_t i = 3; i < positions.size(); i++) {
        positions[i] = static_cast<std::int16_t>(static_cast<std::uint16_t>(positions[i]) + static_cast<std::uint16_t>(positions[i - 3]));
    }
    for (std::size_t i = 1; i < indices.size(); i++) indices[i] = static_cast<std::uint16_t>(indices[i] + indices[i - 1]);

    Model model;
    for (std::int16_t p : positions) model.positions.push_back(static_cast<float>(p) / kScale);
    model.indices.assign(indices.begin(), indices.end());
    return model;
}

int main() {
    const int size = 40;  // Gitter aus 40 x 40 Punkten, als Dreiecke verbunden
    Model model;
    for (int y = 0; y < size; y++) {
        for (int x = 0; x < size; x++) {
            model.positions.insert(model.positions.end(),
                                   {x * 0.025f - 0.5f, y * 0.025f - 0.5f, static_cast<float>(std::lround(std::sin(x / 5.0) * 100)) / 1000.0f});
        }
    }
    for (std::uint32_t y = 0; y + 1 < size; y++) {
        for (std::uint32_t x = 0; x + 1 < size; x++) {
            const std::uint32_t a = y * size + x;
            model.indices.insert(model.indices.end(), {a, a + 1, a + size, a + 1, a + size + 1, a + size});
        }
    }

    namespace fs = std::filesystem;
    const fs::path path = fs::temp_directory_path() / "delta-demo.gzbin";
    write_model(model, path.string());
    const Model back = read_model(path.string());

    assert(back.indices == model.indices);
    assert(back.positions.size() == model.positions.size());
    for (std::size_t i = 0; i < model.positions.size(); i++) assert(std::fabs(back.positions[i] - model.positions[i]) < 1e-6f);
    const std::size_t raw_bytes = model.positions.size() * 4 + model.indices.size() * 4;  // dasselbe als float32 und uint32
    assert(fs::file_size(path) < raw_bytes / 10);

    // Überlauf bei den Differenzen und Indizes über 32767
    Model wide{std::vector<float>(65536 * 3, 0.0f), {65535, 0, 40000}};
    write_model(wide, path.string());
    assert(read_model(path.string()).indices == wide.indices);

    bool rejected = false;
    try {
        write_model(Model{{40.0f, 0.0f, 0.0f}, {}}, path.string());
    } catch (const std::range_error&) {
        rejected = true;
    }
    assert(rejected);

    fs::remove(path);
    std::cout << "ok\n";
}

/*
 * Spielstand als kopierbarer Code: kompakter Text, Base64, Prüfsumme, Versionsfeld
 *
 * Wozu:      Ein Spiel ohne Server soll den Stand als Text mitgeben können (kopieren, verschicken, abtippen).
 *            Die Prüfsumme fängt Tippfehler und abgeschnittene Codes ab, das Versionsfeld Codes aus einem anderen Format.
 *            Ausdrücklich KEIN Schutz gegen Schummeln: jeder kann den Code dekodieren.
 * Ablauf:    Export: 1. Stand kompakt als Text schreiben, Version als erstes Feld.
 *                    2. Bytes -> Base64.
 *                    3. Prüfsumme über den Base64-Text als 4 Hex-Zeichen anhängen.
 *            Import: 1. Leerraum entfernen. 2. Prüfsumme abtrennen und vergleichen. 3. Base64 dekodieren, Version prüfen.
 *                    4. Erst prüfen (check_code), dann Rückfrage, dann ersetzen. 5. Jedes Feld säubern.
 * Herkunft:  AoeGrinder: src/ui/saveCode.ts, src/ui/confirm.ts (TypeScript; hier nach C++ übertragen).
 *            Abweichung: Das Original schreibt JSON. Die C++-Standardbibliothek hat weder JSON noch Base64; Base64 steht
 *            deshalb hier aus, der Inhalt ist ein Zeilenformat "schlüssel<TAB>wert". Mit nlohmann/json tauscht man nur
 *            write()/read() aus. Prüfsumme und Hülle sind wie im Original.
 * Braucht:   nichts (C++20). Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra spielstand-code-base64-pruefsumme.cpp -o savecode && ./savecode
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen der Demo
 */

#include <algorithm>
#include <array>
#include <cctype>
#include <charconv>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

constexpr int kVersion = 1;
constexpr std::size_t kCheckLen = 4;

struct Save {
    int dust = 0;
    std::vector<std::string> unlocked;
    std::string name;                      // UTF-8-Bytes; C++ muss dafür nichts umwandeln
    bool operator==(const Save&) const = default;
};

// Ergebnis ohne Ausnahmen: entweder der Stand oder eine Meldung für den Spieler.
struct CodeError { std::string message; };
using CheckResult = std::variant<Save, CodeError>;

// Polynom-Hash modulo 65521 (größte Primzahl unter 2^16) = genau 4 Hex-Zeichen.
// unsigned char: `char` darf vorzeichenbehaftet sein, Bytes über 127 wären sonst negativ und die Summe falsch.
std::string checksum(std::string_view text) {
    std::uint32_t h = 7;
    for (unsigned char c : text) h = (h * 31 + c) % 65521;
    char buf[kCheckLen + 1];
    std::snprintf(buf, sizeof buf, "%04x", static_cast<unsigned>(h));
    return buf;
}

// ---------- Base64 (RFC 4648, mit '=' aufgefüllt) ----------
constexpr std::string_view kAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string base64_encode(std::string_view in) {
    std::string out;
    out.reserve((in.size() + 2) / 3 * 4);
    for (std::size_t i = 0; i < in.size(); i += 3) {
        // Drei Bytes zu 24 Bit zusammenschieben, dann in vier 6-Bit-Stücke teilen.
        std::uint32_t n = static_cast<unsigned char>(in[i]) << 16;
        if (i + 1 < in.size()) n |= static_cast<unsigned char>(in[i + 1]) << 8;
        if (i + 2 < in.size()) n |= static_cast<unsigned char>(in[i + 2]);
        out += kAlphabet[n >> 18 & 63];
        out += kAlphabet[n >> 12 & 63];
        out += i + 1 < in.size() ? kAlphabet[n >> 6 & 63] : '=';
        out += i + 2 < in.size() ? kAlphabet[n & 63] : '=';
    }
    return out;
}

// nullopt bei fremden Zeichen oder falscher Länge: lieber ablehnen als raten.
std::optional<std::string> base64_decode(std::string_view in) {
    if (in.size() % 4 != 0) return std::nullopt;
    std::array<int, 256> value;
    value.fill(-1);
    for (std::size_t i = 0; i < kAlphabet.size(); i++) value[static_cast<unsigned char>(kAlphabet[i])] = static_cast<int>(i);
    std::string out;
    for (std::size_t i = 0; i < in.size(); i += 4) {
        std::uint32_t n = 0;
        int pad = 0;
        for (std::size_t k = 0; k < 4; k++) {
            const char c = in[i + k];
            if (c == '=') {
                // '=' nur am Ende des letzten Blocks, höchstens zwei.
                if (i + 4 != in.size() || k < 2) return std::nullopt;
                pad++;
                n <<= 6;
            } else {
                if (pad > 0 || value[static_cast<unsigned char>(c)] < 0) return std::nullopt;
                n = n << 6 | static_cast<std::uint32_t>(value[static_cast<unsigned char>(c)]);
            }
        }
        out += static_cast<char>(n >> 16 & 255);
        if (pad < 2) out += static_cast<char>(n >> 8 & 255);
        if (pad < 1) out += static_cast<char>(n & 255);
    }
    return out;
}

// ---------- Inhalt: ein Feld pro Zeile, Schlüssel und Wert durch TAB getrennt ----------
static std::string join(const std::vector<std::string>& parts, char sep) {
    std::string out;
    for (const auto& p : parts) { if (!out.empty()) out += sep; out += p; }
    return out;
}
static std::vector<std::string> split(std::string_view text, char sep) {
    std::vector<std::string> out;
    std::size_t start = 0;
    while (start <= text.size()) {
        const std::size_t end = std::min(text.find(sep, start), text.size());
        if (end > start) out.emplace_back(text.substr(start, end - start));
        start = end + 1;
    }
    return out;
}
static std::string write(const Save& save) {
    std::string name = save.name;             // TAB und Zeilenumbruch sind Trennzeichen und dürfen im Wert nicht stehen
    std::replace_if(name.begin(), name.end(), [](char c) { return c == '\t' || c == '\n' || c == '\r'; }, ' ');
    return "v\t" + std::to_string(kVersion) + "\nd\t" + std::to_string(save.dust) + "\nu\t" + join(save.unlocked, ',') + "\nn\t" + name;
}
static std::map<std::string, std::string> read(std::string_view text) {
    std::map<std::string, std::string> fields;
    for (const auto& line : split(text, '\n')) {
        const auto tab = line.find('\t');
        if (tab != std::string::npos && tab > 0) fields[line.substr(0, tab)] = line.substr(tab + 1);
    }
    return fields;
}

std::string export_code(const Save& save) {
    const std::string b64 = base64_encode(write(save));
    return b64 + checksum(b64);
}

// Zahl >= 0 oder 0. from_chars statt stoi: wirft nicht und verlangt, dass der GANZE Text eine Zahl ist.
static int count(const std::string& text) {
    int n = 0;
    const auto [end, ec] = std::from_chars(text.data(), text.data() + text.size(), n);
    return ec == std::errc{} && end == text.data() + text.size() && n > 0 ? n : 0;
}

// Prüft und liest den Code, verändert nichts.
CheckResult check_code(std::string_view code) {
    std::string s;
    for (unsigned char c : code) if (!std::isspace(c)) s += static_cast<char>(c);   // Zeilenumbrüche vom Kopieren
    if (s.size() <= kCheckLen) return CodeError{"Code zu kurz"};
    const std::string b64 = s.substr(0, s.size() - kCheckLen);
    std::string check = s.substr(s.size() - kCheckLen);
    std::transform(check.begin(), check.end(), check.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (checksum(b64) != check) return CodeError{"Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)"};

    const auto text = base64_decode(b64);
    if (!text) return CodeError{"Code ist beschädigt"};
    auto fields = read(*text);
    // Version NACH der Prüfsumme: so heißt "falsche Version" wirklich "anderes Format" und nicht "vertippt".
    if (fields["v"] != std::to_string(kVersion))
        return CodeError{"Code hat Version " + (fields["v"].empty() ? "?" : fields["v"]) + ", erwartet " + std::to_string(kVersion)};

    // Daten von außen: Fehlendes und Unsinniges fällt auf den Standardwert.
    return Save{count(fields["d"]), split(fields["u"], ','), fields["n"]};
}

// Ersetzt `current` nur nach Rückfrage. Ein ungültiger Code liefert die Meldung, bevor gefragt wird.
std::optional<CodeError> import_code(std::string_view code, Save& current, const std::function<bool()>& confirm) {
    auto result = check_code(code);
    if (auto* error = std::get_if<CodeError>(&result)) return *error;
    if (confirm()) current = std::get<Save>(std::move(result));
    return std::nullopt;
}

// ------------------------------------------------------------ Demo
// Eigenes Makro statt assert(): assert verschwindet mit -DNDEBUG, die Demo soll immer prüfen.
#define REQUIRE(cond) do { if (!(cond)) { std::cerr << "fehlgeschlagen: " #cond "\n"; std::exit(1); } } while (false)

static std::string error_of(std::string_view code) {
    const auto r = check_code(code);
    const auto* e = std::get_if<CodeError>(&r);
    return e ? e->message : "";
}

int main() {
    const Save save{1234, {"frost", "fire"}, "Jörg ❄ €"};
    const std::string code = export_code(save);
    const auto back = check_code(code);
    REQUIRE(std::holds_alternative<Save>(back) && std::get<Save>(back) == save);
    REQUIRE(checksum("SGVsbG8=") == "ac4f");                    // wie in den anderen Sprachfassungen
    REQUIRE(base64_encode("Hello") == "SGVsbG8=" && base64_decode("SGVsbG8=") == "Hello");
    REQUIRE(base64_encode("ab") == "YWI=" && base64_encode("a") == "YQ==" && base64_decode("YQ==") == "a");
    REQUIRE(!base64_decode("SGV$bG8=") && !base64_decode("SGVsbG8") && !base64_decode("=GVsbG8="));

    // Leerraum und Großschreibung der Prüfsumme stören nicht.
    std::string upper = code.substr(code.size() - 4);
    for (char& c : upper) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    const std::string wrapped = code.substr(0, 10) + "\n  " + code.substr(10, code.size() - 14) + " " + upper;
    REQUIRE(std::holds_alternative<Save>(check_code(wrapped)));

    std::string typo = code;
    typo[5] = typo[5] == 'A' ? 'B' : 'A';
    REQUIRE(error_of(typo).starts_with("Prüfsumme"));
    REQUIRE(error_of("ab") == "Code zu kurz");

    const std::string v2 = base64_encode("v\t2");
    REQUIRE(error_of(v2 + checksum(v2)).find("Version 2") != std::string::npos);

    // Fehlende und unsinnige Felder fallen auf Standard.
    const std::string sparse = base64_encode("v\t1\nd\tviel");
    const auto sparse_result = check_code(sparse + checksum(sparse));
    REQUIRE(std::get<Save>(sparse_result) == Save{});

    Save current{1, {}, "alt"};
    REQUIRE(!import_code(code, current, [] { return false; }) && current.name == "alt");
    REQUIRE(!import_code(code, current, [] { return true; }) && current == save);
    REQUIRE(import_code(typo, current, [] { return true; }).has_value() && current == save);

    std::cout << "demo ok: Code mit " << code.size() << " Zeichen, Prüfsumme " << code.substr(code.size() - 4) << "\n";
}

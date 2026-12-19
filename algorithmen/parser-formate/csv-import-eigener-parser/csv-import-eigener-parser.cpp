/*
 * CSV-Import: eigener RFC-4180-Parser, Zeilenfehler, Probelauf, sicheres Geld-Parsing
 * Wozu:      Jemand pflegt Artikel in Excel und lädt die Datei hoch. Der Import muss mit dem zurechtkommen,
 *            was Excel wirklich schreibt (Semikolon, BOM, Anführungszeichen, Zeilenumbruch in der Zelle,
 *            "1.234,50 €"), muss Fehler mit der Zeilennummer aus Excel melden und darf bei einem einzigen
 *            Fehler nichts schreiben.
 * Ablauf:    1. parse_csv: Zustandsautomat über die Zeichen; Trenner aus der Kopfzeile erkannt.
 *            2. Kopfzeile prüfen: Pflichtspalten da, keine unbekannten Spalten.
 *            3. Jede Zeile in einen Artikel wandeln und prüfen. Fehler sammeln, nicht beim ersten abbrechen.
 *            4. Doppelte Schlüssel innerhalb der Datei melden.
 *            5. import_products: zählen, was neu und was geändert würde. Bei Fehlern oder Probelauf hier enden.
 *            6. Sonst alles schreiben; vorhandene Artikel bekommen nur die Spalten, die in der Datei standen.
 * Herkunft:  eigenes Projekt (privat): backend/src/modules/core/shop/shop-csv.ts, shop-admin.service.ts (dort TypeScript);
 *            YourBrand: backend/src/modules/core/shop/shop-csv.ts
 * Braucht:   C++20, sonst nichts. Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra csv-import-eigener-parser.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 *
 * Text ist hier UTF-8 in std::string, also Bytes. Für CSV ist das unkritisch: Trenner, Anführungszeichen und
 * Zeilenenden sind ASCII und kommen in UTF-8 nie als Teil eines anderen Zeichens vor. Nur BOM, "€" und das
 * geschützte Leerzeichen müssen als Bytefolgen behandelt werden. Kleinschreibung der Kopfzeile nur ASCII.
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <iostream>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

// ---- kleine Helfer ----
static std::string trim(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return "";
    return std::string(s.substr(first, s.find_last_not_of(" \t\r\n") - first + 1));
}

static std::string lower_ascii(std::string s) {
    // unsigned char: std::tolower mit einem negativen char (Umlaut-Byte) ist undefiniertes Verhalten.
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return s;
}

static void remove_all(std::string& s, std::string_view what) {
    for (auto at = s.find(what); at != std::string::npos; at = s.find(what, at)) s.erase(at, what.size());
}

static bool all_digits(std::string_view s) {
    return !s.empty() && std::all_of(s.begin(), s.end(), [](unsigned char c) { return std::isdigit(c) != 0; });
}

// ---- 1. Parser ----
struct CsvRecord {
    int line;  // Nummer wie in Excel: Kopfzeile = 1, eine Zelle mit Zeilenumbruch zählt als EINE Zeile
    std::vector<std::string> cells;
    bool operator==(const CsvRecord&) const = default;
};

std::vector<CsvRecord> parse_csv(std::string_view src) {
    if (src.starts_with("\xEF\xBB\xBF")) src.remove_prefix(3);  // BOM von Excels "CSV UTF-8"
    // Deutsches Excel schreibt ";", weil das Komma dort Dezimaltrenner ist. Die Kopfzeile verrät es.
    const std::string_view first_line = src.substr(0, src.find_first_of("\r\n"));
    const char delimiter =
        std::count(first_line.begin(), first_line.end(), ';') > std::count(first_line.begin(), first_line.end(), ',') ? ';' : ',';

    std::vector<CsvRecord> records;
    std::vector<std::string> cells;
    std::string field;
    bool quoted = false;
    int line = 1;
    auto end_record = [&] {
        cells.push_back(std::move(field));
        field.clear();  // nach std::move ist der Inhalt unbestimmt, deshalb ausdrücklich leeren
        records.push_back({line++, std::move(cells)});
        cells.clear();
    };

    for (std::size_t i = 0; i < src.size(); i++) {
        const char c = src[i];
        const char next = i + 1 < src.size() ? src[i + 1] : '\0';
        if (quoted) {
            // Innerhalb von Anführungszeichen ist alles Text, auch Trenner und Zeilenumbruch. Einzige Ausnahme:
            // "" steht für ein einzelnes Anführungszeichen.
            if (c == '"' && next == '"') {
                field += '"';
                i++;
            } else if (c == '"') quoted = false;
            else field += c;
        } else if (c == '"' && field.empty()) quoted = true;  // nur am Feldanfang; in 3,5" Diskette bleibt es Text
        else if (c == delimiter) {
            cells.push_back(std::move(field));
            field.clear();
        } else if (c == '\n' || c == '\r') {
            if (c == '\r' && next == '\n') i++;  // CRLF ist EIN Zeilenende
            end_record();
        } else field += c;
    }
    if (quoted) throw std::invalid_argument("Anführungszeichen in Zeile " + std::to_string(line) + " nicht geschlossen");
    if (!field.empty() || !cells.empty()) end_record();  // letzte Zeile ohne Zeilenende am Dateischluss

    // Excel hängt gern Zeilen aus lauter Trennern an (";;;"). Erst jetzt filtern, damit die Nummern stimmen.
    std::erase_if(records, [](const CsvRecord& r) {
        return std::all_of(r.cells.begin(), r.cells.end(), [](const std::string& f) { return trim(f).empty(); });
    });
    return records;
}

// ---- Geldbetrag ----
/** "39,90", "39.90", "1.234,50 €", "1,234.50" -> Cent. nullopt, wenn keine oder keine eindeutige Zahl. */
std::optional<long long> parse_price_cents(std::string_view raw) {
    std::string s(raw);
    for (std::string_view junk : {" ", "\t", "\xC2\xA0" /* geschütztes Leerzeichen */, "\xE2\x82\xAC" /* € */}) remove_all(s, junk);

    const auto comma = s.rfind(',');
    const std::size_t after_comma = comma == std::string::npos ? 0 : s.size() - comma - 1;
    if (comma != std::string::npos && (after_comma == 1 || after_comma == 2)) {
        remove_all(s, ".");               // deutsch: Punkt = Tausender ...
        s[s.find(',')] = '.';             // ... Komma = Dezimal
    } else if (comma != std::string::npos && s.find('.') == std::string::npos) {
        return std::nullopt;              // "12,345": 12,35 € oder 12.345 €? Lieber ablehnen als raten.
    } else {
        remove_all(s, ",");               // englisch: Komma = Tausender
    }

    const auto dot = s.find('.');
    const std::string whole = s.substr(0, dot);
    std::string decimals = dot == std::string::npos ? "" : s.substr(dot + 1);
    if (!all_digits(whole) || whole.size() > 15) return std::nullopt;
    if (dot != std::string::npos && (!all_digits(decimals) || decimals.size() > 2)) return std::nullopt;  // "1.234": mehrdeutig
    decimals.resize(2, '0');
    // Aus Ziffern rechnen, nicht std::stod(s) * 100: 4.35 * 100 ist 434.99999999999994.
    return std::stoll(whole) * 100 + std::stoll(decimals);
}

std::optional<bool> parse_bool(std::string_view raw) {
    const std::string s = lower_ascii(trim(raw));
    for (std::string_view yes : {"1", "true", "ja", "yes", "x"}) if (s == yes) return true;
    for (std::string_view no : {"0", "false", "nein", "no"}) if (s == no) return false;
    return std::nullopt;
}

// ---- 2.-4. Zeilen zu geprüften Artikeln ----
struct Product {
    std::string sku;
    std::string title;
    long long price_cents = 0;
    std::optional<int> stock;  // leer = unbegrenzt
    bool active = true;
    bool operator==(const Product&) const = default;
};

/** Die Regeln für EINEN Artikel. Formular und Import rufen dieselbe Funktion. */
std::vector<std::string> validate(const Product& p) {
    std::vector<std::string> problems;
    const bool sku_ok = !p.sku.empty() && p.sku.size() <= 40 && std::all_of(p.sku.begin(), p.sku.end(), [](unsigned char c) {
        return std::isalnum(c) != 0 || c == '-' || c == '_';
    });
    if (!sku_ok) problems.push_back("sku: 1-40 Zeichen aus A-Z, 0-9, - und _");
    if (p.title.empty() || p.title.size() > 200) problems.push_back("title: 1-200 Zeichen");
    if (p.price_cents <= 0) problems.push_back("price: muss größer als 0 sein");
    return problems;
}

struct RowError {
    int line;
    std::string message;
};

struct Parsed {
    std::vector<Product> products;
    std::vector<RowError> errors;
    std::vector<std::string> columns;  // Spalten der Kopfzeile: beim Aktualisieren werden nur diese überschrieben
};

static bool contains(const std::vector<std::string>& list, std::string_view value) {
    return std::find(list.begin(), list.end(), value) != list.end();
}

static std::string join(const std::vector<std::string>& parts, std::string_view separator) {
    std::string out;
    for (const std::string& part : parts) out += (out.empty() ? "" : std::string(separator)) + part;
    return out;
}

Parsed csv_to_products(std::string_view text) {
    auto failed = [](std::string message, std::vector<std::string> columns = {}) {
        return Parsed{{}, {{1, std::move(message)}}, std::move(columns)};
    };
    std::vector<CsvRecord> records;
    try {
        records = parse_csv(text);
    } catch (const std::invalid_argument& e) {
        return failed(e.what());
    }
    if (records.empty()) return failed("Datei ist leer");

    std::vector<std::string> header;
    for (const std::string& h : records[0].cells) header.push_back(lower_ascii(trim(h)));
    const std::vector<std::string> required = {"sku", "title", "price"};
    const std::vector<std::string> known = {"sku", "title", "price", "stock", "active"};
    std::vector<std::string> missing, unknown;
    for (const std::string& c : required) if (!contains(header, c)) missing.push_back(c);
    if (!missing.empty()) return failed("Spalten fehlen: " + join(missing, ", "), header);
    // Unbekannte Spalten ablehnen statt ignorieren: "preis" statt "price" fiele sonst erst spät auf.
    for (const std::string& h : header) if (!h.empty() && !contains(known, h)) unknown.push_back(h);
    if (!unknown.empty()) return failed("Unbekannte Spalten: " + join(unknown, ", "), header);
    if (records.size() - 1 > 2000) return failed("Höchstens 2000 Zeilen pro Import", header);

    Parsed result{{}, {}, header};
    std::map<std::string, int> first_seen;
    for (std::size_t r = 1; r < records.size(); r++) {
        const int line = records[r].line;
        const std::vector<std::string>& cells = records[r].cells;
        auto get = [&](std::string_view column) -> std::string {
            const auto index = static_cast<std::size_t>(std::find(header.begin(), header.end(), column) - header.begin());
            return index < header.size() && index < cells.size() ? trim(cells[index]) : "";
        };
        auto reject = [&](std::string message) { result.errors.push_back({line, std::move(message)}); };

        // Mehr Felder als Spalten heißt fast immer: Trenner im Text ohne Anführungszeichen. Dann ist alles
        // dahinter verrutscht.
        if (cells.size() > header.size() &&
            std::any_of(cells.begin() + static_cast<std::ptrdiff_t>(header.size()), cells.end(), [](const std::string& c) { return !trim(c).empty(); })) {
            reject("Mehr Felder als Spalten: Trennzeichen im Text in Anführungszeichen setzen");
            continue;
        }
        const auto price = parse_price_cents(get("price"));
        if (!price) { reject("Preis „" + get("price") + "“ ist keine eindeutige Zahl"); continue; }
        const std::optional<bool> active = get("active").empty() ? std::optional<bool>(true) : parse_bool(get("active"));
        if (!active) { reject("active „" + get("active") + "“: ja/nein erwartet"); continue; }
        const std::string stock = get("stock");
        // Vor std::stoi prüfen: stoi("12abc") liefert stillschweigend 12, und "abc" wirft.
        if (!stock.empty() && (!all_digits(stock) || stock.size() > 9)) { reject("stock: ganze Zahl ab 0 oder leer"); continue; }

        Product product{get("sku"), get("title"), *price, stock.empty() ? std::nullopt : std::optional<int>(std::stoi(stock)), *active};
        if (const auto problems = validate(product); !problems.empty()) { reject(join(problems, "; ")); continue; }
        if (const auto [it, inserted] = first_seen.emplace(product.sku, line); !inserted) {
            reject("SKU " + product.sku + " steht schon in Zeile " + std::to_string(it->second));
            continue;
        }
        result.products.push_back(std::move(product));
    }
    return result;
}

// ---- 5.-6. Import: alles oder nichts, optional nur als Probelauf ----
struct ImportResult {
    int created = 0;
    int updated = 0;
    std::vector<RowError> errors;
    bool written = false;
};

/** store steht für die Datenbanktabelle (Schlüssel: sku). */
ImportResult import_products(std::map<std::string, Product>& store, std::string_view csv, bool dry_run) {
    Parsed parsed = csv_to_products(csv);
    ImportResult result;
    for (const Product& p : parsed.products) (store.contains(p.sku) ? result.updated : result.created)++;
    result.errors = std::move(parsed.errors);
    // Der Probelauf läuft durch denselben Code wie der echte Import und biegt erst hier ab.
    if (!result.errors.empty() || dry_run || parsed.products.empty()) return result;

    for (const Product& p : parsed.products) {
        const auto [it, inserted] = store.try_emplace(p.sku, p);
        if (inserted) continue;
        // Nur Spalten überschreiben, die in der Datei standen. Eine Preisliste "sku;title;price" darf den
        // Lagerbestand nicht zurücksetzen.
        Product& existing = it->second;
        if (contains(parsed.columns, "title")) existing.title = p.title;
        if (contains(parsed.columns, "price")) existing.price_cents = p.price_cents;
        if (contains(parsed.columns, "stock")) existing.stock = p.stock;
        if (contains(parsed.columns, "active")) existing.active = p.active;
    }
    result.written = true;
    return result;
}

// ---- Demo ----
int main() {
    const std::vector<CsvRecord> expected = {
        {1, {"a", "b"}}, {2, {"x;1", "sagt \"hi\""}}, {4, {"zwei\nZeilen", "3,5\" Diskette"}},  // Zeile 3 (";;") fehlt
    };
    assert(parse_csv("\xEF\xBB\xBF" "a;b\r\n\"x;1\";\"sagt \"\"hi\"\"\"\r\n;;\r\n\"zwei\nZeilen\";3,5\" Diskette") == expected);
    assert(parse_csv("a,b\n1,2\n")[1].cells == (std::vector<std::string>{"1", "2"}));
    assert(csv_to_products("a;b\n\"offen;1\n2;3").errors[0].message.find("Zeile 2 nicht geschlossen") != std::string::npos);

    assert(parse_price_cents("39,90") == 3990 && parse_price_cents("39.90") == 3990);
    assert(parse_price_cents("1.234,50\xC2\xA0€") == 123450 && parse_price_cents("1,234.50") == 123450);
    assert(parse_price_cents("4,35") == 435 && parse_price_cents("12") == 1200 && parse_price_cents("7,5") == 750);
    for (const char* bad : {"12,345", "1.234", "abc", "", "-5"}) assert(!parse_price_cents(bad));

    std::map<std::string, Product> store = {{"A-1", {"A-1", "Alt", 1000, 7, false}}};

    // Datei mit Fehlern: alle Fehler auf einmal, mit Excel-Zeilennummern, und nichts wird geschrieben.
    const ImportResult failed =
        import_products(store, "sku;title;price\r\nA-1;Mütze;12,50\r\n;;\r\nB-2;Schal;12,345\r\nA-1;Mütze doppelt;9\r\nC-3;a;b;1;2", false);
    assert(!failed.written && failed.errors.size() == 3);
    assert(failed.errors[0].line == 4 && failed.errors[1].line == 5 && failed.errors[2].line == 6);
    assert(failed.errors[1].message.find("schon in Zeile 2") != std::string::npos);
    assert(store.at("A-1").title == "Alt");

    const std::string good = "sku;title;price\r\nA-1;\"Mütze; rot\";12,50\r\nB-2;Schal;1.234,50 €\r\n";
    const ImportResult trial = import_products(store, good, true);  // Probelauf
    assert(trial.created == 1 && trial.updated == 1 && trial.errors.empty() && !trial.written && store.size() == 1);

    assert(import_products(store, good, false).written);
    // Vorhandener Artikel: Titel und Preis aus der Datei, Bestand und active unangetastet.
    assert((store.at("A-1") == Product{"A-1", "Mütze; rot", 1250, 7, false}));
    assert((store.at("B-2") == Product{"B-2", "Schal", 123450, std::nullopt, true}));

    assert(csv_to_products("sku;titel;price\nA;b;1").errors[0].message.find("Spalten fehlen: title") != std::string::npos);
    assert(csv_to_products("sku;title;price;farbe\nA;b;1;rot").errors[0].message.find("Unbekannte Spalten: farbe") != std::string::npos);
    std::cout << "ok\n";
}

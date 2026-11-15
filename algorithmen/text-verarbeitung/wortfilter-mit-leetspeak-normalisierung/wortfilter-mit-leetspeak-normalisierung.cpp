/*
 * Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung (C++-Fassung)
 *
 * Wozu:      Eine Wortliste (unerwünschte Wörter in Chat, Profiltext, Nickname) lässt sich mit "m1st",
 *            "m!st" oder "m i s t" trivial umgehen. Vor dem Abgleich wird der Text deshalb normalisiert.
 *            Gedacht zum MARKIEREN für die Moderation, nicht zum harten Blockieren (Fehlalarme möglich).
 * Ablauf:    1. Wortliste beim Start aufbauen: feste Liste plus eigene Wörter aus der Datenbank
 *               (Ladefehler abfangen, der Dienst startet trotzdem).
 *            2. Leetspeak zurückübersetzen: 0->o, 1->i, 3->e, 4->a, 5->s, @->a, $->s ...
 *            3. Sperrschrift zusammenziehen: ab drei Einzelzeichen, getrennt durch Leerzeichen/Punkt/Strich.
 *            4. Text in Wörter zerlegen und GANZE Wörter gegen die Liste prüfen.
 *            5. Original UND Normalform prüfen; das erste gefundene Wort zurückgeben.
 * Herkunft:  XXX: src/modules/core/moderation/profanity.service.ts (TypeScript-Original, mit leo-profanity)
 * Braucht:   nichts (C++20; geprüft mit g++ 13). Text ist UTF-8, Kleinschreibung nur für ASCII:
 *            Wörter mit Umlauten in der Liste klein eintragen.
 * Starten:   g++ -std=c++20 -Wall -Wextra wortfilter-mit-leetspeak-normalisierung.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <functional>
#include <iostream>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_set>
#include <vector>

namespace {

bool is_space(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; }
bool is_separator(char c) { return c == '.' || c == '-' || c == '_' || c == '*' || c == ' '; }
// Bytes >= 0x80 gehören zu Mehrbyte-Zeichen (Umlaute usw.) und zählen als Wortzeichen.
bool is_word_char(char c) {
    const auto u = static_cast<unsigned char>(c);
    return (u >= '0' && u <= '9') || (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') || u >= 0x80;
}

char unleet(char c) {
    switch (c) {
        case '0': return 'o'; case '1': return 'i'; case '3': return 'e'; case '4': return 'a';
        case '5': return 's'; case '6': return 'b'; case '7': return 't'; case '8': return 'b';
        case '9': return 'g'; case '@': return 'a'; case '$': return 's';
        default: return c;
    }
}

std::string to_lower_ascii(std::string_view text) {
    std::string out(text);
    for (char& c : out)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return out;
}

// Sperrschrift von Hand, weil std::regex kein Lookbehind kennt (das Original nutzt
// /(?<!\S)\S(?:[.\-_* ]+\S){2,}(?!\S)/). Regel: an einer Wortgrenze beginnt eine Kette aus
// Einzelzeichen, getrennt durch Trenner; sie wird zusammengezogen, wenn sie mindestens DREI Zeichen
// hat und danach Leerraum oder das Textende folgt. Mit zwei Zeichen würden normale
// Einbuchstaben-Wörter verklebt.
std::string collapse_spaced(std::string_view text) {
    std::string out;
    std::size_t i = 0;
    while (i < text.size()) {
        const bool at_boundary = i == 0 || is_space(text[i - 1]);
        if (at_boundary && !is_space(text[i])) {
            std::string letters(1, text[i]);
            std::size_t end = i + 1;       // Ende der bisher gültigen Kette
            std::size_t best_end = 0;      // letztes Ende, hinter dem Leerraum/Textende steht
            std::size_t best_count = 0;
            while (true) {
                std::size_t j = end;
                while (j < text.size() && is_separator(text[j])) ++j;
                if (j == end || j >= text.size() || is_space(text[j])) break;  // kein Trenner oder kein Zeichen danach
                letters += text[j];
                end = j + 1;
                if (end == text.size() || is_space(text[end])) {
                    best_end = end;
                    best_count = letters.size();
                }
            }
            if (best_count >= 3) {
                out += letters.substr(0, best_count);
                i = best_end;
                continue;
            }
        }
        out += text[i++];
    }
    return out;
}

}  // namespace

std::string normalize(std::string_view text) {
    std::string unleeted;
    unleeted.reserve(text.size());
    for (std::size_t i = 0; i < text.size(); ++i) {
        // Das "!" nur übersetzen, wenn direkt danach ein Wortzeichen kommt ("m!st"). Sonst würde
        // aus "m1st!" am Satzende "misti" und rutschte durch.
        const bool bang_in_word = text[i] == '!' && i + 1 < text.size() && is_word_char(text[i + 1]);
        unleeted += bang_in_word ? 'i' : unleet(text[i]);
    }
    return collapse_spaced(unleeted);
}

class WordFilter {
public:
    explicit WordFilter(const std::vector<std::string>& static_words) { add(static_words); }

    void add(const std::vector<std::string>& words) {
        for (const auto& w : words) words_.insert(to_lower_ascii(w));
    }

    // Eigene Wörter (z. B. aus der Datenbank) nachladen. Fehlt die Tabelle noch, startet der Dienst
    // mit der festen Liste statt gar nicht; der Fehler wird gemeldet, nicht verschluckt.
    bool load_custom_words(const std::function<std::vector<std::string>()>& loader) {
        try {
            add(loader());
            return true;
        } catch (const std::exception& e) {
            std::cerr << "Eigene Wörter nicht geladen, weiter mit fester Liste: " << e.what() << '\n';
            return false;
        }
    }

    // BEIDE Fassungen prüfen: die Normalform fängt Verschleierung, das Original fängt Listeneinträge
    // mit Ziffern ("bl0ed") und alles, was die Normalisierung kaputt machen würde.
    std::optional<std::string> find(std::string_view text) const {
        if (auto hit = find_in_words(text)) return hit;
        return find_in_words(normalize(text));
    }

private:
    // Ganze Wörter vergleichen, keine Teilstrings: sonst schlägt "mist" in "Optimist" an.
    std::optional<std::string> find_in_words(std::string_view text) const {
        const std::string lower = to_lower_ascii(text);
        std::size_t i = 0;
        while (i < lower.size()) {
            while (i < lower.size() && !is_word_char(lower[i])) ++i;
            std::size_t start = i;
            while (i < lower.size() && is_word_char(lower[i])) ++i;
            if (i > start) {
                std::string token = lower.substr(start, i - start);
                if (words_.contains(token)) return token;
            }
        }
        return std::nullopt;
    }

    std::unordered_set<std::string> words_;
};

static void expect(const std::optional<std::string>& actual, const std::optional<std::string>& expected,
                   const char* what) {
    if (actual != expected) {
        std::cerr << "FEHLER: " << what << " -> " << actual.value_or("(nichts)") << '\n';
        std::exit(1);
    }
}

int main() {
    WordFilter filter({"mist", "doof", "bl0ed"});  // harmlose Platzhalter

    expect(normalize("ich b i n da"), "ich bin da", "Sperrschrift");
    expect(normalize("a b"), "a b", "zwei Zeichen bleiben");
    expect(normalize("m.1.s-t"), "mist", "Trenner und Leetspeak");
    expect(normalize("das i s t gut"), "das ist gut", "Kette endet vor dem nächsten Wort");

    expect(filter.find("So ein Mist"), "mist", "Klartext");
    expect(filter.find("so ein m1st"), "mist", "Ziffer");
    expect(filter.find("so ein m!st"), "mist", "Ausrufezeichen im Wort");
    expect(filter.find("M1st!"), "mist", "Ausrufezeichen am Ende");
    expect(filter.find("du bist d 0 0 f"), "doof", "gesperrt und verschleiert");
    expect(filter.find("total bl0ed"), "bl0ed", "Listeneintrag mit Ziffer");
    expect(filter.find("Ich bin Optimist"), std::nullopt, "Wortinneres");
    expect(filter.find("Treffen um 15 Uhr!"), std::nullopt, "normale Zahlen");

    const bool loaded = filter.load_custom_words(
        []() -> std::vector<std::string> { throw std::runtime_error("relation \"custom_words\" does not exist"); });
    if (loaded) return 1;
    expect(filter.find("mist"), "mist", "läuft nach Ladefehler weiter");
    filter.load_custom_words([] { return std::vector<std::string>{"Quatsch"}; });
    expect(filter.find("so ein qu4t5ch"), "quatsch", "eigenes Wort");
    std::cout << "ok\n";
}

/*
 * Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern (C++-Fassung)
 *
 * Wozu:      Einen Text ohne LLM danach bewerten, ob er eine harte Anforderung enthält (Beispiel:
 *            "mindestens 3 Jahre Berufserfahrung"). Eine Zahl allein sagt nichts ("seit 20 Jahren am
 *            Markt"); erst der Satz drumherum entscheidet. Die Wortlisten sind Daten, kein Code.
 * Ablauf:    1. Text klein schreiben und in Sätze zerlegen (Satzzeichen, Zeilenumbruch, Aufzählungszeichen).
 *            2. Satz mit Entschärfer ("idealerweise", "keine", ...) überspringen.
 *            3. Enthält der Satz eine harte Phrase ("mehrjährige"), ist das ein Treffer.
 *            4. Sonst: nur wenn ein Kontextwort im Satz steht, die Jahreszahl herausziehen
 *               (Bereich "3-5" zuerst, untere Zahl zählt) und mit der Schwelle vergleichen.
 *            5. Kein Satz hat getroffen -> std::nullopt (im Zweifel durchlassen).
 * Herkunft:  eigenes Projekt (privat): lib/experience-regex.ts, config/experience-rules.json (TypeScript-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13). Text und Wortlisten sind UTF-8. Die Standardbibliothek
 *            hat keinen JSON-Parser: Regeln im echten Projekt z. B. mit nlohmann/json laden.
 * Starten:   g++ -std=c++20 -Wall -Wextra regex-filter-satzbasiert.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <algorithm>
#include <iostream>
#include <optional>
#include <regex>
#include <string>
#include <vector>

struct FilterRules {
    int min_years;
    std::vector<std::string> context_words;  // die Zahl zählt nur, wenn eines davon im selben Satz steht
    std::vector<std::string> hard_phrases;   // genügen sich selbst, auch ohne Zahl
    std::vector<std::string> softeners;      // entschärfen den ganzen Satz
};

namespace {

// std::regex arbeitet auf Bytes, nicht auf Unicode-Zeichen. Mehrbyte-Zeichen (–, •, ·) dürfen deshalb
// NICHT in eine Zeichenklasse [...] (die würde einzelne Bytes treffen), sondern als Alternativen (a|b).
// Reihenfolge ist entscheidend: der Bereich "3-5 Jahre" MUSS vor der einfachen Regel stehen, die
// in "3-5 Jahre" sonst "5 Jahre" findet. \d{1,2}: Jahreszahlen wie "ab 2020" sind keine Erfahrungsjahre.
const std::vector<std::regex> kYearPatterns{
    std::regex(R"((\d{1,2})\s*(?:-|–)\s*\d{1,2}\s*\+?\s*(?:jahr\w*|years?))"),  // Gruppe 1 = untere Zahl
    std::regex(R"((\d{1,2})\s*\+\s*(?:jahr\w*|years?))"),
    std::regex(R"(\b(\d{1,2})\s*(?:jahr\w*|years?))"),
    std::regex(R"(\b(?:mind\.?|mindestens|ab)\s*(\d{1,2})\b)"),
};
// Aufzählungszeichen trennen wie Satzenden: aus einer <li>-Liste wird beim HTML-Entfernen oft EINE
// Zeile, und ein "idealerweise" im letzten Punkt würde sonst alles davor entschärfen.
const std::regex kSentenceSplit(R"([.!?;\n]+|\s(?:-|–|•|·)\s)");

// Nur ASCII plus die deutschen Großumlaute. Für beliebige Sprachen braucht man ICU;
// std::tolower sieht nur einzelne Bytes und lässt "Ä" (zwei Bytes in UTF-8) unverändert.
std::string to_lower(std::string text) {
    for (char& c : text)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    const std::pair<const char*, const char*> umlauts[] = {{"Ä", "ä"}, {"Ö", "ö"}, {"Ü", "ü"}};
    for (const auto& [upper, lower] : umlauts) {
        for (auto pos = text.find(upper); pos != std::string::npos; pos = text.find(upper, pos)) {
            text.replace(pos, 2, lower);
        }
    }
    return text;
}

bool contains_any(const std::string& sentence, const std::vector<std::string>& terms) {
    return std::ranges::any_of(terms, [&](const std::string& t) { return sentence.find(t) != std::string::npos; });
}

struct YearMatch {
    int years;
    std::string text;
};

std::optional<YearMatch> extract_years(const std::string& sentence) {
    for (const auto& pattern : kYearPatterns) {
        std::smatch m;
        // regex_search, nicht regex_match: regex_match verlangt, dass der GANZE Satz passt.
        if (std::regex_search(sentence, m, pattern)) return YearMatch{std::stoi(m[1].str()), m[0].str()};
    }
    return std::nullopt;
}

}  // namespace

// Liefert die Fundstelle (zum Nachvollziehen) oder std::nullopt.
std::optional<std::string> check_requirement(const std::string& text, const FilterRules& rules) {
    const std::string lower = to_lower(text);
    // Token-Iterator mit -1 liefert die Stücke ZWISCHEN den Treffern, also die Sätze.
    for (std::sregex_token_iterator it(lower.begin(), lower.end(), kSentenceSplit, -1), end; it != end; ++it) {
        const std::string sentence = it->str();
        if (sentence.find_first_not_of(" \t\r") == std::string::npos) continue;
        // Entschärfer gilt für den ganzen Satz und kommt zuerst: lieber einen Treffer verpassen
        // als fälschlich aussortieren.
        if (contains_any(sentence, rules.softeners)) continue;

        for (const auto& phrase : rules.hard_phrases)
            if (sentence.find(phrase) != std::string::npos) return phrase;

        if (contains_any(sentence, rules.context_words)) {
            const auto found = extract_years(sentence);
            if (found && found->years >= rules.min_years) return found->text;
        }
    }
    return std::nullopt;
}

static void expect(const FilterRules& rules, const std::string& text, const std::optional<std::string>& expected) {
    const auto actual = check_requirement(text, rules);
    if (actual != expected) {
        std::cerr << "FEHLER bei: " << text << " -> " << actual.value_or("(nichts)") << '\n';
        std::exit(1);
    }
}

int main() {
    // Alles klein geschrieben, weil gegen klein geschriebenen Text verglichen wird.
    const FilterRules rules{
        3,
        {"erfahrung", "experience"},
        {"mehrjährige", "langjährige", "proven experience"},
        {"von vorteil", "wünschenswert", "idealerweise", "nice to have", "keine", "ohne", "nicht erforderlich",
         "erste erfahrung"}};

    expect(rules, "Du bringst mindestens 3 Jahre Berufserfahrung mit.", "3 jahre");
    expect(rules, "Wir sind seit 20 Jahren am Markt. Erfahrung mit Java hilft.", std::nullopt);
    expect(rules, "Idealerweise 5 Jahre Erfahrung.", std::nullopt);
    expect(rules, "Keine Berufserfahrung nötig, 3 Jahre Erfahrung sind kein Muss.", std::nullopt);
    expect(rules, "2-4 Jahre Erfahrung", std::nullopt);  // die untere Zahl (2) zählt, nicht die 4
    expect(rules, "3-5 Jahre Erfahrung", "3-5 jahre");
    expect(rules, "Erfahrung: 5+ years", "5+ years");
    expect(rules, "Mehrjährige Praxis im Vertrieb", "mehrjährige");
    expect(rules, "Erfahrung im Team ab 2020 aufgebaut", std::nullopt);  // Jahreszahl ist keine Dauer
    expect(rules, "Langjährige Erfahrung in Java - idealerweise Kenntnisse in Kotlin", "langjährige");
    expect(rules, "ÜBER 5 JAHRE ERFAHRUNG • WÜNSCHENSWERT: KOTLIN", "5 jahre");
    std::cout << "ok\n";
}

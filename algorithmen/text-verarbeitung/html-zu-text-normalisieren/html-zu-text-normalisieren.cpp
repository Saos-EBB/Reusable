/*
 * HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt) (C++-Fassung)
 *
 * Wozu:      Aus gescraptem HTML wird schlichter Text mit etwas Struktur (Überschriften als "## ",
 *            Listenpunkte als "- "). Nur Regex, kein Parser: reicht für Fließtext, ist aber KEIN
 *            Sicherheits-Sanitizer.
 * Ablauf:    1. HTML-Kommentare, dann <script>/<style> samt Inhalt entfernen (auch </script > und ein offenes <script>).
 *            2. Öffnende Struktur-Tags in Textmarker übersetzen (h1-h6, li, br/p/div/ul/ol).
 *            3. Alle übrigen Tags entfernen, auch am Stringende abgeschnittene ("</ul").
 *            4. Entities GENAU EINMAL dekodieren, und erst jetzt.
 *            5. Zeilen trimmen, drei und mehr Zeilenumbrüche auf zwei kürzen, Gesamttext trimmen.
 * Herkunft:  eigenes Projekt (privat): lib/normalize-description.ts (TypeScript-Original)
 * Braucht:   nichts (C++20; geprüft mit g++ 13). Ein- und Ausgabe sind UTF-8-Bytes.
 * Starten:   g++ -std=c++20 -Wall -Wextra html-zu-text-normalisieren.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <charconv>
#include <iostream>
#include <map>
#include <regex>
#include <string>
#include <string_view>

namespace {

// std::regex ist langsam beim Übersetzen: Muster einmal als Konstanten anlegen, nicht pro Aufruf.
// Fallstrick libstdc++: der Matcher arbeitet rekursiv, ein nicht gieriges [\s\S]*? über sehr lange
// Strecken (zigtausend Zeichen <script>-Inhalt) kann den Stack sprengen. Für große Seiten script/style
// besser von Hand mit find() ausschneiden oder eine andere Regex-Bibliothek (RE2, PCRE2) nehmen.
const auto kFlags = std::regex::ECMAScript | std::regex::icase | std::regex::optimize;
const std::regex kScriptStyle(R"(<(script|style)\b[^>]*>[\s\S]*?(?:</\1\s*>|$))", kFlags);
// Kommentare zuerst (samt Inhalt, auch ein offener bis zum Ende): kAnyTag verlangt nach "<" einen Buchstaben.
const std::regex kComment(R"(<!--[\s\S]*?(?:-->|$))", kFlags);
// (?:\s[^<>]*)? erlaubt Attribute, ohne dass <li> auch <link> trifft.
const std::regex kHeading(R"(<h[1-6](?:\s[^<>]*)?\s*/?>)", kFlags);
const std::regex kListItem(R"(<li(?:\s[^<>]*)?\s*/?>)", kFlags);
const std::regex kBlockBreak(R"(<(?:br|p|div|ul|ol)(?:\s[^<>]*)?\s*/?>)", kFlags);
// ">" optional: ein abgeschnittenes "</ul" am Ende fällt mit weg. "3 < 5" bleibt unberührt.
const std::regex kAnyTag(R"(</?[a-zA-Z][^<>]*>?)", kFlags);
const std::regex kEntity(R"(&(#x?[0-9a-f]+|[a-z]+);)", kFlags);
const std::regex kManyNewlines(R"(\n{3,})");

const std::map<std::string, std::string, std::less<>> kNamedEntities{
    {"amp", "&"}, {"lt", "<"}, {"gt", ">"}, {"quot", "\""}, {"apos", "'"}, {"nbsp", " "},
    {"ndash", "–"}, {"mdash", "—"}, {"hellip", "…"}};

// Codepoint -> UTF-8. In C++ gibt es dafür nichts Fertiges ohne Umwege.
std::string to_utf8(unsigned long cp) {
    std::string out;
    if (cp < 0x80) {
        out += static_cast<char>(cp);
    } else if (cp < 0x800) {
        out += static_cast<char>(0xC0 | (cp >> 6));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
        out += static_cast<char>(0xE0 | (cp >> 12));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
        out += static_cast<char>(0xF0 | (cp >> 18));
        out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    }
    return out;
}

std::string lower_ascii(std::string text) {
    for (char& c : text)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return text;
}

std::string decode_entity(const std::string& whole, const std::string& code) {
    if (code[0] == '#') {
        const bool hex = code.size() > 1 && (code[1] == 'x' || code[1] == 'X');
        const char* first = code.data() + (hex ? 2 : 1);
        const char* last = code.data() + code.size();
        unsigned long num = 0;
        // from_chars wirft nicht und meldet Überlauf über ec.
        const auto [ptr, ec] = std::from_chars(first, last, num, hex ? 16 : 10);
        const bool surrogate = num >= 0xD800 && num <= 0xDFFF;  // in UTF-8 nicht darstellbar
        if (ec != std::errc{} || ptr != last || num == 0 || num > 0x10FFFF || surrogate) return whole;
        return to_utf8(num);
    }
    const auto it = kNamedEntities.find(lower_ascii(code));
    return it != kNamedEntities.end() ? it->second : whole;
}

// std::regex_replace kennt keine Ersetzungsfunktion, also selbst über die Treffer laufen.
// EIN Durchlauf über die Eingabe: die Ausgabe wird nicht erneut durchsucht ("&amp;amp;" -> "&amp;").
std::string decode_entities_once(const std::string& text) {
    std::string out;
    auto last_end = text.cbegin();
    for (std::sregex_iterator it(text.cbegin(), text.cend(), kEntity), end; it != end; ++it) {
        out.append(last_end, (*it)[0].first);
        out += decode_entity(it->str(0), it->str(1));
        last_end = (*it)[0].second;
    }
    out.append(last_end, text.cend());
    return out;
}

std::string_view trim(std::string_view text) {
    constexpr std::string_view kSpace = " \t\r\n\f\v";
    const auto first = text.find_first_not_of(kSpace);
    if (first == std::string_view::npos) return {};
    return text.substr(first, text.find_last_not_of(kSpace) - first + 1);
}

std::string trim_lines(std::string_view text) {
    std::string out;
    std::size_t start = 0;
    while (true) {
        const auto nl = text.find('\n', start);
        out += trim(text.substr(start, nl == std::string_view::npos ? nl : nl - start));
        if (nl == std::string_view::npos) break;
        out += '\n';
        start = nl + 1;
    }
    return out;
}

}  // namespace

std::string html_to_text(const std::string& html) {
    std::string text = std::regex_replace(std::regex_replace(html, kComment, ""), kScriptStyle, "");

    // Nur öffnende Tags übersetzen; die schließenden fallen im nächsten Schritt weg.
    text = std::regex_replace(text, kHeading, "\n\n## ");
    text = std::regex_replace(text, kListItem, "\n- ");
    text = std::regex_replace(text, kBlockBreak, "\n");

    text = std::regex_replace(text, kAnyTag, "");

    // Erst NACH dem Tag-Entfernen dekodieren, sonst wird aus dem als Text gemeinten
    // "&lt;script&gt;" wieder Markup.
    text = decode_entities_once(text);

    text = trim_lines(text);
    text = std::regex_replace(text, kManyNewlines, "\n\n");
    return std::string(trim(text));
}

static void expect(const std::string& html, const std::string& expected) {
    const std::string actual = html_to_text(html);
    if (actual != expected) {
        std::cerr << "FEHLER: erwartet [" << expected << "], bekommen [" << actual << "]\n";
        std::exit(1);
    }
}

int main() {
    expect(R"(<h2>Titel</h2><ul><li>Erstens</li><li class="x">Zweitens</li></ul>)", "## Titel\n\n- Erstens\n- Zweitens");
    expect("<div>Text<script>alert(1)</script><style>.x{color:red}</style><p>Mehr Text</p></div>", "Text\nMehr Text");
    expect("<ul><li>Punkt</li></ul", "- Punkt");
    expect("<p>a</p><!-- versteckt: geheim -->b", "ab");
    expect("a<!-- nie geschlossen <b>x</b>", "a");
    expect("<script>x()</script >Text<script>unclosed()", "Text");
    expect("Spring &amp; Kotlin", "Spring & Kotlin");
    expect("Spring &amp;amp; Kotlin", "Spring &amp; Kotlin");
    expect("Tippe &lt;b&gt; f&uuml;r fett", "Tippe <b> f&uuml;r fett");
    expect("&#8211; &#x2013; &#x110000;", "– – &#x110000;");
    expect("A\n\n\n\n\nB   \n3 < 5", "A\n\nB\n3 < 5");
    expect("", "");
    expect("Schon sauberer Text\n\nmit Absatz.", "Schon sauberer Text\n\nmit Absatz.");
    std::cout << "ok\n";
}

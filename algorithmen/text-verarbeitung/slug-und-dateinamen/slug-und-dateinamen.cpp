/*
 * Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten) (C++-Fassung)
 *
 * Wozu:      Aus beliebigem Text einen Namen machen, der in Dateinamen und URL-Pfaden gefahrlos ist:
 *            nur a-z, 0-9 und Bindestrich.
 * Ablauf:    1. Gemeinsame Normalisierung in EINEM Durchlauf über die UTF-8-Bytes: ASCII-Buchstaben klein,
 *               deutsche Umlaute ausschreiben, jede Folge anderer Zeichen zu EINEM "-", Ränder säubern.
 *            2. file_slug: zusätzlich auf 40 Zeichen kürzen und hängende "-" entfernen.
 *            3. search_slug: dieselbe Normalisierung OHNE Kürzung (URL-Pfade, Suchbegriffe).
 * Herkunft:  eigenes Projekt (privat): lib/slugify.ts (TypeScript-Original); eigenes Projekt (privat): web/api/_mail.js (ordner)
 * Braucht:   nichts (C++20; geprüft mit g++ 13). Eingabe ist UTF-8. Unterschied zu den anderen
 *            Sprachfassungen: andere Akzente (é) werden hier zu "-", nicht zu "e"; dafür bräuchte man
 *            Unicode-Normalisierung (ICU), die die Standardbibliothek nicht hat.
 * Starten:   g++ -std=c++20 -Wall -Wextra slug-und-dateinamen.cpp -o /tmp/demo && /tmp/demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra und Ausführen
 */
#include <array>
#include <iostream>
#include <string>
#include <string_view>
#include <utility>

namespace {

constexpr std::size_t kMaxFileSlug = 40;

// Umlaute sind in UTF-8 je zwei Bytes; Groß- und Kleinform stehen beide hier, weil es für
// Nicht-ASCII kein tolower gibt.
constexpr std::array<std::pair<std::string_view, std::string_view>, 7> kUmlauts{{
    {"ä", "ae"}, {"ö", "oe"}, {"ü", "ue"}, {"Ä", "ae"}, {"Ö", "oe"}, {"Ü", "ue"}, {"ß", "ss"},
}};

std::string normalize(std::string_view text) {
    std::string out;
    bool pending_dash = false;  // Trenner erst schreiben, wenn danach noch ein gültiges Zeichen kommt
    auto emit = [&](std::string_view piece) {
        // So entstehen weder doppelte noch führende oder hängende Bindestriche; ein Nachputzen entfällt.
        if (pending_dash && !out.empty()) out += '-';
        pending_dash = false;
        out += piece;
    };
    for (std::size_t i = 0; i < text.size();) {
        const char c = text[i];
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
            emit(text.substr(i, 1));
            ++i;
        } else if (c >= 'A' && c <= 'Z') {
            const char lower = static_cast<char>(c - 'A' + 'a');
            emit(std::string_view(&lower, 1));
            ++i;
        } else {
            bool replaced = false;
            for (const auto& [from, to] : kUmlauts) {
                if (text.substr(i).starts_with(from)) {
                    emit(to);
                    i += from.size();
                    replaced = true;
                    break;
                }
            }
            if (!replaced) {
                // Positivliste: alles andere (auch jedes einzelne Byte fremder UTF-8-Zeichen) ist Trenner.
                pending_dash = true;
                ++i;
            }
        }
    }
    return out;
}

}  // namespace

// Für Dateinamen: gekürzt. Kann leer sein ("???"), der Aufrufer braucht dann einen Ersatzwert.
std::string file_slug(std::string_view text) {
    std::string slug = normalize(text);
    if (slug.size() > kMaxFileSlug) {
        // Byteweise kürzen ist hier sicher, weil der Slug nur noch ASCII enthält.
        slug.resize(kMaxFileSlug);
        // Nach dem Schnitt kann wieder ein "-" am Ende stehen (Schnitt an der Wortgrenze).
        while (!slug.empty() && slug.back() == '-') slug.pop_back();
    }
    return slug;
}

// Für URL-Pfade und Suchbegriffe: NICHT kürzen, sonst ändert sich still der Suchbegriff.
std::string search_slug(std::string_view text) { return normalize(text); }

static void expect(const std::string& actual, const std::string& expected) {
    if (actual != expected) {
        std::cerr << "FEHLER: erwartet " << expected << ", bekommen " << actual << '\n';
        std::exit(1);
    }
}

int main() {
    expect(search_slug("Tante Bär"), "tante-baer");
    expect(search_slug("  Größe & Maß: Übersicht!  "), "groesse-mass-uebersicht");
    expect(search_slug("Café Crème"), "caf-cr-me");  // siehe Kopf: ohne ICU keine Akzent-Auflösung
    expect(search_slug("../../etc/passwd"), "etc-passwd");
    expect(search_slug("???"), "");

    const std::string long_title = "Junior Fullstack JavaScript TypeScript Entwickler";
    expect(search_slug(long_title), "junior-fullstack-javascript-typescript-entwickler");
    expect(file_slug(long_title), "junior-fullstack-javascript-typescript-e");
    expect(file_slug(std::string(39, 'a') + " bcd"), std::string(39, 'a'));  // Schnitt fällt auf den Bindestrich
    std::cout << "ok\n";
}

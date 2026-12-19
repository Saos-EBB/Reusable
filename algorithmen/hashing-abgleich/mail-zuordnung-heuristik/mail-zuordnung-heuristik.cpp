/*
 * Mails Datensätzen zuordnen: Adresse, rekonstruierter Betreff, mehrdeutig heißt nichts setzen
 * Wozu:      Ein Programm hat Mails verschickt (hier: Bewerbungen), aber weder Message-ID noch Betreff
 *            gespeichert. Später sollen gesendete Mails und eingehende Antworten wieder dem richtigen Datensatz
 *            zugeordnet werden. Das geht nur als Heuristik, und eine falsche Zuordnung ist schlimmer als keine.
 * Ablauf:    1. Betreff rekonstruieren: er wurde aus Titel + Firma gebaut, also lässt er sich neu berechnen.
 *            2. Antwort-Betreff bereinigen: "Re:/AW:/WG:/Fwd:" und Tags wie "[extern]-" wiederholt vorn abschälen.
 *            3. Gesendete Mails: Treffer über exakte Empfängeradresse ODER Betreff; teilen sich mehrere Datensätze
 *               die Adresse, entscheidet nur der Betreff; die älteste Mail zählt.
 *            4. Antworten: (a) Betreff passt auf genau einen Datensatz -> zugeordnet, egal welche Absender-Domain;
 *               (b) sonst Domain: genau ein Kandidat oder Betreff trennt -> zugeordnet;
 *               (c) Domain passt, aber mehrere Kandidaten -> als Kandidatenliste an den Menschen.
 *            5. Nur Lücken füllen, vorhandene Werte nie überschreiben.
 * Herkunft:  eigenes Projekt (privat): lib/mail-match.ts, test/mail-match.test.ts (TypeScript, hier nach C++ übertragen)
 * Braucht:   C++20 (geprüft mit g++ 13)
 * Starten:   g++ -std=c++20 -Wall -Wextra mail-zuordnung-heuristik.cpp -o demo && ./demo
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./demo
 *
 * Einschränkung: Kleinschreibung nur für ASCII (ein Betreff mit "Ä" gegen "ä" gilt als verschieden). Für echte
 * Mails eine Unicode-Bibliothek (ICU) nehmen. Zeitpunkte sind ISO-8601-Strings in UTC; die lassen sich als
 * Text vergleichen.
 */
#include <algorithm>
#include <cassert>
#include <cctype>
#include <cstddef>
#include <iostream>
#include <optional>
#include <regex>
#include <string>
#include <vector>

struct Application {
    std::string id, title, company;
    std::optional<std::string> email;              // Empfängeradresse; kann fehlen
    std::optional<std::string> sent_at;            // leer = noch nicht gesendet (bzw. unbekannt)
    std::optional<std::string> reply_received_at;
};

struct SentMail {
    std::vector<std::string> to;
    std::string subject, date;
};

struct InboxReply {
    std::string from, subject, date;
};

static std::string lower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return s;
}

static std::string trim(const std::string& s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    return s.substr(first, s.find_last_not_of(" \t\r\n") - first + 1);
}

// Dieselbe Regel, mit der der Betreff beim Versenden gebaut wurde. Solange Versand und Abgleich diese eine
// Funktion teilen, muss der Betreff nicht gespeichert werden.
std::string expected_subject(const Application& a) { return lower("bewerbung als " + a.title + " bei " + a.company); }

// "AW: [extern]- Re: Betreff " -> "betreff". Mailprogramme hängen Präfixe davor, oft mehrfach; Firmen-Gateways
// setzen Tags in eckigen Klammern dazu. In einer Schleife abschälen, bis sich nichts mehr ändert: ein einzelner
// Durchlauf erwischt "AW: [extern]- Re:" nicht.
std::string normalize_reply_subject(const std::string& subject) {
    // static: std::regex zu bauen ist teuer, also einmal statt bei jedem Aufruf.
    static const std::regex prefix(R"(^\s*(re|aw|antwort|wg|fwd|fw)\s*:\s*)", std::regex::icase);
    static const std::regex tag(R"(^\s*\[[^\]]*\]\s*-?\s*)");
    static const std::regex spaces(R"(\s+)");
    std::string s = trim(subject), prev;
    do {
        prev = s;
        s = std::regex_replace(s, prefix, "", std::regex_constants::format_first_only);
        s = std::regex_replace(s, tag, "", std::regex_constants::format_first_only);
    } while (s != prev);
    return lower(trim(std::regex_replace(s, spaces, " ")));
}

static std::string domain_of(const std::string& email) { return lower(email.substr(email.find('@') + 1)); }

// Ergebnisse nennen Positionen in den übergebenen Listen, keine Zeiger. Zeiger auf Elemente wären ungültig, sobald
// der Aufrufer eine temporäre Liste übergibt (match_sent(mails, {a, b})) oder seinen vector verändert.
struct SentMatch {
    std::size_t application;  // Index in applications
    std::size_t mail;         // Index in mails
};

// Ordnet gesendete Mails den Datensätzen OHNE sent_at zu. Bewusst kein Punktesystem: zwei klare Schlüssel
// (Adresse, Betreff), und wenn es mehrdeutig bleibt, wird nichts gesetzt.
std::vector<SentMatch> match_sent(const std::vector<SentMail>& mails, const std::vector<Application>& applications) {
    std::vector<SentMatch> matches;
    for (std::size_t i = 0; i < applications.size(); ++i) {
        const Application& app = applications[i];
        if (app.sent_at) continue;  // nur Lücken füllen, nie einen echten Wert überschreiben
        const std::optional<std::string> address = app.email ? std::optional(lower(*app.email)) : std::nullopt;
        const std::string subject = expected_subject(app);
        auto subject_hits = [&](const SentMail& m) { return lower(trim(m.subject)) == subject; };
        auto address_hits = [&](const SentMail& m) {
            return address && std::any_of(m.to.begin(), m.to.end(), [&](const std::string& t) { return lower(t) == *address; });
        };
        // Mehrere offene Datensätze an dieselbe Adresse (zwei Stellen bei einer Firma): dann zählt nur der Betreff.
        const bool shared = address && std::count_if(applications.begin(), applications.end(), [&](const Application& o) {
            return !o.sent_at && o.email && lower(*o.email) == *address;
        }) > 1;

        // Die älteste passende Mail ist die eigentliche Bewerbung, spätere an dieselbe Adresse sind Nachfragen.
        std::optional<std::size_t> oldest;
        for (std::size_t k = 0; k < mails.size(); ++k) {
            // Zwei gleichwertige Schlüssel: die Adresse kann im Datensatz fehlen, der Betreff ist immer berechenbar.
            const bool usable = shared ? subject_hits(mails[k]) : (subject_hits(mails[k]) || address_hits(mails[k]));
            if (usable && (!oldest || mails[k].date < mails[*oldest].date)) oldest = k;
        }
        if (oldest) matches.push_back({i, *oldest});  // kein Treffer oder mehrdeutig: lieber nichts setzen als raten
    }
    return matches;
}

struct ReplyMatch {
    std::size_t application;  // Index in applications
    std::size_t reply;        // Index in replies
};

// Gehört sicher zu einem der Kandidaten, aber nicht klar zu welchem. Die Entscheidung trifft ein Mensch.
struct AmbiguousReply {
    std::size_t reply;  // Index in replies
    std::vector<std::string> candidate_ids;
};

struct ReplyClassification {
    std::vector<ReplyMatch> matched;
    std::vector<AmbiguousReply> ambiguous;
};

ReplyClassification classify_replies(const std::vector<InboxReply>& replies, const std::vector<Application>& applications) {
    ReplyClassification result;
    for (std::size_t n = 0; n < replies.size(); ++n) {
        const InboxReply& reply = replies[n];
        const std::string subject = normalize_reply_subject(reply.subject);
        std::vector<std::size_t> by_subject, candidates, narrowed;
        for (std::size_t i = 0; i < applications.size(); ++i) {
            const Application& a = applications[i];
            if (!a.sent_at || !a.email) continue;
            if (*a.sent_at > reply.date) continue;  // eine Antwort kann nicht vor der Bewerbung gekommen sein
            const bool subject_hits = expected_subject(a) == subject;
            if (subject_hits) by_subject.push_back(i);
            if (domain_of(*a.email) == domain_of(reply.from)) {
                candidates.push_back(i);
                if (subject_hits) narrowed.push_back(i);
            }
        }
        // (a) Betreff schlägt Domain. Firmen antworten oft von einer anderen Domain als der angeschriebenen
        //     (Tochterfirma, Bewerberportal, Weiterleitung). Aber nur bei GENAU einem Treffer.
        if (by_subject.size() == 1) {
            result.matched.push_back({by_subject[0], n});
            continue;
        }
        // (b) Domain des Absenders gegen die Domain der angeschriebenen Adresse.
        if (candidates.empty()) continue;  // keine Verbindung: nicht anfassen, auch nicht anbieten
        if (narrowed.size() == 1 || candidates.size() == 1) {
            result.matched.push_back({narrowed.size() == 1 ? narrowed[0] : candidates[0], n});
            continue;
        }
        // (c) Mehrdeutig: die noch unbeantworteten Kandidaten zur Auswahl anbieten.
        std::vector<std::string> unanswered;
        for (std::size_t i : candidates)
            if (!applications[i].reply_received_at) unanswered.push_back(applications[i].id);
        if (!unanswered.empty()) result.ambiguous.push_back({n, unanswered});
    }
    return result;
}

// ---- Demo ---- (Adressen nur auf example.com / example.org)
static std::string day(int d) { return std::string("2026-07-") + (d < 10 ? "0" : "") + std::to_string(d) + "T00:00:00Z"; }

int main() {
    using Ids = std::vector<std::string>;
    const std::string subject_junior = "Bewerbung als Junior Developer bei Acme";
    assert(normalize_reply_subject("AW: [extern]- Re:  " + subject_junior + " ") == lower(subject_junior));

    // Gesendete Mails
    const std::vector<Application> open{
        {"j", "Junior Developer", "Acme", "jobs@example.com", {}, {}},
        {"s", "Senior Developer", "Acme", "jobs@example.com", {}, {}},
    };
    const std::vector<Application> only_junior{open[0]};
    const std::vector<SentMail> mails{
        {{"jobs@example.com"}, "Nachfrage zu meiner Bewerbung", day(20)},
        {{"Jobs@Example.com"}, subject_junior, day(5)},
    };
    assert(match_sent(mails, only_junior).at(0).mail == 1);  // die älteste, nicht die Nachfrage
    const auto both = match_sent({mails[1]}, open);
    assert(both.size() == 1 && both[0].application == 0);           // der Betreff trennt
    assert(match_sent({mails[0]}, open).empty());                    // geteilte Adresse, Betreff sagt nichts
    assert(match_sent(mails, {{"j", "Junior Developer", "Acme", "jobs@example.com", day(1), {}}}).empty());  // nie überschreiben
    assert(match_sent(mails, {{"j", "Junior Developer", "Acme", {}, {}, {}}}).size() == 1);  // ohne Adresse: Betreff reicht

    // Antworten
    const Application junior{"j", "Junior Developer", "Acme", "jobs@example.com", day(5), {}};
    const Application senior{"s", "Senior Developer", "Acme", "jobs@example.com", day(6), {}};

    auto r = classify_replies({{"hr@example.org", "AW: " + subject_junior, day(10)}}, {junior, senior});
    assert(r.matched.size() == 1 && r.matched[0].application == 0);  // (a) andere Domain, eindeutiger Betreff

    r = classify_replies({{"jobs@example.com", "AW: " + subject_junior, day(2)}}, {junior});
    assert(r.matched.empty() && r.ambiguous.empty());  // vor dem Versand kann keine Antwort kommen

    const std::vector<InboxReply> vague{{"hr@example.com", "Ihre Bewerbung", day(10)}};
    r = classify_replies(vague, {junior});
    assert(r.matched.size() == 1);  // (b) Domain passt, nur ein Kandidat

    r = classify_replies(vague, {junior, senior});
    assert(r.matched.empty() && (r.ambiguous.at(0).candidate_ids == Ids{"j", "s"}));  // (c) an den Menschen

    Application answered = junior;
    answered.reply_received_at = day(8);
    r = classify_replies(vague, {answered, senior});
    assert((r.ambiguous.at(0).candidate_ids == Ids{"s"}));  // schon beantwortete fallen aus der Auswahl

    const Application twin{"t", "Junior Developer", "Acme", "office@example.net", day(5), {}};
    r = classify_replies({{"x@example.org", "Re: " + subject_junior, day(10)}}, {junior, twin});
    assert(r.matched.empty() && r.ambiguous.empty());  // gleicher Betreff zweimal, dritte Domain: nicht raten
    std::cout << "ok\n";
}

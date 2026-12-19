/*
 * Zustandsautomat als Übergangstabelle (constexpr-Array)
 * Wozu:      Ein Datensatz durchläuft feste Zustände (hier eine Herausforderung: beantragt, wartend,
 *            aktiv, beendet, abgelaufen). Statt if-Ketten in jedem Service stehen alle erlaubten
 *            Wechsel in EINER Tabelle; alles, was dort nicht steht, ist verboten.
 * Ablauf:    1. Tabelle als constexpr-Array von Zeilen {von, Ereignis, nach}.
 *            2. transition(status, event) sucht die Zeile und wirft bei unbekannter Kombination.
 *            3. Der Service schreibt den neuen Status mit einem bedingten Update
 *               (UPDATE ... SET status = neu WHERE id = ? AND status = alt): trifft es 0 Zeilen, war
 *               jemand anderes schneller.
 *            4. Ein Zeitgeber (Cron) löst zeitgesteuerte Ereignisse aus (Ablauf, Auto-Abbruch nach 24 h).
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/(intern), (intern);
 *            YourBrand: backend/src/modules/(intern)/(intern)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20)
 * Starten:   g++ -std=c++20 -Wall -Wextra zustandsautomat-als-uebergangstabelle.cpp -o /tmp/fsm && /tmp/fsm
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./fsm
 */
#include <array>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

enum class Status { Pending, Waiting, Active, Closed, Expired };
enum class Event { Approve, Accept, Expire, Close };

struct Rule {
    Status from;
    Event event;
    Status to;
};

// Flache Liste statt verschachtelter Map: bei einer Handvoll Regeln ist lineare Suche schneller als
// jede Map, und die Tabelle ist constexpr. Endzustände (Closed, Expired) haben schlicht keine Zeile;
// anders als bei Record<Status, …> in TypeScript erzwingt hier nichts, dass man an jeden Status denkt.
constexpr std::array RULES{
    Rule{Status::Pending, Event::Approve, Status::Waiting},
    Rule{Status::Waiting, Event::Accept, Status::Active},
    Rule{Status::Waiting, Event::Expire, Status::Expired},
    Rule{Status::Active, Event::Close, Status::Closed},
};

// Ohne Ausnahme und constexpr: so lässt sich die Tabelle schon zur Übersetzungszeit prüfen.
constexpr std::optional<Status> next_status(Status status, Event event) {
    for (const Rule& r : RULES) {
        if (r.from == status && r.event == event) return r.to;
    }
    return std::nullopt;
}
static_assert(next_status(Status::Pending, Event::Approve) == Status::Waiting);
static_assert(!next_status(Status::Closed, Event::Approve));  // Endzustand hat keine Ausgänge

struct BadTransition : std::logic_error {
    using std::logic_error::logic_error;
};
struct Conflict : std::runtime_error {
    using std::runtime_error::runtime_error;
};

// Rein: liefert den Folgestatus, ändert nichts.
Status transition(Status status, Event event) {
    if (const auto next = next_status(status, event)) return *next;
    throw BadTransition("Ungueltiger Uebergang: " + std::to_string(static_cast<int>(status)) + " + " +
                        std::to_string(static_cast<int>(event)));
}

struct Challenge {
    int id;
    Status status;
    long created_at;  // Sekunden
    long ends_at;
};

// Steht für die Datenbank.
struct ChallengeStore {
    std::map<int, Challenge> rows;

    // Steht für: UPDATE challenges SET status = $3 WHERE id = $1 AND status = $2; betroffene Zeilen == 1.
    bool update_status_if(int id, Status expected, Status next) {
        const auto it = rows.find(id);
        if (it == rows.end() || it->second.status != expected) return false;
        it->second.status = next;
        return true;
    }
};

class ChallengeService {
    ChallengeStore& store_;

public:
    explicit ChallengeService(ChallengeStore& store) : store_(store) {}

    // `seen` per Wert: der Stand, auf dem der Aufrufer entschieden hat.
    // Fallstrick: Die Tabelle prüft nur die REGEL. Kommen zwei Anfragen gleichzeitig (Annehmen und
    // Ablauf-Cron), lesen beide Waiting, beide Übergänge sind erlaubt, und der spätere Schreiber
    // gewinnt still. Dem Original fehlte dieser Schutz. Das bedingte Update lässt nur den schreiben,
    // der den erwarteten Status noch vorfindet.
    Status apply(Challenge seen, Event event) {
        const Status next = transition(seen.status, event);            // 1. Regel prüfen
        if (!store_.update_status_if(seen.id, seen.status, next))      // 2. atomar schreiben
            throw Conflict("Status von " + std::to_string(seen.id) + " hat sich inzwischen geaendert");
        return next;
    }

    // Vom Cron aufgerufen. now wird hereingereicht, damit Tests die Zeit bestimmen.
    void tick(long now) {
        constexpr long day = 24 * 3600;
        for (const auto& [id, row] : store_.rows) {
            std::optional<Event> event;
            if (row.status == Status::Active && row.ends_at < now) event = Event::Close;
            else if (row.status == Status::Waiting && row.created_at < now - day) event = Event::Expire;
            if (!event) continue;
            try {
                apply(row, *event);  // ändert nur den Wert, nicht die Schlüssel: die Schleife bleibt gültig
            } catch (const Conflict&) {
                // Jemand war schneller; der nächste Lauf sieht den neuen Stand.
            }
        }
    }
};

template <typename E, typename F>
static bool fails(F&& f) {
    try { f(); } catch (const E&) { return true; }
    return false;
}

int main() {
    CHECK(transition(Status::Pending, Event::Approve) == Status::Waiting);
    CHECK(fails<BadTransition>([] { transition(Status::Pending, Event::Close); }));
    CHECK(fails<BadTransition>([] { transition(Status::Closed, Event::Approve); }));

    constexpr long hour = 3600;
    ChallengeStore store;
    ChallengeService service(store);
    store.rows[1] = {1, Status::Waiting, 0, 48 * hour};
    store.rows[2] = {2, Status::Active, 0, 2 * hour};
    store.rows[3] = {3, Status::Waiting, 20 * hour, 99 * hour};

    // Rennen: zwei Aufrufer haben denselben Stand Waiting gelesen.
    const Challenge seen_by_user = store.rows.at(1), seen_by_cron = store.rows.at(1);
    CHECK(service.apply(seen_by_user, Event::Accept) == Status::Active);                 // der Erste gewinnt
    CHECK(fails<Conflict>([&] { service.apply(seen_by_cron, Event::Expire); }));         // der Zweite: Konflikt
    CHECK(store.rows.at(1).status == Status::Active);                                    // nichts überschrieben

    service.tick(3 * hour);
    CHECK(store.rows.at(2).status == Status::Closed && store.rows.at(3).status == Status::Waiting);
    service.tick(45 * hour);
    CHECK(store.rows.at(3).status == Status::Expired);  // Auto-Abbruch nach 24 h
    service.tick(45 * hour);                            // idempotent
    std::puts("ok");
}

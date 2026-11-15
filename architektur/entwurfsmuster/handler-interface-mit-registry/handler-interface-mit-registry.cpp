/*
 * Erweiterbare Spiele über abstrakte Handler-Klasse, Registry und Zustand als Schlüssel-Wert-Dokument
 * Wozu:      Mehrere Varianten derselben Sache (hier Mini-Spiele) sollen dazukommen können, ohne dass
 *            der aufrufende Dienst oder das Datenbankschema sich ändert. Jede Variante steckt hinter
 *            derselben abstrakten Klasse; der Zustand ist ein Dokument in EINER Tabelle mit Typ-Spalte.
 * Ablauf:    1. Abstrakte Klasse GameHandler: create_initial_state, apply_move, get_winner, shape_board_update.
 *            2. Jedes Spiel leitet davon ab und wird unter seinem game_type in der Registry angemeldet.
 *            3. Der Dienst holt zur Zeile {game_type, state} den Handler, ruft apply_move und speichert
 *               den neuen Zustand zurück.
 *            4. Nach außen geht nie der rohe Zustand, sondern shape_board_update(state).
 * Herkunft:  YourBrand: backend/src/modules/(intern)/games/game-handler.interface.ts, game.registry.ts,
 *            rps.handler.ts, tictactoe.handler.ts; Begründung: backend/docs/adr/0001-(intern)
 * Braucht:   nichts (geprüft mit g++ 13, -std=c++20). State = map<string,int> steht für ein JSON-Dokument;
 *            mit einer JSON-Bibliothek (z. B. nlohmann/json) wäre es deren Objekttyp.
 * Starten:   g++ -std=c++20 -Wall -Wextra handler-interface-mit-registry.cpp -o /tmp/games && /tmp/games
 * Geprüft:   ja, am 2026-11-15 mit g++ -std=c++20 -Wall -Wextra ... && ./games
 */
#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "FEHLER: %s\n", #cond); std::exit(1); } } while (0)

using State = std::map<std::string, int>;
enum class Role { Initiator = 1, Target = 2 };

struct MoveResult {
    State new_state;
    bool finished;
};

struct InvalidMove : std::runtime_error {
    using std::runtime_error::runtime_error;
};

class GameHandler {
public:
    // Fallstrick: ohne virtuellen Destruktor ruft `delete` über den Basiszeiger (hier via unique_ptr)
    // den Destruktor der abgeleiteten Klasse nicht auf.
    virtual ~GameHandler() = default;
    virtual std::string game_type() const = 0;
    virtual State create_initial_state() const = 0;
    // const-Methode + const-Referenz: der Compiler erzwingt, dass apply_move weder den Handler noch
    // den übergebenen Zustand ändert. Damit ist sie rein und ohne Datenbank testbar.
    virtual MoveResult apply_move(const State& state, const State& move, Role role) const = 0;
    virtual std::optional<Role> get_winner(const State& state) const = 0;  // nullopt = unentschieden/offen
    virtual State shape_board_update(const State& state) const = 0;        // darf an alle gehen
};

class GameRegistry {
    // unique_ptr: die Registry besitzt die Handler; get() gibt nur eine Referenz heraus.
    std::map<std::string, std::unique_ptr<GameHandler>> handlers_;

public:
    void add(std::unique_ptr<GameHandler> handler) {
        auto type = handler->game_type();  // vor dem move lesen
        // emplace fügt nur ein, wenn der Schlüssel frei ist. Doppelt = Verdrahtungsfehler, sofort melden.
        if (!handlers_.emplace(type, std::move(handler)).second)
            throw std::logic_error("Doppelter Spieltyp: " + type);
    }

    const GameHandler& get(const std::string& type) const {
        auto it = handlers_.find(type);
        if (it == handlers_.end()) throw std::out_of_range("Unbekannter Spieltyp: " + type);
        return *it->second;
    }
};

static int value(const State& s, const std::string& key) {
    auto it = s.find(key);
    return it == s.end() ? 0 : it->second;  // nicht s[key]: das würde auf const nicht gehen und sonst einfügen
}

// ---- Spiel 1: Schere-Stein-Papier, Wahl 1..3, 0 = noch nicht gezogen ----
class RpsHandler final : public GameHandler {
public:
    std::string game_type() const override { return "rps"; }
    State create_initial_state() const override { return {{"initiator", 0}, {"target", 0}}; }

    MoveResult apply_move(const State& state, const State& move, Role role) const override {
        const std::string key = role == Role::Initiator ? "initiator" : "target";
        const int choice = value(move, "choice");
        if (choice < 1 || choice > 3) throw InvalidMove("Unbekannte Wahl");
        if (value(state, key) != 0) throw InvalidMove("Schon gezogen");
        State next = state;  // Kopie
        next[key] = choice;
        return {next, value(next, "initiator") != 0 && value(next, "target") != 0};
    }

    std::optional<Role> get_winner(const State& state) const override {
        const int i = value(state, "initiator"), t = value(state, "target");
        if (i == 0 || t == 0 || i == t) return std::nullopt;
        // 1 Stein, 2 Papier, 3 Schere: jede Wahl schlägt die zyklisch vorhergehende.
        return (i - t + 3) % 3 == 1 ? Role::Initiator : Role::Target;
    }

    State shape_board_update(const State& state) const override {
        // Solange nur einer gezogen hat, darf dessen Wahl nicht hinaus, sonst liest der Zweite mit.
        const bool both = value(state, "initiator") != 0 && value(state, "target") != 0;
        return {{"both_submitted", both},
                {"initiator", both ? value(state, "initiator") : 0},
                {"target", both ? value(state, "target") : 0}};
    }
};

// ---- Spiel 2: Nim, abwechselnd 1-3 nehmen, wer das letzte nimmt, gewinnt ----
class NimHandler final : public GameHandler {
public:
    std::string game_type() const override { return "nim"; }
    State create_initial_state() const override {
        return {{"left", 7}, {"turn", static_cast<int>(Role::Initiator)}, {"last_mover", 0}};
    }

    MoveResult apply_move(const State& state, const State& move, Role role) const override {
        const int left = value(state, "left"), take = value(move, "take");
        if (value(state, "turn") != static_cast<int>(role)) throw InvalidMove("Nicht am Zug");
        if (take < 1 || take > 3 || take > left) throw InvalidMove("1 bis 3, hoechstens so viele wie da sind");
        const Role other = role == Role::Initiator ? Role::Target : Role::Initiator;
        return {{{"left", left - take}, {"turn", static_cast<int>(other)}, {"last_mover", static_cast<int>(role)}},
                left - take == 0};
    }

    std::optional<Role> get_winner(const State& state) const override {
        if (value(state, "left") != 0) return std::nullopt;
        return static_cast<Role>(value(state, "last_mover"));
    }

    State shape_board_update(const State& state) const override {
        return {{"left", value(state, "left")}, {"turn", value(state, "turn")}};
    }
};

// Steht für eine Tabellenzeile: game_type text, state jsonb, winner.
struct GameRow {
    std::string game_type;
    State state;
    bool finished = false;
    std::optional<Role> winner;
};

// Der Dienst kennt nur die abstrakte Klasse.
class GameService {
    const GameRegistry& registry_;

public:
    explicit GameService(const GameRegistry& registry) : registry_(registry) {}

    GameRow start(const std::string& type) const { return {type, registry_.get(type).create_initial_state(), false, std::nullopt}; }

    State move(GameRow& row, Role role, const State& the_move) const {
        if (row.finished) throw InvalidMove("Spiel ist beendet");
        const GameHandler& handler = registry_.get(row.game_type);
        MoveResult result = handler.apply_move(row.state, the_move, role);
        row.state = std::move(result.new_state);
        row.finished = result.finished;
        if (result.finished) row.winner = handler.get_winner(row.state);
        return handler.shape_board_update(row.state);
    }
};

template <typename F>
static bool throws_invalid(F&& f) {
    try { f(); } catch (const InvalidMove&) { return true; }
    return false;
}

int main() {
    GameRegistry registry;
    registry.add(std::make_unique<RpsHandler>());
    registry.add(std::make_unique<NimHandler>());
    GameService service(registry);

    GameRow rps = service.start("rps");
    State first = service.move(rps, Role::Initiator, {{"choice", 1}});
    CHECK(first.at("initiator") == 0);  // bleibt verdeckt
    CHECK(throws_invalid([&] { service.move(rps, Role::Initiator, {{"choice", 2}}); }));
    State second = service.move(rps, Role::Target, {{"choice", 3}});
    CHECK(second.at("initiator") == 1 && rps.winner == Role::Initiator);  // Stein schlägt Schere

    GameRow nim = service.start("nim");
    CHECK(throws_invalid([&] { service.move(nim, Role::Target, {{"take", 1}}); }));
    CHECK(throws_invalid([&] { service.move(nim, Role::Initiator, {{"take", 4}}); }));
    service.move(nim, Role::Initiator, {{"take", 3}});
    service.move(nim, Role::Target, {{"take", 1}});
    service.move(nim, Role::Initiator, {{"take", 3}});
    CHECK(nim.finished && nim.winner == Role::Initiator);

    bool duplicate_rejected = false;
    try { registry.add(std::make_unique<NimHandler>()); } catch (const std::logic_error&) { duplicate_rejected = true; }
    CHECK(duplicate_rejected);
    std::puts("ok");
}

/*
 * Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?
 *
 * Wozu:      Gerüst für jedes Konsolenspiel, das man mehrmals hintereinander spielen kann, ohne das Programm neu zu
 *            starten. Trennt, was einmal passiert (Daten laden), was pro Partie passiert (Auswahl, Kampf) und was
 *            zwischen zwei Partien wieder auf Anfang muss.
 * Ablauf:    1. Einmal vor der Schleife: Daten laden.
 *            2. Äußere Schleife, solange der Spieler weiterspielen will:
 *               a) Auswahl treffen, Gegner würfeln.
 *               b) Partie spielen (innere Schleife: bis jemand gewonnen hat ODER die Runden aufgebraucht sind).
 *               c) Zustand der Partie zurücksetzen, auch wenn die Partie mit einer Ausnahme endete.
 *               d) Fragen, ob es weitergeht.
 * Herkunft:  eigenes Projekt (privat): src/Logik/GameEngine.java, src/Main.java; eigenes Projekt (privat): MasterMind/MasterMind.java (main)
 *            (Java; hier nach C++ übertragen). Anders als im Original spielt die Partie mit KOPIEN der Figuren
 *            aus dem Datenbestand, statt die Bestandsobjekte nach dem Kampf zu heilen.
 * Braucht:   nichts (C++20). Geprüft mit g++ 13.
 * Starten:   g++ -std=c++20 -Wall -Wextra spielschleife-mit-neustart.cpp -o gameloop && ./gameloop
 *            ./gameloop play    (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen), Demo und "play" mit eingespielten Eingaben
 */

#include <algorithm>
#include <cctype>
#include <charconv>
#include <cstdlib>
#include <deque>
#include <functional>
#include <iostream>
#include <optional>
#include <random>
#include <string>
#include <vector>

constexpr int kMaxRounds = 20;

// Figur. Im Datenbestand liegt sie als Vorlage; eine Partie bekommt sie ALS WERT (Kopie) übergeben.
// In C++ ist das der Normalfall: wer `Fighter` statt `Fighter&` schreibt, kann den Bestand nicht beschädigen.
struct Fighter {
    std::string name;
    int hp;
    int attack;
};

enum class Result { Win, Loss, Draw };

// Eingabe, Ausgabe und Zufall kommen von außen: im Spiel std::cin/std::cout, im Test feste Werte.
struct Io {
    std::function<std::optional<std::string>()> read_line;     // leer = Eingabe zu Ende
    std::function<void(const std::string&)> print;
};

class GameLoop {
public:
    GameLoop(Io io, unsigned seed) : io_(std::move(io)), engine_(seed) {}

    int load_count = 0;                 // nur für die Prüfung
    std::vector<Result> results;
    std::string status;                 // Zustand, der zur Partie gehört und danach weg muss

    // Im echten Spiel liest das eine Datei. Pfade relativ zum Arbeitsverzeichnis brechen, sobald man aus einem
    // anderen Ordner startet; den Pfad besser als Argument übergeben oder relativ zur Programmdatei auflösen.
    std::vector<Fighter> load_roster() {
        load_count++;
        return {{"Glutkatze", 30, 9}, {"Moosbär", 42, 6}, {"Sturmfink", 24, 12}};
    }

    void run() {
        const std::vector<Fighter> roster = load_roster();      // 1. einmal, VOR der Schleife; const: niemand ändert ihn
        bool again = true;
        while (again) {
            const Fighter* chosen = choose(roster);
            if (!chosen) return;                                // Eingabe zu Ende
            const Fighter& rolled = roster[roll(0, static_cast<int>(roster.size()) - 1)];
            {
                // Zurücksetzen über einen Wächter, dessen Destruktor am Blockende läuft, auch bei einer Ausnahme.
                // C++ hat kein finally; das ist der übliche Ersatz (RAII).
                struct Reset { std::string& status; ~Reset() { status.clear(); } } reset{status};
                const Result result = battle(*chosen, rolled);  // Übergabe als Wert = frische Kopien je Partie
                results.push_back(result);
                io_.print(std::string("Ergebnis: ") + (result == Result::Win ? "win" : result == Result::Loss ? "loss" : "draw"));
            }
            again = ask_yes_no("Nochmal? (j/n)");
        }
        io_.print("Bis bald.");
    }

    // Innere Schleife. Die Bedingung trennt die zwei Gründe fürs Ende: jemand ist besiegt ODER die Runden sind
    // aufgebraucht. Danach wird ausgewertet, welcher Grund es war.
    Result battle(Fighter player, Fighter opponent) {
        status = player.name + " gegen " + opponent.name;
        io_.print(status);
        int round = 0;
        while (player.hp > 0 && opponent.hp > 0 && round < kMaxRounds) {
            opponent.hp -= roll(1, player.attack);
            if (opponent.hp > 0) player.hp -= roll(1, opponent.attack);
            round++;
        }
        if (opponent.hp <= 0) return Result::Win;
        return player.hp <= 0 ? Result::Loss : Result::Draw;
    }

private:
    // uniform_int_distribution statt rand() % n: gleichmäßig verteilt und mit Startwert wiederholbar.
    int roll(int low, int high) { return std::uniform_int_distribution<int>(low, high)(engine_); }

    static std::string lower_trimmed(std::string s) {
        const auto is_space = [](unsigned char c) { return std::isspace(c) != 0; };
        s.erase(s.begin(), std::find_if_not(s.begin(), s.end(), is_space));
        s.erase(std::find_if_not(s.rbegin(), s.rend(), is_space).base(), s.end());
        std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return s;
    }

    // Auswahl mit Wiederholung bei ungültiger Eingabe. nullptr = Eingabe zu Ende.
    const Fighter* choose(const std::vector<Fighter>& roster) {
        for (;;) {
            std::string menu = "Wähle deine Figur:";
            for (std::size_t i = 0; i < roster.size(); i++) menu += "\n  " + std::to_string(i + 1) + ". " + roster[i].name;
            io_.print(menu + "\n  z. Zufall");
            const auto line = io_.read_line();
            if (!line) return nullptr;
            const std::string text = lower_trimmed(*line);
            if (text == "z") return &roster[static_cast<std::size_t>(roll(0, static_cast<int>(roster.size()) - 1))];
            // from_chars statt stoi: wirft nicht und verlangt hier, dass der GANZE Text eine Zahl ist ("3x" fällt durch).
            int number = 0;
            const auto [end, ec] = std::from_chars(text.data(), text.data() + text.size(), number);
            if (ec == std::errc{} && end == text.data() + text.size() && number >= 1 && number <= static_cast<int>(roster.size()))
                return &roster[static_cast<std::size_t>(number - 1)];
            io_.print("Bitte 1-" + std::to_string(roster.size()) + " oder z.");
        }
    }

    // Nur klare Antworten zählen. Alles andere wird nochmal gefragt, statt still als "nein" zu gelten.
    bool ask_yes_no(const std::string& question) {
        for (;;) {
            io_.print(question);
            const auto line = io_.read_line();
            if (!line) return false;                            // Eingabe zu Ende: aufhören statt endlos fragen
            const std::string text = lower_trimmed(*line);
            if (text == "j" || text == "ja" || text == "y") return true;
            if (text == "n" || text == "nein") return false;
            io_.print("Bitte j oder n.");
        }
    }

    Io io_;
    std::mt19937 engine_;
};

// ------------------------------------------------------------ Demo
// Eigenes Makro statt assert(): assert verschwindet mit -DNDEBUG, die Demo soll immer prüfen.
#define REQUIRE(cond) do { if (!(cond)) { std::cerr << "fehlgeschlagen: " #cond "\n"; std::exit(1); } } while (false)

int main(int argc, char** argv) {
    if (argc > 1 && std::string(argv[1]) == "play") {
        Io terminal{
            []() -> std::optional<std::string> {
                std::string line;
                // getline liefert false bei Strg+D. `std::cin >> x` ließe bei einem Tippfehler den Rest der Zeile im Puffer.
                if (!std::getline(std::cin, line)) return std::nullopt;
                return line;
            },
            [](const std::string& text) { std::cout << text << "\n"; },
        };
        GameLoop(std::move(terminal), std::random_device{}()).run();
        return 0;
    }

    // Figur 1, nochmal; ungültig, dann Zufall, unklare Antwort, nochmal; Figur 3, Schluss.
    std::deque<std::string> inputs{"1", "j", "9", "z", "vielleicht", "ja", "3x", "3", "n"};
    std::vector<std::string> output;
    GameLoop game({[&]() -> std::optional<std::string> {
                       if (inputs.empty()) return std::nullopt;
                       std::string next = inputs.front();
                       inputs.pop_front();
                       return next;
                   },
                   [&](const std::string& text) { output.push_back(text); }},
                  42);
    game.run();

    const auto printed = [&](const std::string& text) { return std::find(output.begin(), output.end(), text) != output.end(); };
    REQUIRE(game.load_count == 1);                              // Daten nur einmal geladen
    REQUIRE(game.results.size() == 3);
    REQUIRE(inputs.empty());
    REQUIRE(game.status.empty());                               // Partie-Zustand zurückgesetzt
    REQUIRE(printed("Bitte 1-3 oder z.") && printed("Bitte j oder n."));
    REQUIRE(std::count(output.begin(), output.end(), "Bitte 1-3 oder z.") == 2);   // "9" und "3x"
    REQUIRE(output.back() == "Bis bald.");

    // Der Datenbestand bleibt unberührt: battle() bekommt Kopien.
    const std::vector<Fighter> roster = game.load_roster();
    game.battle(roster[0], roster[1]);
    REQUIRE(roster[0].hp == 30 && roster[1].hp == 42);

    // Rundengrenze: zwei Figuren, die sich kaum schaden, enden unentschieden statt endlos.
    REQUIRE(game.battle({"A", 1000, 1}, {"B", 1000, 1}) == Result::Draw);

    // Eingabe bricht mitten in der Auswahl ab: die Schleife endet ohne Ausnahme.
    GameLoop cut({[] { return std::optional<std::string>{}; }, [](const std::string&) {}}, 1);
    cut.run();
    REQUIRE(cut.results.empty());

    std::cout << "demo ok: " << game.results.size() << " Partien, einmal geladen, Zustand zurückgesetzt\n";
}

/*
Textmenü mit Schleife und switch als Verteiler

Wozu:      Das Grundgerüst jedes Konsolenprogramms mit mehreren Funktionen: Menü zeigen, Wahl lesen,
           passende Funktion aufrufen, wiederholen, bis "Beenden" gewählt wird.
Ablauf:    1. Schleife: Menü ausgeben, eine ganze Zeile mit std::getline lesen.
           2. Die Eingabe in ein enum übersetzen (`parseCommand`), dann `switch` über das enum:
              je Menüpunkt genau ein Funktionsaufruf, der einen Text zurückgibt.
           3. Der Rückgabetext wird an einer Stelle ausgegeben.
           4. Eine Wahl beendet die Schleife; unbekannte Wahl -> Hinweis und weiter.
           5. try/catch um den ganzen Befehl: ein Fehler in einem Menüpunkt beendet nicht das Programm.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Main.java, first-steps-in-java/src/BibFixed.java;
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (aus Java übertragen)
Braucht:   C++20; geprüft mit g++ 13
Starten:   g++ -std=c++20 -Wall -Wextra konsolenmenue-befehlsverteiler.cpp -o menue && ./menue
           ./menue --interaktiv   (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit dem Befehl oben (ohne Warnungen, Selbsttest mit vorgegebenen Eingaben)

Fallstricke:
- C++-`switch` geht nur über Ganzzahlen, char und enums, NICHT über std::string. Darum der Zwischenschritt
  Text -> enum. Für Befehlswörter ("add", "sqrt") ist eine Tabelle std::unordered_map<string, Funktion>
  die Alternative (unten als `kWordCommands` gezeigt).
- Ohne `break`/`return` fällt der Zweig in den nächsten durch. -Wextra warnt (-Wimplicit-fallthrough);
  gewolltes Durchfallen mit `[[fallthrough]];` kennzeichnen.
- Ein switch über ein `enum class` OHNE default: der Compiler warnt (-Wswitch), wenn ein Wert fehlt.
  Mit default verschwindet diese Hilfe. Deshalb unten kein default in `label()`.
- Variablen in einem case brauchen einen eigenen Block `{ }`, sonst "jump to case label crosses
  initialization".
- `std::cin >> wahl` und getline nicht mischen (siehe Eintrag eingabe-pruefen-in-schleife).
- Eingabeende (getline scheitert) wie "Beenden" behandeln.
*/
#include <cassert>
#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

enum class Priority { High, Normal, Low };
enum class Command { List, Add, Complete, Quit, Unknown };

struct Task {
    std::string title;
    Priority priority;
};

// Kein default: fehlt ein Wert, warnt der Compiler. Das return dahinter ist nur für "unmögliche" Werte.
static std::string label(Priority p) {
    switch (p) {
        case Priority::High: return "hoch";
        case Priority::Normal: return "normal";
        case Priority::Low: return "tief";
    }
    return "?";
}

// switch über char: mehrere Werte pro Zweig durch gestapelte cases.
static Priority parsePriority(const std::string& input) {
    const auto pos = input.find_first_not_of(' ');
    switch (pos == std::string::npos ? '\0' : input[pos]) {
        case 'h':
        case 'H':
            return Priority::High;
        case 't':
        case 'T':
            return Priority::Low;
        default:
            return Priority::Normal;
    }
}

static Command parseCommand(const std::string& choice) {
    if (choice == "1") return Command::List;
    if (choice == "2") return Command::Add;
    if (choice == "3") return Command::Complete;
    if (choice == "0") return Command::Quit;
    return Command::Unknown;
}

class TaskMenu {
public:
    TaskMenu(std::istream& in, std::ostream& out) : in_(in), out_(out) {}

    void run() {
        for (;;) {
            out_ << "\n--- MENÜ ---\n[1] Aufgaben anzeigen\n[2] Aufgabe hinzufügen\n"
                    "[3] Aufgabe erledigen\n[0] Beenden\nWahl: ";
            std::string choice;
            const bool ended = !std::getline(in_, choice);
            const Command command = ended ? Command::Quit : parseCommand(choice);
            if (command == Command::Quit) {
                out_ << "Tschüss.\n";
                return;
            }
            std::string result;
            try {
                result = dispatch(command, choice);
            } catch (const std::exception& e) {
                result = std::string("Fehler: ") + e.what();   // Netz um den ganzen Befehl
            }
            out_ << result << '\n';   // die eine Ausgabestelle
        }
    }

    // Der Verteiler: jeder Zweig endet mit return.
    std::string dispatch(Command command, const std::string& rawChoice) {
        switch (command) {
            case Command::List: return listTasks();
            case Command::Add: return addTask();
            case Command::Complete: return completeTask();
            case Command::Quit: return "";
            case Command::Unknown: return "Ungültige Wahl: " + rawChoice;
        }
        return "";
    }

    // ── Je Menüpunkt eine Funktion, Rückgabe = Text ──────────────────────────────────────────────
    std::string listTasks() const {
        if (tasks_.empty()) return "Keine Aufgaben.";
        std::string text;
        for (std::size_t i = 0; i < tasks_.size(); ++i) {
            if (i > 0) text += '\n';
            text += std::to_string(i + 1) + ". " + tasks_[i].title + " (" + label(tasks_[i].priority) + ")";
        }
        return text;
    }

    std::string addTask() {
        const std::string title = prompt("Titel: ");
        if (title.empty()) return "Abgebrochen: Titel fehlt.";
        tasks_.push_back({title, parsePriority(prompt("Priorität (H/N/T): "))});
        return "Hinzugefügt: " + title;
    }

    std::string completeTask() {
        const std::string text = prompt("Nummer: ");
        std::size_t used = 0;
        int number = 0;
        try {
            number = std::stoi(text, &used);
        } catch (const std::exception&) {
            used = 0;   // stoi wirft invalid_argument mit nichtssagendem Text; eigener Text unten
        }
        if (used == 0 || used != text.size()) throw std::invalid_argument("\"" + text + "\" ist keine Nummer");
        if (number < 1 || static_cast<std::size_t>(number) > tasks_.size())
            throw std::out_of_range("Nummer " + text + " gibt es nicht");
        const std::string title = tasks_[number - 1].title;
        tasks_.erase(tasks_.begin() + (number - 1));
        return "Erledigt: " + title;
    }

private:
    std::string prompt(const std::string& text) {
        out_ << text;
        std::string line;
        std::getline(in_, line);
        return line;
    }

    std::istream& in_;
    std::ostream& out_;
    std::vector<Task> tasks_;
};

// Alternative für Befehlswörter: Tabelle Wort -> Funktion statt switch.
static const std::unordered_map<std::string, std::function<std::string(TaskMenu&)>> kWordCommands = {
    {"list", [](TaskMenu& m) { return m.listTasks(); }},
    {"add", [](TaskMenu& m) { return m.addTask(); }},
    {"done", [](TaskMenu& m) { return m.completeTask(); }},
};

static bool contains(const std::string& haystack, const std::string& needle) {
    return haystack.find(needle) != std::string::npos;
}

int main(int argc, char** argv) {
    if (argc > 1 && std::string(argv[1]) == "--interaktiv") {
        TaskMenu(std::cin, std::cout).run();
        return 0;
    }
    assert(parsePriority(" h") == Priority::High && parsePriority("?") == Priority::Normal);
    assert(label(Priority::Low) == "tief");

    // Danach Eingabeende statt "0".
    std::istringstream script("1\n2\nBericht schreiben\nh\n2\nBlumen gießen\n\n9\n3\nabc\n3\n7\n3\n1\n1\n");
    std::ostringstream out;
    TaskMenu menu(script, out);
    menu.run();
    const std::string log = out.str();
    std::cout << log;
    assert(contains(log, "Keine Aufgaben."));
    assert(contains(log, "Ungültige Wahl: 9"));
    assert(contains(log, "Fehler: \"abc\" ist keine Nummer"));   // Fehler beendet das Programm nicht
    assert(contains(log, "Fehler: Nummer 7 gibt es nicht"));
    assert(contains(log, "Erledigt: Bericht schreiben"));
    assert(contains(log, "1. Blumen gießen (normal)"));
    assert(log.ends_with("Tschüss.\n"));
    assert(kWordCommands.at("list")(menu) == menu.listTasks());
    std::cout << "\nDemo ok\n";
    return 0;
}

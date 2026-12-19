/*
 * Rundenbasierter Kampf: Zugreihenfolge, Treffer, Schaden
 *
 * Wozu:      Zwei Kämpfer wählen pro Runde je eine Attacke. Die Regeln (wer zuerst, trifft es, wie viel Schaden,
 *            was passiert am Rundenende) stehen an einer Stelle und sind ohne Zufall testbar.
 * Ablauf:    1. Reihenfolge: der Schnellere zuerst, bei Gleichstand der Spieler.
 *            2. Ein Zug in festen Schritten: Status prüfen (zurückgeschreckt = aussetzen), Trefferwurf, Schaden
 *               berechnen (physisch oder speziell), Volltreffer/Mehrfachtreffer, Schaden abziehen, Status auslösen.
 *            3. Der Zweite greift nur an, wenn er noch lebt.
 *            4. Ist jemand besiegt, endet die Runde sofort.
 *            5. Sonst Rundenende: Dauerschaden (Brand), Zurückschrecken löschen.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/Persistierung/Effect.java (dort Java)
 * Braucht:   nichts (geprüft mit g++ 13, C++20).
 * Starten:   g++ -std=c++20 -Wall -Wextra rundenbasiertes-kampfsystem.cpp -o battle && ./battle
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 *
 * Gegenüber dem Original bewusst anders: jeder Kämpfer trägt seinen Status selbst (kein "ist es der Spieler?"-Flag
 * mit doppelten Zweigen), besiegt heißt hp <= 0 (das Original prüfte < 0 und übersah genau 0), der Zufall kommt
 * von außen. Der volle Satz Statuseffekte steht im Eintrag statuseffekte-im-kampf.
 */
#include <algorithm>
#include <deque>
#include <functional>
#include <initializer_list>
#include <iostream>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>

enum class Status { None, Burn, Flinch };
enum class Extra { None, Crit, MultiHit };

// Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1.
using Dice = std::function<int(int)>;

struct Move {
    std::string name;
    int power = 0;
    int accuracy = 100;
    bool special = false;
    Extra extra = Extra::None;
    Status inflicts = Status::None;
    int inflictChance = 0;
};

struct Fighter {
    std::string name;
    int maxHp, atk, def, spAtk, spDef, speed;
    int hp;
    Status status = Status::None;

    Fighter(std::string n, int maxHp_, int atk_, int def_, int spAtk_, int spDef_, int speed_)
        : name(std::move(n)), maxHp(maxHp_), atk(atk_), def(def_), spAtk(spAtk_), spDef(spDef_), speed(speed_), hp(maxHp_) {}

    bool fainted() const { return hp <= 0; }   // <= und nicht <: genau 0 ist auch besiegt
};

constexpr int kCritChance = 33, kMultiChance = 75;

// Wahrscheinlichkeit immer in dieser Form: Wurf 0..99, Treffer wenn kleiner als die Prozentzahl.
bool chance(int percent, const Dice& dice) { return dice(100) < percent; }

// Schaden = Stärke * (Angriff / Verteidigung) / Teiler, abgerundet, mindestens 1.
int damage(const Fighter& att, const Move& move, const Fighter& def) {
    // Der Cast auf double muss VOR der Division stehen. `att.atk / def.def` mit zwei ints ist Ganzzahl-Division
    // und ergibt für jeden Angreifer, der schwächer ist als die Verteidigung, glatt 0.
    const double ratio = move.special ? static_cast<double>(att.spAtk) / def.spDef : static_cast<double>(att.atk) / def.def;
    const double divisor = move.special ? 10.0 : 15.0;
    return std::max(1, static_cast<int>(move.power * ratio / divisor));   // mindestens 1, sonst endet ein Kampf nie
}

// Ein Zug. Die Reihenfolge der Schritte ist die Regel; sie zu vertauschen ändert das Spiel.
void takeTurn(Fighter& att, const Move& move, Fighter& def, const Dice& dice, std::vector<std::string>& log) {
    // 1. Status: wer zurückgeschreckt ist, setzt aus.
    if (att.status == Status::Flinch) { log.push_back(att.name + " flinched"); return; }
    // 2. Trefferwurf.
    if (!chance(move.accuracy, dice)) { log.push_back(att.name + " missed"); return; }
    // 3. Grundschaden.
    int dmg = damage(att, move, def);
    // 4. Volltreffer oder Mehrfachtreffer, je nach Attacke.
    if (move.extra == Extra::Crit && chance(kCritChance, dice)) dmg *= 2;
    if (move.extra == Extra::MultiHit && chance(kMultiChance, dice)) dmg *= 2 + dice(4);   // 2 bis 5 Treffer
    // 5. Schaden abziehen. Bei 0 kappen, damit Anzeigen nie negative KP zeigen.
    def.hp = std::max(0, def.hp - dmg);
    log.push_back(att.name + " uses " + move.name + ": " + std::to_string(dmg));
    // 6. Status auslösen: nur bei einem lebenden Ziel, das noch keinen Status hat.
    if (def.fainted() || move.inflicts == Status::None || def.status != Status::None) return;
    if (chance(move.inflictChance, dice)) def.status = move.inflicts;
}

// Eine Runde. Gibt den Sieger zurück oder nullptr, wenn beide noch stehen.
// Zeiger statt Referenz als Rückgabe, weil "kein Sieger" ein gültiges Ergebnis ist.
Fighter* playRound(Fighter& player, const Move& playerMove, Fighter& enemy, const Move& enemyMove,
                   const Dice& dice, std::vector<std::string>& log) {
    // >= : bei gleichem Tempo ist der Spieler zuerst dran. Das ist eine Entscheidung, kein Versehen.
    const bool playerFirst = player.speed >= enemy.speed;
    Fighter& first = playerFirst ? player : enemy;
    Fighter& second = playerFirst ? enemy : player;
    const Move& firstMove = playerFirst ? playerMove : enemyMove;
    const Move& secondMove = playerFirst ? enemyMove : playerMove;

    takeTurn(first, firstMove, second, dice, log);
    if (!second.fainted()) takeTurn(second, secondMove, first, dice, log);
    if (second.fainted()) return &first;
    if (first.fainted()) return &second;

    // Rundenende, nur wenn beide noch stehen.
    for (Fighter* f : {&first, &second}) {
        if (f->status == Status::Burn) {
            f->hp = std::max(0, f->hp - std::max(1, f->maxHp / 16));
            log.push_back(f->name + " burns");
        }
        // Zurückschrecken gilt genau eine Runde. Ohne dieses Löschen setzt der Kämpfer für immer aus.
        if (f->status == Status::Flinch) f->status = Status::None;
    }
    // Dauerschaden kann ebenfalls besiegen.
    if (first.fainted()) return &second;
    if (second.fainted()) return &first;
    return nullptr;
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

// Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet.
struct Scripted {
    std::deque<int> rolls;
    Scripted(std::initializer_list<int> values) : rolls(values) {}
    int operator()(int) {
        if (rolls.empty()) throw std::logic_error("mehr Würfe verlangt als geplant");
        const int v = rolls.front();
        rolls.pop_front();
        return v;
    }
    bool used() const { return rolls.empty(); }
};

// Kein assert(): das verschwindet mit -DNDEBUG, und dann prüft die Demo nichts mehr.
void check(bool cond, const std::string& msg) { if (!cond) throw std::runtime_error("Assertion: " + msg); }

int main() {
    const Move quickBite{"Quick Bite", 45, 95, false, Extra::None, Status::Flinch, 100};
    const Move ember{"Ember", 40, 100, true, Extra::None, Status::Burn, 30};
    const Move flurry{"Flurry", 15, 90, false, Extra::MultiHit, Status::None, 0};
    const Move slam{"Slam", 80, 75, false, Extra::Crit, Status::None, 0};
    Fighter spark{"Spark", 60, 60, 30, 50, 40, 90}, boulder{"Boulder", 80, 60, 60, 20, 30, 30};
    std::vector<std::string> log;
    // std::ref: std::function kopiert sein Ziel sonst, und der Test sähe den Verbrauch der Würfe nicht.
    const auto run = [&](Scripted& d, Fighter& a, const Move& ma, Fighter& b, const Move& mb) {
        Fighter* w = playRound(a, ma, b, mb, std::ref(d), log);
        check(d.used(), "alle geplanten Würfe verbraucht");
        return w;
    };

    // Runde 1: Spark ist schneller, trifft (10 < 95), 3 Schaden, Zurückschrecken sicher. Boulder setzt aus (kein Wurf).
    Scripted d1{10, 0};
    check(run(d1, spark, quickBite, boulder, slam) == nullptr, "Runde 1 läuft durch");
    check(boulder.hp == 77 && spark.hp == 60, "Runde 1: nur Spark hat getroffen");
    check(boulder.status == Status::None && std::find(log.begin(), log.end(), "Boulder flinched") != log.end(),
          "Zurückschrecken wirkt eine Runde");

    // Runde 2: Ember (speziell) 40 * 50/30 / 10 = 6, Brand bei Wurf 29 < 30. Slam trifft knapp (74 < 75):
    // 80 * 60/30 / 15 = 10, Volltreffer (32 < 33) verdoppelt. Rundenende: Brand 80/16 = 5.
    Scripted d2{50, 29, 74, 32};
    check(run(d2, spark, ember, boulder, slam) == nullptr, "Runde 2 läuft durch");
    check(boulder.hp == 66 && boulder.status == Status::Burn, "Runde 2: 6 Schaden, dann 5 Brand");
    check(spark.hp == 40, "Runde 2: Volltreffer 20");

    // Runde 3: Flurry 1 Schaden mal 5 Treffer (2 + Wurf 3). Slam verfehlt bei Wurf 75 (nicht < 75).
    Scripted d3{0, 10, 3, 75};
    check(run(d3, spark, flurry, boulder, slam) == nullptr, "Runde 3 läuft durch");
    check(boulder.hp == 56 && spark.hp == 40, "Runde 3: 5 Schaden, 5 Brand, Slam daneben");

    // Genau 0 KP ist besiegt: kein Statuswurf mehr, kein Gegenangriff, kein Rundenende.
    boulder.hp = 3;
    Scripted d4{10};
    check(run(d4, spark, quickBite, boulder, slam) == &spark, "Sieger steht fest");
    check(boulder.hp == 0 && boulder.fainted(), "genau 0 zählt als besiegt");

    // Gleiches Tempo: der Spieler (erstes Argument) ist zuerst dran.
    Fighter a{"A", 50, 50, 50, 50, 50, 40}, b{"B", 50, 50, 50, 50, 50, 40};
    log.clear();
    Scripted d5{0, 99, 0, 99};
    run(d5, a, flurry, b, flurry);
    check(log.front().starts_with("A uses"), "Gleichstand geht an den Spieler");

    const Fighter weak{"Weak", 50, 10, 50, 10, 50, 10}, wall{"Wall", 50, 50, 200, 50, 200, 10};
    check(damage(weak, slam, wall) == 1, "Mindestschaden 1");

    // Ganzer Kampf mit echtem Zufall: endet immer, genau einer bleibt stehen.
    std::mt19937 rng{std::random_device{}()};
    const Dice real = [&rng](int n) { return std::uniform_int_distribution<int>{0, n - 1}(rng); };
    Fighter p{"Spark", 60, 60, 30, 50, 40, 90}, e{"Boulder", 80, 60, 60, 20, 30, 30};
    const std::vector<Move> pMoves{quickBite, ember, flurry}, eMoves{slam, flurry};
    Fighter* winner = nullptr;
    int rounds = 0;
    std::vector<std::string> ignored;
    while (winner == nullptr) {
        ++rounds;
        winner = playRound(p, pMoves[real(static_cast<int>(pMoves.size()))], e, eMoves[real(static_cast<int>(eMoves.size()))], real, ignored);
    }
    check(p.fainted() != e.fainted() && !winner->fainted(), "genau einer ist besiegt");
    std::cout << "OK: " << winner->name << " gewinnt nach " << rounds << " Runden\n";
}

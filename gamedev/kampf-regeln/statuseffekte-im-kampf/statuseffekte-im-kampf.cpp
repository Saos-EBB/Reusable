/*
 * Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende
 *
 * Wozu:      Brand, Gift, Schlaf, Lähmung, Verwirrung, Einfrieren und Zurückschrecken folgen alle demselben Schema.
 *            Statt eines switch mit fest verdrahteten Zahlen beschreibt eine Tabelle jeden Effekt, und drei kleine
 *            Funktionen wenden sie an.
 * Ablauf:    1. Auslösen (tryApply): nur wenn das Ziel noch keinen Status hat und der Wurf gelingt.
 *            2. Vor dem eigenen Zug (beforeTurn): erst Chance auf Aufheben, dann Chance auf Aussetzen,
 *               dann Chance auf Selbsttreffer. Ergebnis: Act, Skip oder SelfHit.
 *            3. Am Rundenende (endOfRound): Dauerschaden als Bruchteil der Maximal-KP, Dauer herunterzählen,
 *               bei 0 aufheben.
 *            4. Zurückschrecken ist ein Status mit Dauer 1, der nur wirkt, wenn das Ziel in dieser Runde noch nicht dran war.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java (turn, applyEnd, StatusHit), src/Persistierung/Effect.java,
 *            src/Logik/DmgCalc.java (burn, poison) (dort Java)
 * Braucht:   nichts (geprüft mit g++ 13, C++20).
 * Starten:   g++ -std=c++20 -Wall -Wextra statuseffekte-im-kampf.cpp -o status && ./status
 * Geprüft:   ja, am 2026-11-16 mit g++ -std=c++20 -Wall -Wextra (ohne Warnungen) und Ausführen
 *
 * Gegenüber dem Original bewusst anders: alle Wahrscheinlichkeiten stehen in der Tabelle (dort nur die Chance fürs
 * Auslösen, der Rest als nackte Zahlen im switch), die Dauer wird wirklich heruntergezählt (dort nie gelesen), und
 * die Verwirrung prüft den Status nach dem Aufheben (sonst trifft sich ein gerade Geheilter noch selbst).
 * Wie ein Zug und eine Runde drumherum aussehen, steht im Eintrag rundenbasiertes-kampfsystem.
 */
#include <algorithm>
#include <array>
#include <cstddef>
#include <deque>
#include <functional>
#include <initializer_list>
#include <iostream>
#include <stdexcept>
#include <string>

// Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1.
using Dice = std::function<int(int)>;

// Count steht am Ende und ist kein Effekt: er liefert die Anzahl für die Tabelle.
enum class Effect { None, Burn, Poison, Freeze, Sleep, Paralyze, Confusion, Flinch, Count };
enum class Outcome { Act, Skip, SelfHit };

// Ein Effekt als Daten. Alle Chancen in Prozent, 0 = kommt nicht vor.
// damageDivisor: Schaden am Rundenende = maxHp / damageDivisor. maxRounds: 0 = hält, bis er aufgehoben wird.
struct EffectRule {
    int applyChance, cureChance, skipChance, selfHitChance, damageDivisor, maxRounds;
};

// Ein C++-enum kann keine Felder tragen. Die Tabelle liegt daneben, in derselben Reihenfolge wie das enum.
// Das static_assert unten fängt den Fall ab, dass jemand einen Effekt ergänzt und die Zeile vergisst.
constexpr std::array kRules{
    //          auslösen aufheben aussetzen selbsttreffer schaden dauer
    EffectRule{ 0,       0,       0,        0,            0,      0 },   // None
    EffectRule{ 30,      0,       0,        0,            16,     0 },   // Burn
    EffectRule{ 60,      0,       0,        0,            8,      0 },   // Poison
    EffectRule{ 20,      20,      100,      0,            0,      0 },   // Freeze
    EffectRule{ 50,      50,      100,      0,            0,      3 },   // Sleep
    EffectRule{ 25,      0,       25,       0,            0,      0 },   // Paralyze
    EffectRule{ 50,      30,      0,        50,           0,      5 },   // Confusion
    EffectRule{ 100,     0,       100,      0,            0,      1 },   // Flinch
};
static_assert(kRules.size() == static_cast<std::size_t>(Effect::Count), "eine Regel je Effekt");

constexpr const EffectRule& rule(Effect e) { return kRules[static_cast<std::size_t>(e)]; }

struct Combatant {
    std::string name;
    int maxHp = 80;
    int hp = 80;
    Effect status = Effect::None;
    int roundsLeft = 0;            // nur von Bedeutung, wenn der Effekt eine Dauer hat
    bool actedThisRound = false;   // für das Zurückschrecken
};

// Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. 0 und 100 würfeln gar nicht erst:
// das spart Würfe und macht "nie" und "immer" unabhängig von der Zufallsquelle.
bool chance(int percent, const Dice& dice) {
    if (percent <= 0) return false;
    if (percent >= 100) return true;
    return dice(100) < percent;
}

void cure(Combatant& c) { c.status = Effect::None; c.roundsLeft = 0; }

// Status auslösen. Ein vorhandener Status wird nie überschrieben.
bool tryApply(Combatant& target, Effect effect, const Dice& dice) {
    if (effect == Effect::None || target.status != Effect::None) return false;
    // Zurückschrecken heißt "du verlierst deinen Zug in dieser Runde". Wer schon dran war, hat keinen mehr.
    if (effect == Effect::Flinch && target.actedThisRound) return false;
    if (!chance(rule(effect).applyChance, dice)) return false;
    target.status = effect;
    target.roundsLeft = rule(effect).maxRounds;
    return true;
}

// Vor dem eigenen Zug aufrufen. Sagt, ob der Kämpfer handeln darf, aussetzt oder sich selbst trifft.
Outcome beforeTurn(Combatant& c, const Dice& dice) {
    c.actedThisRound = true;                       // auch ein ausgesetzter Zug ist verbraucht
    if (chance(rule(c.status).cureChance, dice)) cure(c);
    // Ab hier c.status frisch lesen: nach dem Aufheben ist er None und alle Chancen sind 0.
    if (chance(rule(c.status).skipChance, dice)) return Outcome::Skip;
    if (chance(rule(c.status).selfHitChance, dice)) return Outcome::SelfHit;
    return Outcome::Act;
}

// Am Rundenende für jeden Kämpfer aufrufen. Gibt den Dauerschaden zurück.
int endOfRound(Combatant& c) {
    const EffectRule r = rule(c.status);           // Kopie: cure() unten ändert c.status
    int dmg = 0;
    if (r.damageDivisor > 0) {
        dmg = std::max(1, c.maxHp / r.damageDivisor);   // vom MAXIMUM, nicht von den aktuellen KP
        c.hp = std::max(0, c.hp - dmg);
    }
    if (r.maxRounds > 0 && --c.roundsLeft <= 0) cure(c);   // Dauer herunterzählen
    c.actedThisRound = false;
    return dmg;
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

// Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet.
// Er wird per std::ref übergeben: std::function kopiert sein Ziel sonst, und der Test sähe den Verbrauch nicht.
struct Scripted {
    std::deque<int> rolls;
    Scripted(std::initializer_list<int> values = {}) : rolls(values) {}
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

Combatant with(Effect e) { return Combatant{"Test", 80, 80, e, rule(e).maxRounds, false}; }

// Ein Aufruf mit festen Würfen; prüft nebenbei, dass genau diese Würfe verbraucht wurden.
Outcome turn(Combatant& c, std::initializer_list<int> rolls) {
    Scripted d{rolls};
    const Outcome o = beforeTurn(c, std::ref(d));
    check(d.used(), "alle geplanten Würfe verbraucht");
    return o;
}
bool apply(Combatant& c, Effect e, std::initializer_list<int> rolls) {
    Scripted d{rolls};
    const bool ok = tryApply(c, e, std::ref(d));
    check(d.used(), "alle geplanten Würfe verbraucht");
    return ok;
}

int main() {
    // Auslösen: Wurf muss unter der Chance liegen, ein vorhandener Status bleibt.
    Combatant c{"Test"};
    check(!apply(c, Effect::Burn, {30}), "30 ist nicht < 30");
    check(apply(c, Effect::Burn, {29}) && c.status == Effect::Burn, "29 < 30: Brand");
    check(!apply(c, Effect::Poison, {}) && c.status == Effect::Burn, "zweiter Status prallt ab, ohne Wurf");

    // Dauerschaden vom Maximum, nie unter 0.
    check(endOfRound(c) == 5 && c.hp == 75, "Brand: 80 / 16");
    Combatant poisoned = with(Effect::Poison);
    poisoned.hp = 4;
    check(endOfRound(poisoned) == 10 && poisoned.hp == 0, "Gift: 80 / 8, bei 0 gekappt");

    // Einfrieren: 20 % Auftauen, sonst sicher aussetzen (kein zweiter Wurf).
    c = with(Effect::Freeze);
    check(turn(c, {20}) == Outcome::Skip && c.status == Effect::Freeze, "bleibt eingefroren");
    check(turn(c, {19}) == Outcome::Act && c.status == Effect::None, "aufgetaut, handelt sofort");

    // Lähmung: hebt sich nie auf, lässt in 25 % der Züge aussetzen.
    c = with(Effect::Paralyze);
    check(turn(c, {24}) == Outcome::Skip, "gelähmt: setzt aus");
    check(turn(c, {25}) == Outcome::Act && c.status == Effect::Paralyze, "handelt, bleibt gelähmt");

    // Verwirrung: erst Aufheben (30 %), dann Selbsttreffer (50 %).
    c = with(Effect::Confusion);
    check(turn(c, {30, 49}) == Outcome::SelfHit, "verwirrt: trifft sich selbst");
    check(turn(c, {30, 50}) == Outcome::Act && c.status == Effect::Confusion, "verwirrt, greift aber normal an");
    check(turn(c, {29}) == Outcome::Act && c.status == Effect::None, "geheilt: kein Selbsttreffer-Wurf mehr");

    // Schlaf mit Dauer 3: auch wer nie aufwacht (Wurf 99), ist nach drei Rundenenden wach.
    c = Combatant{"Sleeper"};
    check(apply(c, Effect::Sleep, {0}) && c.roundsLeft == 3, "schläft ein");
    for (int round = 1; round <= 3; ++round) {
        check(turn(c, {99}) == Outcome::Skip, "schläft in Runde " + std::to_string(round));
        endOfRound(c);
    }
    check(c.status == Effect::None && turn(c, {}) == Outcome::Act, "nach 3 Runden wach, ohne Wurf");
    endOfRound(c);

    // Zurückschrecken: wirkt nur auf den, der noch nicht dran war, und nur in dieser Runde.
    Combatant fast{"Fast"}, slow{"Slow"};
    check(turn(fast, {}) == Outcome::Act, "der Schnelle handelt");
    check(apply(slow, Effect::Flinch, {}), "der Langsame war noch nicht dran: schreckt zurück");
    check(turn(slow, {}) == Outcome::Skip, "und setzt aus");
    check(!apply(fast, Effect::Flinch, {}), "der Schnelle war schon dran: kein Zurückschrecken");
    endOfRound(fast);
    endOfRound(slow);
    check(slow.status == Effect::None && turn(slow, {}) == Outcome::Act, "nächste Runde wieder frei");

    std::cout << "OK: Statuseffekte\n";
}

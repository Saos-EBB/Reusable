/*
 * Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende
 *
 * Wozu:      Brand, Gift, Schlaf, Lähmung, Verwirrung, Einfrieren und Zurückschrecken folgen alle demselben Schema.
 *            Statt eines switch mit fest verdrahteten Zahlen beschreibt eine Tabelle jeden Effekt, und drei kleine
 *            Funktionen wenden sie an.
 * Ablauf:    1. Auslösen (tryApply): nur wenn das Ziel noch keinen Status hat und der Wurf gelingt.
 *            2. Vor dem eigenen Zug (beforeTurn): erst Chance auf Aufheben, dann Chance auf Aussetzen,
 *               dann Chance auf Selbsttreffer. Ergebnis: ACT, SKIP oder SELF_HIT.
 *            3. Am Rundenende (endOfRound): Dauerschaden als Bruchteil der Maximal-KP, Dauer herunterzählen,
 *               bei 0 aufheben.
 *            4. Zurückschrecken ist ein Status mit Dauer 1, der nur wirkt, wenn das Ziel in dieser Runde noch nicht dran war.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java (turn, applyEnd, StatusHit), src/Persistierung/Effect.java,
 *            src/Logik/DmgCalc.java (burn, poison)
 * Braucht:   nichts (geprüft mit Java 21).
 * Starten:   java StatusEffects.java
 * Geprüft:   ja, am 2026-11-16 mit java StatusEffects.java
 *
 * Gegenüber dem Original bewusst anders:
 *  - Alle Wahrscheinlichkeiten stehen in der Tabelle. Im Original trug das Enum nur die Chance fürs Auslösen; die
 *    Chancen fürs Aufheben, Aussetzen und den Selbsttreffer standen als nackte Zahlen im switch des Kampfes.
 *  - Die Dauer wird wirklich heruntergezählt. Im Original stand sie im Enum und wurde nie gelesen.
 *  - Die Verwirrung prüft den Status NACH dem Aufheben. Im Original brauchte es dafür eine mitgeführte lokale Variable;
 *    wer sie vergisst, lässt einen gerade Geheilten trotzdem sich selbst treffen.
 * Wie ein Zug und eine Runde drumherum aussehen, steht im Eintrag rundenbasiertes-kampfsystem.
 */
import java.util.ArrayDeque;
import java.util.Deque;

public class StatusEffects {

    /** Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1. */
    interface Dice { int roll(int n); }

    /**
     * Ein Effekt als Daten. Alle Chancen in Prozent, 0 = kommt nicht vor.
     * damageDivisor: Schaden am Rundenende = maxHp / damageDivisor. maxRounds: 0 = hält, bis er aufgehoben wird.
     */
    enum Effect {
        //         auslösen aufheben aussetzen selbsttreffer schaden dauer
        NONE(      0,       0,       0,        0,            0,      0),
        BURN(      30,      0,       0,        0,            16,     0),
        POISON(    60,      0,       0,        0,            8,      0),
        FREEZE(    20,      20,      100,      0,            0,      0),
        SLEEP(     50,      50,      100,      0,            0,      3),
        PARALYZE(  25,      0,       25,       0,            0,      0),
        CONFUSION( 50,      30,      0,        50,           0,      5),
        FLINCH(    100,     0,       100,      0,            0,      1);

        final int applyChance, cureChance, skipChance, selfHitChance, damageDivisor, maxRounds;

        Effect(int applyChance, int cureChance, int skipChance, int selfHitChance, int damageDivisor, int maxRounds) {
            this.applyChance = applyChance; this.cureChance = cureChance; this.skipChance = skipChance;
            this.selfHitChance = selfHitChance; this.damageDivisor = damageDivisor; this.maxRounds = maxRounds;
        }
    }

    enum Outcome { ACT, SKIP, SELF_HIT }

    static final class Combatant {
        final String name;
        final int maxHp;
        int hp;
        Effect status = Effect.NONE;
        int roundsLeft;             // nur von Bedeutung, wenn status.maxRounds > 0
        boolean actedThisRound;     // für das Zurückschrecken

        Combatant(String name, int maxHp) { this.name = name; this.maxHp = maxHp; this.hp = maxHp; }
    }

    /**
     * Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. 0 und 100 würfeln gar nicht erst:
     * das spart Würfe und macht "nie" und "immer" unabhängig von der Zufallsquelle.
     */
    static boolean chance(int percent, Dice dice) {
        if (percent <= 0) return false;
        if (percent >= 100) return true;
        return dice.roll(100) < percent;
    }

    static void cure(Combatant c) { c.status = Effect.NONE; c.roundsLeft = 0; }

    /** Status auslösen. Ein vorhandener Status wird nie überschrieben. */
    static boolean tryApply(Combatant target, Effect effect, Dice dice) {
        if (effect == Effect.NONE || target.status != Effect.NONE) return false;
        // Zurückschrecken heißt "du verlierst deinen Zug in dieser Runde". Wer schon dran war, hat keinen mehr.
        if (effect == Effect.FLINCH && target.actedThisRound) return false;
        if (!chance(effect.applyChance, dice)) return false;
        target.status = effect;
        target.roundsLeft = effect.maxRounds;
        return true;
    }

    /** Vor dem eigenen Zug aufrufen. Sagt, ob der Kämpfer handeln darf, aussetzt oder sich selbst trifft. */
    static Outcome beforeTurn(Combatant c, Dice dice) {
        c.actedThisRound = true;                       // auch ein ausgesetzter Zug ist verbraucht
        if (chance(c.status.cureChance, dice)) cure(c);
        // Ab hier c.status frisch lesen: nach dem Aufheben ist er NONE und alle Chancen sind 0.
        if (chance(c.status.skipChance, dice)) return Outcome.SKIP;
        if (chance(c.status.selfHitChance, dice)) return Outcome.SELF_HIT;
        return Outcome.ACT;
    }

    /** Am Rundenende für jeden Kämpfer aufrufen. Gibt den Dauerschaden zurück. */
    static int endOfRound(Combatant c) {
        int dmg = 0;
        if (c.status.damageDivisor > 0) {
            dmg = Math.max(1, c.maxHp / c.status.damageDivisor);   // vom MAXIMUM, nicht von den aktuellen KP
            c.hp = Math.max(0, c.hp - dmg);
        }
        // Dauer herunterzählen. --roundsLeft läuft nur für Effekte mit Dauer.
        if (c.status.maxRounds > 0 && --c.roundsLeft <= 0) cure(c);
        c.actedThisRound = false;
        return dmg;
    }

    // ---- Demo ----------------------------------------------------------------------------------------------------

    /** Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet. */
    static final class Scripted implements Dice {
        private final Deque<Integer> rolls = new ArrayDeque<>();
        Scripted(int... values) { for (int v : values) rolls.add(v); }
        public int roll(int n) {
            if (rolls.isEmpty()) throw new IllegalStateException("mehr Würfe verlangt als geplant");
            return rolls.poll();
        }
        boolean used() { return rolls.isEmpty(); }
    }

    static void check(boolean cond, String msg) { if (!cond) throw new AssertionError(msg); }

    static Combatant with(Effect e) {
        Combatant c = new Combatant("Test", 80);
        c.status = e;
        c.roundsLeft = e.maxRounds;
        return c;
    }

    public static void main(String[] args) {
        Dice none = new Scripted();   // wirft, sobald doch gewürfelt wird

        // Auslösen: Wurf muss unter der Chance liegen, ein vorhandener Status bleibt.
        Combatant c = new Combatant("Test", 80);
        check(!tryApply(c, Effect.BURN, new Scripted(30)), "30 ist nicht < 30");
        check(tryApply(c, Effect.BURN, new Scripted(29)) && c.status == Effect.BURN, "29 < 30: Brand");
        check(!tryApply(c, Effect.POISON, none) && c.status == Effect.BURN, "zweiter Status prallt ab, ohne Wurf");

        // Dauerschaden vom Maximum, nie unter 0.
        check(endOfRound(c) == 5 && c.hp == 75, "Brand: 80 / 16");
        Combatant poisoned = with(Effect.POISON);
        poisoned.hp = 4;
        check(endOfRound(poisoned) == 10 && poisoned.hp == 0, "Gift: 80 / 8, bei 0 gekappt");

        // Einfrieren: 20 % Auftauen, sonst sicher aussetzen (kein zweiter Wurf).
        c = with(Effect.FREEZE);
        Scripted d = new Scripted(20);
        check(beforeTurn(c, d) == Outcome.SKIP && d.used() && c.status == Effect.FREEZE, "bleibt eingefroren");
        check(beforeTurn(c, new Scripted(19)) == Outcome.ACT && c.status == Effect.NONE, "aufgetaut, handelt sofort");

        // Lähmung: hebt sich nie auf, lässt in 25 % der Züge aussetzen.
        c = with(Effect.PARALYZE);
        check(beforeTurn(c, new Scripted(24)) == Outcome.SKIP, "gelähmt: setzt aus");
        check(beforeTurn(c, new Scripted(25)) == Outcome.ACT && c.status == Effect.PARALYZE, "handelt, bleibt gelähmt");

        // Verwirrung: erst Aufheben (30 %), dann Selbsttreffer (50 %).
        c = with(Effect.CONFUSION);
        check(beforeTurn(c, new Scripted(30, 49)) == Outcome.SELF_HIT, "verwirrt: trifft sich selbst");
        check(beforeTurn(c, new Scripted(30, 50)) == Outcome.ACT && c.status == Effect.CONFUSION, "verwirrt, greift aber normal an");
        d = new Scripted(29);
        check(beforeTurn(c, d) == Outcome.ACT && d.used() && c.status == Effect.NONE, "geheilt: kein Selbsttreffer-Wurf mehr");

        // Schlaf mit Dauer 3: auch wer nie aufwacht (Wurf 99), ist nach drei Rundenenden wach.
        c = new Combatant("Sleeper", 80);
        check(tryApply(c, Effect.SLEEP, new Scripted(0)) && c.roundsLeft == 3, "schläft ein");
        for (int round = 1; round <= 3; round++) {
            check(beforeTurn(c, new Scripted(99)) == Outcome.SKIP, "schläft in Runde " + round);
            endOfRound(c);
        }
        check(c.status == Effect.NONE && beforeTurn(c, none) == Outcome.ACT, "nach 3 Runden wach, ohne Wurf");
        endOfRound(c);

        // Zurückschrecken: wirkt nur auf den, der noch nicht dran war, und nur in dieser Runde.
        Combatant fast = new Combatant("Fast", 80), slow = new Combatant("Slow", 80);
        check(beforeTurn(fast, none) == Outcome.ACT, "der Schnelle handelt");
        check(tryApply(slow, Effect.FLINCH, none), "der Langsame war noch nicht dran: schreckt zurück");
        check(beforeTurn(slow, none) == Outcome.SKIP, "und setzt aus");
        check(!tryApply(fast, Effect.FLINCH, none), "der Schnelle war schon dran: kein Zurückschrecken");
        endOfRound(fast);
        endOfRound(slow);
        check(slow.status == Effect.NONE && beforeTurn(slow, none) == Outcome.ACT, "nächste Runde wieder frei");

        System.out.println("OK: Statuseffekte");
    }
}

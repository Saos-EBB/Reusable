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
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/Persistierung/Effect.java
 * Braucht:   nichts (geprüft mit Java 21).
 * Starten:   java TurnBasedBattle.java
 * Geprüft:   ja, am 2026-11-16 mit java TurnBasedBattle.java
 *
 * Gegenüber dem Original bewusst anders:
 *  - Jeder Kämpfer trägt seinen Status selbst. Im Original lag er getrennt in einem Sammelobjekt, und `turn` bekam
 *    ein Flag "ist es der Spieler?". Das führte zu jedem Zweig in doppelter Ausführung.
 *  - Besiegt heißt `hp <= 0`. Das Original prüfte `< 0` und übersah einen Kämpfer mit genau 0.
 *  - Der Zufall kommt von außen (Dice). So lässt sich jeder Fall mit festen Würfen nachstellen.
 *  - Der volle Satz Statuseffekte steht im Eintrag statuseffekte-im-kampf; hier nur Brand und Zurückschrecken.
 */
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Random;

public class TurnBasedBattle {

    enum Status { NONE, BURN, FLINCH }
    enum Extra { NONE, CRIT, MULTI_HIT }

    /** Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1. */
    interface Dice { int roll(int n); }

    record Move(String name, int power, int accuracy, boolean special, Extra extra, Status inflicts, int inflictChance) {}

    static final class Fighter {
        final String name;
        final int maxHp, atk, def, spAtk, spDef, speed;
        int hp;
        Status status = Status.NONE;

        Fighter(String name, int maxHp, int atk, int def, int spAtk, int spDef, int speed) {
            this.name = name; this.maxHp = maxHp; this.hp = maxHp;
            this.atk = atk; this.def = def; this.spAtk = spAtk; this.spDef = spDef; this.speed = speed;
        }
        boolean fainted() { return hp <= 0; }   // <= und nicht <: genau 0 ist auch besiegt
    }

    static final int CRIT_CHANCE = 33, MULTI_CHANCE = 75;

    /** Wahrscheinlichkeit immer in dieser Form: Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. */
    static boolean chance(int percent, Dice dice) { return dice.roll(100) < percent; }

    /** Schaden = Stärke * (Angriff / Verteidigung) / Teiler, abgerundet, mindestens 1. */
    static int damage(Fighter att, Move move, Fighter def) {
        // Der Cast auf double muss VOR der Division stehen. `atk / def` mit zwei ints ist Ganzzahl-Division
        // und ergibt für jeden Angreifer, der schwächer ist als die Verteidigung, glatt 0.
        double ratio = move.special() ? (double) att.spAtk / def.spDef : (double) att.atk / def.def;
        double divisor = move.special() ? 10.0 : 15.0;
        return Math.max(1, (int) (move.power() * ratio / divisor));   // mindestens 1, sonst kann ein Kampf nie enden
    }

    /** Ein Zug. Die Reihenfolge der Schritte ist die Regel; sie zu vertauschen ändert das Spiel. */
    static void takeTurn(Fighter att, Move move, Fighter def, Dice dice, List<String> log) {
        // 1. Status: wer zurückgeschreckt ist, setzt aus.
        if (att.status == Status.FLINCH) { log.add(att.name + " flinched"); return; }
        // 2. Trefferwurf.
        if (!chance(move.accuracy(), dice)) { log.add(att.name + " missed"); return; }
        // 3. Grundschaden.
        int dmg = damage(att, move, def);
        // 4. Volltreffer oder Mehrfachtreffer, je nach Attacke.
        if (move.extra() == Extra.CRIT && chance(CRIT_CHANCE, dice)) dmg *= 2;
        if (move.extra() == Extra.MULTI_HIT && chance(MULTI_CHANCE, dice)) dmg *= 2 + dice.roll(4);   // 2 bis 5 Treffer
        // 5. Schaden abziehen. Bei 0 kappen, damit Anzeigen nie negative KP zeigen.
        def.hp = Math.max(0, def.hp - dmg);
        log.add(att.name + " uses " + move.name() + ": " + dmg);
        // 6. Status auslösen: nur bei einem lebenden Ziel, das noch keinen Status hat.
        if (def.fainted() || move.inflicts() == Status.NONE || def.status != Status.NONE) return;
        if (chance(move.inflictChance(), dice)) def.status = move.inflicts();
    }

    /** Eine Runde. Gibt den Sieger zurück oder null, wenn beide noch stehen. */
    static Fighter playRound(Fighter player, Move playerMove, Fighter enemy, Move enemyMove, Dice dice, List<String> log) {
        // >= : bei gleichem Tempo ist der Spieler zuerst dran. Das ist eine Entscheidung, kein Versehen;
        // die Alternative wäre ein Münzwurf.
        boolean playerFirst = player.speed >= enemy.speed;
        Fighter first = playerFirst ? player : enemy, second = playerFirst ? enemy : player;
        Move firstMove = playerFirst ? playerMove : enemyMove, secondMove = playerFirst ? enemyMove : playerMove;

        takeTurn(first, firstMove, second, dice, log);
        if (!second.fainted()) takeTurn(second, secondMove, first, dice, log);
        if (second.fainted()) return first;
        if (first.fainted()) return second;

        // Rundenende, nur wenn beide noch stehen.
        for (Fighter f : List.of(first, second)) {
            if (f.status == Status.BURN) {
                f.hp = Math.max(0, f.hp - Math.max(1, f.maxHp / 16));
                log.add(f.name + " burns");
            }
            // Zurückschrecken gilt genau eine Runde. Ohne dieses Löschen setzt der Kämpfer für immer aus.
            if (f.status == Status.FLINCH) f.status = Status.NONE;
        }
        // Dauerschaden kann ebenfalls besiegen. Der Erste wird zuerst geprüft.
        if (first.fainted()) return second;
        if (second.fainted()) return first;
        return null;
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

    public static void main(String[] args) {
        Move quickBite = new Move("Quick Bite", 45, 95, false, Extra.NONE, Status.FLINCH, 100);
        Move ember = new Move("Ember", 40, 100, true, Extra.NONE, Status.BURN, 30);
        Move flurry = new Move("Flurry", 15, 90, false, Extra.MULTI_HIT, Status.NONE, 0);
        Move slam = new Move("Slam", 80, 75, false, Extra.CRIT, Status.NONE, 0);
        Fighter spark = new Fighter("Spark", 60, 60, 30, 50, 40, 90);
        Fighter boulder = new Fighter("Boulder", 80, 60, 60, 20, 30, 30);
        List<String> log = new ArrayList<>();

        // Runde 1: Spark ist schneller, trifft (10 < 95), 3 Schaden, Zurückschrecken sicher (Wurf 0 < 100).
        // Boulder setzt aus und verbraucht keinen Wurf. Am Rundenende ist das Zurückschrecken wieder weg.
        Scripted d = new Scripted(10, 0);
        check(playRound(spark, quickBite, boulder, slam, d, log) == null && d.used(), "Runde 1 läuft durch");
        check(boulder.hp == 77 && spark.hp == 60, "Runde 1: nur Spark hat getroffen");
        check(boulder.status == Status.NONE && log.contains("Boulder flinched"), "Zurückschrecken wirkt eine Runde");

        // Runde 2: Ember (speziell) 40 * 50/30 / 10 = 6, Brand bei Wurf 29 < 30.
        // Slam trifft knapp (74 < 75): 80 * 60/30 / 15 = 10, Volltreffer (32 < 33) verdoppelt. Rundenende: Brand 80/16 = 5.
        d = new Scripted(50, 29, 74, 32);
        check(playRound(spark, ember, boulder, slam, d, log) == null && d.used(), "Runde 2 läuft durch");
        check(boulder.hp == 66 && boulder.status == Status.BURN, "Runde 2: 6 Schaden, dann 5 Brand");
        check(spark.hp == 40, "Runde 2: Volltreffer 20");

        // Runde 3: Flurry 1 Schaden mal 5 Treffer (2 + Wurf 3). Slam verfehlt bei Wurf 75 (nicht < 75).
        d = new Scripted(0, 10, 3, 75);
        check(playRound(spark, flurry, boulder, slam, d, log) == null && d.used(), "Runde 3 läuft durch");
        check(boulder.hp == 56 && spark.hp == 40, "Runde 3: 5 Schaden, 5 Brand, Slam daneben");

        // Genau 0 KP ist besiegt: kein Statuswurf mehr, kein Gegenangriff, kein Rundenende.
        boulder.hp = 3;
        d = new Scripted(10);
        check(playRound(spark, quickBite, boulder, slam, d, log) == spark && d.used(), "Sieger steht fest");
        check(boulder.hp == 0 && boulder.fainted(), "genau 0 zählt als besiegt");

        // Gleiches Tempo: der Spieler (erstes Argument) ist zuerst dran.
        Fighter a = new Fighter("A", 50, 50, 50, 50, 50, 40), b = new Fighter("B", 50, 50, 50, 50, 50, 40);
        log.clear();
        playRound(a, flurry, b, flurry, new Scripted(0, 99, 0, 99), log);
        check(log.get(0).startsWith("A uses"), "Gleichstand geht an den Spieler");

        // Schwacher Angreifer: ohne double-Cast wäre 10/200 = 0 und der Schaden 0.
        Fighter weak = new Fighter("Weak", 50, 10, 50, 10, 50, 10), wall = new Fighter("Wall", 50, 50, 200, 50, 200, 10);
        check(damage(weak, slam, wall) == 1, "Mindestschaden 1");

        // Ganzer Kampf mit echtem Zufall: endet immer, genau einer bleibt stehen.
        Random random = new Random();
        Dice real = random::nextInt;
        Fighter p = new Fighter("Spark", 60, 60, 30, 50, 40, 90), e = new Fighter("Boulder", 80, 60, 60, 20, 30, 30);
        Move[] pMoves = { quickBite, ember, flurry }, eMoves = { slam, flurry };
        Fighter winner = null;
        int rounds = 0;
        while (winner == null) {
            rounds++;
            winner = playRound(p, pMoves[random.nextInt(pMoves.length)], e, eMoves[random.nextInt(eMoves.length)], real, new ArrayList<>());
        }
        check(p.fainted() != e.fainted() && !winner.fainted(), "genau einer ist besiegt");
        System.out.println("OK: " + winner.name + " gewinnt nach " + rounds + " Runden");
    }
}

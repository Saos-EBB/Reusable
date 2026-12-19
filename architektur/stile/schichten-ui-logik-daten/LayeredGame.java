/*
 * Aufteilung in drei Schichten: Oberfläche, Logik, Daten (in einer Datei gezeigt)
 * Wozu:      Ein- und Ausgabe, Regeln und Datenhaltung trennen, damit sich jedes Teil einzeln ändern
 *            und testen lässt: die Regeln ohne Konsole, die Konsole ohne Regeln, die Daten ohne beides.
 *            Lauffähige Kleinfassung; die Erklärung steht in schichten-ui-logik-daten.md daneben.
 * Ablauf:    1. Daten: Modell (Monster) und Ablage (MonsterRepository). Kennt niemanden.
 *            2. Logik: DamageCalculator (reine Rechnung) und Battle (Ablauf). Kennt die Daten und ein
 *               kleines Interface BattleOutput, aber KEINE konkrete Oberfläche.
 *            3. Oberfläche: ConsoleUi implementiert BattleOutput. Kennt Logik und Daten.
 *            4. Einstieg (main): baut die Teile und reicht sie einander herein. Nur hier steht "new"
 *               für fremde Schichten.
 * Herkunft:  eigenes Projekt (privat): README.md („Architecture Overview“), src/Logik/GameEngine.java, src/Logik/BattleLogic.java,
 *            src/Logik/DmgCalc.java, src/UI/Menu.java, src/Persistierung/PokemonData.java
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out LayeredGame.java && java -cp /tmp/out LayeredGame
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> LayeredGame.java && java -cp <tmp> LayeredGame
 *
 * Im echten Projekt ist jede Schicht ein Paket (data, logic, ui); die verschachtelten Klassen hier
 * stehen dafür. Erlaubte Richtung der Abhängigkeiten: ui -> logic -> data.
 */
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

public class LayeredGame {

    // ============================== Paket data ==============================
    static final class Monster {
        private final String name;
        private final int attack;
        private final int defense;
        private final int hpMax;
        private int hp;

        Monster(String name, int attack, int defense, int hp) {
            this.name = name;
            this.attack = attack;
            this.defense = defense;
            this.hpMax = hp;
            this.hp = hp;
        }

        String name() { return name; }
        int attack() { return attack; }
        int defense() { return defense; }
        int hp() { return hp; }
        int hpMax() { return hpMax; }
        boolean fainted() { return hp == 0; }
        void takeDamage(int amount) { hp = Math.max(0, hp - amount); }
        void heal() { hp = hpMax; }
    }

    /** Ablage. Woher die Daten kommen (Datei, DB, fest verdrahtet), weiß nur diese Schicht. */
    static final class MonsterRepository {
        private final Map<String, Monster> byName = new LinkedHashMap<>();

        void add(Monster monster) { byName.put(monster.name().toLowerCase(), monster); }

        Optional<Monster> find(String name) { return Optional.ofNullable(byName.get(name.toLowerCase())); }

        List<String> names() { return byName.values().stream().map(Monster::name).toList(); }
    }

    // ============================== Paket logic ==============================
    /**
     * Reine Rechnung: keine Ausgabe, kein Zustand, kein Zufall. Im Original (DmgCalc) war das der
     * einzige Teil, der sich ohne Konsole testen ließ; genau so sollte die ganze Logikschicht sein.
     */
    static final class DamageCalculator {
        int physical(int power, Monster attacker, Monster defender) {
            return (int) Math.round(power * ((double) attacker.attack() / defender.defense()) / 15.0);
        }
    }

    /**
     * Die Logik MELDET, was passiert; wie es angezeigt wird, entscheidet die Oberfläche.
     * Das Interface gehört zur Logikschicht. Dadurch zeigt die Abhängigkeit von ui nach logic und
     * nicht umgekehrt (Abhängigkeitsumkehr).
     * Im Original druckte BattleLogic selbst mit System.out.println und erzeugte sich ein Menu:
     * Damit hing die Logik an der Konsole und ließ sich weder testen noch anders anzeigen.
     */
    interface BattleOutput {
        void hit(Monster attacker, Monster defender, int damage);
        void fainted(Monster monster);
    }

    static final class Battle {
        private final DamageCalculator calculator;
        private final BattleOutput output;

        // Abhängigkeiten werden hereingereicht statt mit new erzeugt (im Original überall new):
        // ein Test gibt eine aufzeichnende Ausgabe herein, das Programm die Konsole.
        Battle(DamageCalculator calculator, BattleOutput output) {
            this.calculator = calculator;
            this.output = output;
        }

        /** Abwechselnd angreifen, bis einer nicht mehr kann. Liefert den Sieger. */
        Monster fight(Monster first, Monster second, int power) {
            Monster attacker = first, defender = second;
            while (true) {
                int damage = calculator.physical(power, attacker, defender);
                defender.takeDamage(Math.max(1, damage));  // mindestens 1, sonst endet der Kampf nie
                output.hit(attacker, defender, damage);
                if (defender.fainted()) {
                    output.fainted(defender);
                    return attacker;
                }
                Monster swap = attacker;
                attacker = defender;
                defender = swap;
            }
        }
    }

    // ============================== Paket ui ==============================
    /** Einzige Stelle mit System.out. Farben, Sprache, Format ändern sich nur hier. */
    static final class ConsoleUi implements BattleOutput {
        // Fallstrick aus dem Original: mehrere new Scanner(System.in) nebeneinander. Jeder puffert
        // für sich und schluckt Eingaben, die der andere erwartet. Genau EINEN Scanner anlegen
        // (hier in der UI-Schicht) und herumreichen.

        @Override
        public void hit(Monster attacker, Monster defender, int damage) {
            System.out.printf("%s trifft %s: %d Schaden, HP %d/%d%n",
                    attacker.name(), defender.name(), damage, defender.hp(), defender.hpMax());
        }

        @Override
        public void fainted(Monster monster) {
            System.out.println(monster.name() + " kann nicht mehr.");
        }

        void showChoices(MonsterRepository repository) {
            System.out.println("Zur Wahl: " + String.join(", ", repository.names()));
        }
    }

    // ============================== Einstieg ==============================
    /** Für den Test: zeichnet auf, statt zu drucken. Beweist, dass die Logik keine Konsole braucht. */
    static final class RecordingOutput implements BattleOutput {
        final List<String> events = new ArrayList<>();

        @Override public void hit(Monster a, Monster d, int damage) { events.add(a.name() + ">" + d.name() + ":" + damage); }
        @Override public void fainted(Monster m) { events.add(m.name() + " fainted"); }
    }

    public static void main(String[] args) {
        // Zusammenbauen: nur hier kennen sich alle Schichten.
        MonsterRepository repository = new MonsterRepository();
        repository.add(new Monster("Flamara", 60, 40, 30));
        repository.add(new Monster("Aquana", 45, 60, 28));
        DamageCalculator calculator = new DamageCalculator();
        ConsoleUi ui = new ConsoleUi();

        // 1. Rechnung ohne alles andere geprüft.
        Monster a = repository.find("flamara").orElseThrow(), b = repository.find("AQUANA").orElseThrow();
        check(calculator.physical(90, a, b) == 6, "90 * (60/60) / 15 = 6");
        check(calculator.physical(90, b, a) == 7, "90 * (45/40) / 15 = 6,75 -> 7");

        // 2. Ablauf ohne Konsole geprüft.
        RecordingOutput recorded = new RecordingOutput();
        Monster winner = new Battle(calculator, recorded).fight(a, b, 90);
        check(winner == a && b.fainted(), "Flamara gewinnt: " + recorded.events);
        check(recorded.events.get(0).equals("Flamara>Aquana:6"), "erstes Ereignis");
        check(recorded.events.get(recorded.events.size() - 1).equals("Aquana fainted"), "letztes Ereignis");
        check(repository.find("Mew").isEmpty(), "unbekanntes Monster");

        // 3. Dasselbe mit der echten Oberfläche.
        a.heal();
        b.heal();
        ui.showChoices(repository);
        new Battle(calculator, ui).fight(a, b, 90);
        System.out.println("ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

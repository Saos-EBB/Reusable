/*
 * Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?
 *
 * Wozu:      Gerüst für jedes Konsolenspiel, das man mehrmals hintereinander spielen kann, ohne das Programm neu zu
 *            starten. Trennt, was einmal passiert (Daten laden), was pro Partie passiert (Auswahl, Kampf) und was
 *            zwischen zwei Partien wieder auf Anfang muss.
 * Ablauf:    1. Einmal vor der Schleife: Daten laden, Spieler begrüßen.
 *            2. Äußere Schleife, solange der Spieler weiterspielen will:
 *               a) Auswahl treffen, Gegner würfeln.
 *               b) Partie spielen (innere Schleife: bis jemand gewonnen hat ODER die Runden aufgebraucht sind).
 *               c) Zustand der Partie zurücksetzen, auch wenn die Partie mit einem Fehler endete.
 *               d) Fragen, ob es weitergeht.
 * Herkunft:  eigenes Projekt (privat): src/Logik/GameEngine.java, src/Main.java; eigenes Projekt (privat): MasterMind/MasterMind.java (main)
 *            Anders als im Original: Die Partie spielt mit KOPIEN der Figuren aus dem Datenbestand. Das Original
 *            kämpft mit den Bestandsobjekten selbst und heilt sie danach; vergisst man das an einer Stelle, startet
 *            die nächste Partie mit Rest-Lebenspunkten. Eingabe und Zufall kommen von außen, damit man testen kann.
 * Braucht:   nichts (JDK 17+). Hinweis: `void main()` ohne Klasse wie im Original braucht Java 21+ (dort noch Vorschau).
 * Starten:   java GameLoop.java          (Prüfungen mit eingespielten Eingaben)
 *            java GameLoop.java play     (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit java GameLoop.java (Demo mit Prüfungen) und "play" mit eingespielten Eingaben
 */

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.Random;
import java.util.Scanner;
import java.util.function.Consumer;
import java.util.function.Supplier;

public class GameLoop {

    static final int MAX_ROUNDS = 20;

    /** Vorlage im Datenbestand. Unveränderlich: eine Partie kann sie gar nicht beschädigen. */
    record FighterTemplate(String name, int maxHp, int attack) {
        Fighter spawn() { return new Fighter(name, maxHp, attack); }
    }

    /** Figur in einer laufenden Partie. Lebt nur so lange wie die Partie. */
    static final class Fighter {
        final String name;
        final int attack;
        int hp;
        Fighter(String name, int hp, int attack) { this.name = name; this.hp = hp; this.attack = attack; }
    }

    enum Result { WIN, LOSS, DRAW }

    private final Supplier<String> readLine;      // liefert null, wenn die Eingabe zu Ende ist
    private final Consumer<String> print;
    private final Random random;

    int loadCount = 0;                            // nur für die Prüfung: wie oft wurde geladen?
    final List<Result> results = new ArrayList<>();
    private String status = "";                   // Zustand, der zur Partie gehört und danach weg muss

    GameLoop(Supplier<String> readLine, Consumer<String> print, Random random) {
        this.readLine = readLine;
        this.print = print;
        this.random = random;
    }

    // Im echten Spiel liest das eine Datei. Relative Pfade wie "src/data/fighters.txt" gelten ab dem Arbeitsverzeichnis
    // und brechen, sobald man aus einem anderen Ordner startet. Besser: als Ressource vom Klassenpfad laden
    // (getResourceAsStream) oder den Pfad als Argument übergeben.
    List<FighterTemplate> loadRoster() {
        loadCount++;
        return List.of(new FighterTemplate("Glutkatze", 30, 9), new FighterTemplate("Moosbär", 42, 6), new FighterTemplate("Sturmfink", 24, 12));
    }

    void run() {
        List<FighterTemplate> roster = loadRoster();          // 1. einmal, VOR der Schleife
        boolean again = true;
        while (again) {
            FighterTemplate chosen = choose(roster);
            if (chosen == null) return;                       // Eingabe zu Ende
            FighterTemplate rolled = roster.get(random.nextInt(roster.size()));
            try {
                Result result = battle(chosen.spawn(), rolled.spawn());   // frische Kopien je Partie
                results.add(result);
                print.accept("Ergebnis: " + result);
            } finally {
                // Zurücksetzen im finally: auch nach einer Ausnahme in der Partie ist der Zustand wieder sauber.
                status = "";
            }
            again = askYesNo("Nochmal? (j/n)");
        }
        print.accept("Bis bald.");
    }

    // Innere Schleife. Die Bedingung trennt die zwei Gründe fürs Ende: jemand ist besiegt ODER die Runden sind
    // aufgebraucht. Nach der Schleife wird ausgewertet, WELCHER Grund es war; ohne Rundengrenze könnte eine
    // Partie mit zwei Figuren ohne Schaden ewig laufen.
    Result battle(Fighter player, Fighter opponent) {
        status = player.name + " gegen " + opponent.name;
        print.accept(status);
        int round = 0;
        while (player.hp > 0 && opponent.hp > 0 && round < MAX_ROUNDS) {
            opponent.hp -= 1 + random.nextInt(player.attack);
            if (opponent.hp > 0) player.hp -= 1 + random.nextInt(opponent.attack);
            round++;
        }
        if (opponent.hp <= 0) return Result.WIN;
        if (player.hp <= 0) return Result.LOSS;
        return Result.DRAW;
    }

    // Auswahl mit Wiederholung bei ungültiger Eingabe. null = Eingabe zu Ende.
    private FighterTemplate choose(List<FighterTemplate> roster) {
        while (true) {
            StringBuilder menu = new StringBuilder("Wähle deine Figur:");
            for (int i = 0; i < roster.size(); i++) menu.append("\n  ").append(i + 1).append(". ").append(roster.get(i).name());
            print.accept(menu.append("\n  z. Zufall").toString());
            String line = readLine.get();
            if (line == null) return null;
            line = line.trim();
            if (line.equalsIgnoreCase("z")) return roster.get(random.nextInt(roster.size()));
            try {
                int index = Integer.parseInt(line) - 1;
                if (index >= 0 && index < roster.size()) return roster.get(index);
            } catch (NumberFormatException ignored) {
                // keine Zahl: unten nochmal fragen
            }
            print.accept("Bitte 1-" + roster.size() + " oder z.");
        }
    }

    // Nur klare Antworten zählen. Alles andere wird nochmal gefragt, statt still als "nein" zu gelten.
    private boolean askYesNo(String question) {
        while (true) {
            print.accept(question);
            String line = readLine.get();
            if (line == null) return false;                   // Eingabe zu Ende: aufhören statt endlos fragen
            switch (line.trim().toLowerCase()) {
                case "j", "ja", "y" -> { return true; }
                case "n", "nein" -> { return false; }
                default -> print.accept("Bitte j oder n.");
            }
        }
    }

    // ------------------------------------------------------------ Demo
    private static void require(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);      // eigenes require: `assert` ist ohne -ea abgeschaltet
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("play")) {
            try (Scanner scanner = new Scanner(System.in)) {
                new GameLoop(() -> scanner.hasNextLine() ? scanner.nextLine() : null, System.out::println, new Random()).run();
            }
            return;
        }

        // Eingespielte Eingaben: Figur 1, nochmal; ungültig, dann Zufall, unklare Antwort, nochmal; Figur 3, Schluss.
        Queue<String> inputs = new ArrayDeque<>(List.of("1", "j", "9", "z", "vielleicht", "ja", "3", "n"));
        List<String> output = new ArrayList<>();
        GameLoop game = new GameLoop(inputs::poll, output::add, new Random(42));
        game.run();

        require(game.loadCount == 1, "Daten nur einmal geladen");
        require(game.results.size() == 3, "drei Partien gespielt");
        require(inputs.isEmpty(), "alle Eingaben verbraucht");
        require(game.status.isEmpty(), "Partie-Zustand zurückgesetzt");
        require(output.contains("Bitte 1-3 oder z.") && output.contains("Bitte j oder n."), "ungültige Eingaben werden nachgefragt");
        require(output.get(output.size() - 1).equals("Bis bald."), "sauberes Ende");

        // Der Datenbestand ist nach den Partien unverändert: jede Partie beginnt mit vollen Lebenspunkten.
        FighterTemplate template = game.loadRoster().get(0);
        Fighter first = template.spawn();
        first.hp = 1;
        require(template.spawn().hp == template.maxHp(), "neue Kopie hat volle Lebenspunkte");

        // Rundengrenze: zwei Figuren, die sich kaum schaden, enden unentschieden statt endlos.
        require(game.battle(new Fighter("A", 1000, 1), new Fighter("B", 1000, 1)) == Result.DRAW, "Runden aufgebraucht");

        // Eingabe bricht mitten in der Auswahl ab: die Schleife endet ohne Ausnahme.
        GameLoop cut = new GameLoop(() -> null, s -> { }, new Random(1));
        cut.run();
        require(cut.results.isEmpty(), "keine Partie ohne Auswahl");

        System.out.println("demo ok: " + game.results + ", einmal geladen, Zustand zurückgesetzt");
    }
}

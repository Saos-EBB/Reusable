/*
 * Objekt aus einer Textzeile bauen (statische Fabrikmethode)
 * Wozu:      Datensätze liegen als Textzeilen vor ("7;Squirtle;Water;44;48"). Das Wissen über das
 *            Format (Trennzeichen, Spaltenreihenfolge, Umwandlung) soll in der Modellklasse stehen;
 *            wer die Datei liest, reicht nur Zeile für Zeile durch.
 * Ablauf:    1. Statische Methode Monster.parse(line) zerlegt die Zeile am Trennzeichen.
 *            2. Spaltenzahl prüfen, jedes Feld trimmen und umwandeln.
 *            3. Den (privaten) Konstruktor aufrufen; abgeleitete Werte (hpMax) setzt der Konstruktor.
 *            4. Fehler als eigene Ausnahme mit der fehlerhaften Zeile melden.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Pokemon.java, src/Persistierung/Attack.java (dort read(csvLine))
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out Monster.java && java -cp /tmp/out Monster
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> Monster.java && java -cp <tmp> Monster
 */
import java.util.List;

public final class Monster {
    // Das Format ist "CSV" mit Semikolon (so exportiert es ein deutsches Excel). An einer Stelle
    // festhalten, statt ";" und die Spaltenzahl im Code zu verstreuen.
    private static final String SEPARATOR = ";";
    private static final int COLUMNS = 5;

    /** Eigene Ausnahme: der Aufrufer kann gezielt "Zeile kaputt" von anderen Fehlern unterscheiden. */
    public static final class LineFormatException extends IllegalArgumentException {
        LineFormatException(String message, Throwable cause) { super(message, cause); }
    }

    private final int id;
    private final String name;
    private final String type;
    private int hp;
    private final int hpMax;
    private final int attack;

    // Privat: Objekte entstehen nur über die Fabrikmethoden. Vorteil gegenüber einem zweiten
    // öffentlichen Konstruktor Monster(String line): ein sprechender Name, Platz für Fehlerbehandlung,
    // und man könnte später einen Cache oder eine Unterklasse zurückgeben.
    private Monster(int id, String name, String type, int hp, int attack) {
        this.id = id;
        this.name = name;
        this.type = type;
        this.hp = hp;
        this.hpMax = hp;  // abgeleitet: steht nicht in der Datei, also auch nicht in der Parameterliste
        this.attack = attack;
    }

    /** Für Code, der die Werte schon hat (Tests). */
    public static Monster of(int id, String name, String type, int hp, int attack) {
        return new Monster(id, name, type, hp, attack);
    }

    /** Für eine Zeile aus der Datei: "id;name;type;hp;attack". */
    public static Monster parse(String line) {
        // Fallstrick: split(";") wirft leere Felder am ENDE weg ("1;A;B;;" -> 3 Teile).
        // Das Limit -1 behält sie, sonst stimmt die Spaltenprüfung nicht.
        String[] p = line.split(SEPARATOR, -1);
        // Das Original prüfte die Spaltenzahl nicht; eine kurze Zeile endete in
        // ArrayIndexOutOfBoundsException ohne Hinweis, welche Zeile schuld war.
        if (p.length != COLUMNS) {
            throw new LineFormatException(
                    "Erwartet " + COLUMNS + " Spalten, gefunden " + p.length + ": '" + line + "'", null);
        }
        try {
            // trim() vor parseInt: " 44" mit Leerzeichen wäre sonst eine NumberFormatException.
            return new Monster(
                    Integer.parseInt(p[0].trim()),
                    p[1].trim(),
                    p[2].trim(),
                    Integer.parseInt(p[3].trim()),
                    Integer.parseInt(p[4].trim()));
        } catch (NumberFormatException e) {
            // Ursache anhängen (cause), damit im Stacktrace steht, welches Feld es war.
            throw new LineFormatException("Keine Zahl in Zeile: '" + line + "'", e);
        }
    }

    public int getId() { return id; }
    public String getName() { return name; }
    public String getType() { return type; }
    public int getHp() { return hp; }
    public int getHpMax() { return hpMax; }
    public int getAttack() { return attack; }
    public void damage(int amount) { hp = Math.max(0, hp - amount); }

    public static void main(String[] args) {
        // Der Aufrufer weiß nichts über Spalten: Kopfzeile überspringen, Rest durchreichen.
        // Echte Datei: Files.lines(path).skip(1).filter(l -> !l.isBlank()).map(Monster::parse).toList()
        List<String> lines = List.of("id;name;type;hp;attack", "7; Squirtle ;Water; 44 ;48", "4;Charmander;Fire;39;52");
        List<Monster> monsters = lines.stream().skip(1).map(Monster::parse).toList();

        Monster first = monsters.get(0);
        check(monsters.size() == 2 && first.getId() == 7, "zwei Zeilen gelesen");
        check(first.getName().equals("Squirtle") && first.getHp() == 44, "Felder getrimmt und umgewandelt");
        first.damage(10);
        check(first.getHp() == 34 && first.getHpMax() == 44, "hpMax im Konstruktor abgeleitet");

        check(fails("7;Squirtle;Water"), "zu wenige Spalten");
        check(fails("7;Squirtle;Water;44;48;extra"), "zu viele Spalten");
        check(fails("7;Squirtle;Water;viel;48"), "keine Zahl");
        check(fails("7;Squirtle;Water;44;"), "leeres letztes Feld (split-Limit -1)");
        System.out.println("ok");
    }

    private static boolean fails(String line) {
        try { parse(line); return false; } catch (LineFormatException e) { return true; }
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

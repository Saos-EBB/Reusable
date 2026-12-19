/*
 * Enum mit Feldern und Parser aus Freitext
 * Wozu:      Eine feste Menge von Werten (hier Statuseffekte), bei der jeder Wert eigene Daten trägt
 *            (Chance, Dauer, Schaden). Die Daten stehen an EINER Stelle neben der Konstante statt in
 *            verstreuten switch-Blöcken. Ein Parser leitet den Wert aus einem Beschreibungstext ab.
 * Ablauf:    1. Konstanten mit Konstruktor-Argumenten deklarieren: BURN(30, 100, 0.0625).
 *            2. Felder final, Konstruktor (immer privat) füllt sie, Getter geben sie heraus.
 *            3. parse(text): Stichwort-Tabelle in fester Reihenfolge durchgehen, erster Treffer gewinnt.
 *            4. Kein Treffer -> NONE (eigener Wert statt null, erspart Null-Prüfungen beim Aufrufer).
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Effect.java
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out Effect.java && java -cp /tmp/out Effect
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> Effect.java && java -cp <tmp> Effect
 */
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

public enum Effect {
    // Jede Konstante ruft den Konstruktor auf. Reihenfolge der Argumente: chance, duration, damage.
    NONE(0, 0, 0),
    BURN(30, 100, 0.0625),
    FREEZE(20, 100, 0),
    FLINCH(100, 1, 0),
    POISON(60, 3, 0.125);

    private final int chance;     // Wahrscheinlichkeit in Prozent
    private final int duration;   // Runden
    private final double damage;  // Anteil der maximalen Lebenspunkte pro Runde

    // Enum-Konstruktoren sind immer privat (auch ohne Schlüsselwort): niemand kann von außen
    // weitere Werte erzeugen. Felder final, weil es jede Konstante nur einmal gibt und sie von
    // allen geteilt wird; ein veränderliches Feld wäre globaler Zustand.
    Effect(int chance, int duration, double damage) {
        this.chance = chance;
        this.duration = duration;
        this.damage = damage;
    }

    public int getChance() { return chance; }
    public int getDuration() { return duration; }
    public double getDamage() { return damage; }

    // Stichwort -> Effekt. LinkedHashMap behält die Einfügereihenfolge, und die ENTSCHEIDET:
    // "may poison or burn" enthält zwei Stichwörter, es gewinnt das zuerst eingetragene.
    // Im Original stand das als Kette von if (text.contains(...)); die Tabelle macht die
    // Reihenfolge sichtbar und an einer Stelle änderbar.
    private static final Map<String, Effect> KEYWORDS = new LinkedHashMap<>();
    static {
        KEYWORDS.put("freeze", FREEZE);
        KEYWORDS.put("flinch", FLINCH);
        KEYWORDS.put("burn", BURN);
        KEYWORDS.put("poison", POISON);
    }

    /**
     * Leitet den Effekt aus einem Beschreibungstext ab.
     * Fallstrick: Stichwortsuche im Freitext ist brüchig ("cannot be burned" ergäbe BURN).
     * Wenn man das Datenformat selbst bestimmt, ist ein eigenes Feld mit dem Enum-Namen robuster;
     * dafür gibt es schon Effect.valueOf("BURN").
     */
    public static Effect parse(String text) {
        if (text == null) return NONE;
        // Locale.ROOT: toLowerCase() ohne Locale macht auf türkischen Systemen aus "I" ein "ı".
        String lower = text.toLowerCase(Locale.ROOT);
        for (Map.Entry<String, Effect> e : KEYWORDS.entrySet()) {
            if (lower.contains(e.getKey())) return e.getValue();
        }
        return NONE;
    }

    // switch über ein Enum als Ausdruck: der Compiler prüft, dass alle Konstanten behandelt sind.
    // Deshalb KEIN default schreiben; kommt später eine Konstante dazu, bricht hier die Übersetzung,
    // statt dass der neue Wert still im default landet.
    public String describe() {
        return switch (this) {
            case NONE -> "kein Effekt";
            case BURN, POISON -> "Schaden über " + duration + " Runden";
            case FREEZE -> "setzt aus";
            case FLINCH -> "verliert eine Runde";
        };
    }

    public static void main(String[] args) {
        // Mit "import static paket.Effect.*;" könnte man in anderen Klassen BURN statt Effect.BURN schreiben.
        check(parse("May BURN the target.") == BURN, "Groß-/Kleinschreibung egal");
        check(parse("Deals damage.") == NONE, "kein Stichwort -> NONE");
        check(parse(null) == NONE, "null -> NONE");
        check(parse("May poison or burn.") == BURN, "Tabellenreihenfolge entscheidet, nicht der Text");
        check(BURN.getChance() == 30 && BURN.getDamage() == 0.0625, "Daten hängen an der Konstante");
        check(Effect.valueOf("POISON") == POISON, "valueOf für exakte Namen");
        check(FLINCH.describe().equals("verliert eine Runde"), "switch ohne default");
        for (Effect e : values()) {
            System.out.printf("%-7s chance=%3d%% duration=%3d damage=%.4f  %s%n",
                    e, e.chance, e.duration, e.damage, e.describe());
        }
        System.out.println("ok");
    }

    // Eigene Prüfung statt assert, damit die Demo auch ohne -ea etwas prüft.
    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

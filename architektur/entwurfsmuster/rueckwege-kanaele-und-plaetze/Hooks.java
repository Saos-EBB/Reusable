/*
 * Rückwege ohne Abhängigkeits-Kreis: Kanäle (viele Abonnenten, fester Rang) und Plätze (eine Umsetzung)
 * Wozu:      Pakete sind geschichtet (unten Logik, oben UI). Manchmal muss unten etwas oben auslösen
 *            ("Gegner tot" -> Beute, Anzeige). Ruft die Logik dafür UI-Klassen direkt auf, hängen die
 *            Pakete im Kreis aneinander: nichts ist mehr einzeln testbar oder austauschbar.
 *            Lösung: eine Klasse ohne Abhängigkeiten nach oben, über die alle Rückwege laufen.
 * Ablauf:    1. Hooks liegt ganz unten und kennt nur eigene, kleine Typen.
 *            2. Kanal = Abonnenten mit Rang. on(fn, rank) sortiert stabil ein; fire() ruft alle in
 *               Rang-Reihenfolge, unabhängig davon, wer sich zuerst angemeldet hat.
 *            3. Platz = genau eine Umsetzung mit Ersatzwert. Bis jemand set() ruft, gilt der Ersatz
 *               (No-op), deshalb läuft die Logik auch ohne UI (Tests).
 *            4. Wer reagiert, meldet sich an; wer auslöst, ruft. Beide kennen nur Hooks.
 * Herkunft:  AoeGrinder: src/hooks.ts, src/feedback.ts, src/ui/connect.ts, docs/architecture.md („Rückwege (E6)“)
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out Hooks.java && java -cp /tmp/out Hooks
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> Hooks.java && java -cp <tmp> Hooks
 *
 * Unterschied zum TypeScript-Original: Java hat kein Problem mit der Lade-Reihenfolge von Modulen,
 * wohl aber mit der Reihenfolge statischer Initialisierer und mit Paket-Kreisen. Das Muster löst beides.
 */
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.ToIntFunction;

public final class Hooks {

    /** Kanal: beliebig viele Abonnenten, kleiner Rang zuerst. */
    public static final class Channel<T> {
        private record Entry<T>(Consumer<T> fn, int rank) {}

        private final List<Entry<T>> entries = new ArrayList<>();

        public void on(Consumer<T> fn, int rank) {
            // Einfügen statt nachträglich sortieren. Von hinten die erste Stelle suchen, deren Rang
            // nicht größer ist; ">" (nicht ">=") macht es stabil: gleicher Rang bleibt in Anmelde-Reihenfolge.
            int i = entries.size();
            while (i > 0 && entries.get(i - 1).rank() > rank) i--;
            entries.add(i, new Entry<>(fn, rank));
        }

        /** Ohne Rang: hinten an. Zählt die Reihenfolge, immer einen Rang geben. */
        public void on(Consumer<T> fn) { on(fn, Integer.MAX_VALUE); }

        public void fire(T value) {
            // Kopie: ein Abonnent darf sich während des Aufrufs anmelden, ohne ConcurrentModificationException.
            for (Entry<T> e : List.copyOf(entries)) e.fn().accept(value);
        }
    }

    /** Platz: genau eine Umsetzung; bis set() gilt der Ersatz. */
    public static final class Slot<F> {
        private F fn;

        Slot(F fallback) { this.fn = fallback; }

        public void set(F fn) { this.fn = fn; }
        /** Bei jedem Aufruf neu holen, nicht in einem Feld merken, sonst behält man den Ersatz. */
        public F get() { return fn; }
    }

    public interface Ui {
        void showResult(String text);
        boolean menuOpen();
    }

    // Ersatz für den UI-Platz: tut nichts, antwortet "nein". Damit laufen Tests ohne Oberfläche.
    private static final Ui UI_NONE = new Ui() {
        public void showResult(String text) {}
        public boolean menuOpen() { return false; }
    };

    // Die vergebenen Ränge stehen als Kommentar am Kanal, die einzige Stelle mit Überblick.
    // mobDeath, rank: 10 plague (braucht den Mob noch unverändert), 30 loot, 50 stats
    public static final Channel<String> mobDeath = new Channel<>();
    public static final Slot<Ui> ui = new Slot<>(UI_NONE);                         // UI setzt, Run fragt
    public static final Slot<ToIntFunction<String>> lootBonus = new Slot<>(m -> 0); // Legends setzt, Loot fragt

    private Hooks() {}

    // ---------- ab hier: steht für andere Klassen/Pakete, die nur Hooks kennen ----------
    private static final List<String> log = new ArrayList<>();

    /** mobs (unten): kennt keinen Abonnenten. */
    static void killMob(String mob) { mobDeath.fire(mob); }

    /** run (Logik): ruft die UI nur über den Platz. */
    static void endRun(int kills) {
        if (ui.get().menuOpen()) return;
        ui.get().showResult(kills + " Kills");
    }

    public static void main(String[] args) {
        // stats, loot, plague melden sich an, absichtlich in "falscher" Reihenfolge.
        mobDeath.on(mob -> log.add("stats:" + mob), 50);
        mobDeath.on(mob -> log.add("loot:" + mob + "+" + lootBonus.get().applyAsInt(mob)), 30);
        mobDeath.on(mob -> log.add("plague:" + mob), 10);
        mobDeath.on(mob -> log.add("late:" + mob));

        endRun(3);  // ohne UI: der Ersatz greift, nichts wirft

        killMob("rat");
        check(log.equals(List.of("plague:rat", "loot:rat+0", "stats:rat", "late:rat")), "Rang-Reihenfolge: " + log);

        List<String> order = new ArrayList<>();
        Channel<String> ch = new Channel<>();
        ch.on(x -> order.add("b1"), 20);
        ch.on(x -> order.add("a"), 10);
        ch.on(x -> order.add("b2"), 20);
        ch.fire("");
        check(order.equals(List.of("a", "b1", "b2")), "stabil bei gleichem Rang");

        // Der Einstiegspunkt setzt die echten Umsetzungen ein, als Erstes.
        List<String> shown = new ArrayList<>();
        ui.set(new Ui() {
            public void showResult(String text) { shown.add(text); }
            public boolean menuOpen() { return false; }
        });
        lootBonus.set(mob -> mob.equals("boss") ? 5 : 0);
        endRun(7);
        log.clear();
        killMob("boss");
        check(shown.equals(List.of("7 Kills")) && log.get(1).equals("loot:boss+5"), "Plätze gesetzt");
        System.out.println(String.join(" -> ", log) + "\nok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

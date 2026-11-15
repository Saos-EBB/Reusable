/*
 * Nachschlagen in beide Richtungen mit zwei HashMaps
 *
 * Wozu:      Eine Map findet nur vom Schlüssel zum Wert schnell. Soll auch die Gegenrichtung in
 *            O(1) gehen (Wörterbuch Deutsch <-> Englisch, ID <-> Name, Kürzel <-> Langform), führt
 *            man eine zweite Map mit vertauschten Rollen.
 * Ablauf:    1. Einfügen: Paar in beide Maps eintragen ("über Kreuz"). Vorher alte Paare entfernen,
 *               an denen eines der beiden Wörter schon beteiligt ist.
 *            2. Suchen: erst in der einen, dann in der anderen Map nachsehen.
 *            3. Löschen: erst den Gegenwert holen, dann beide Einträge entfernen.
 *            Regel: Jede Schreiboperation fasst immer BEIDE Maps an, sonst laufen sie auseinander.
 * Herkunft:  java-learning: first-steps-in-java/src/Wörterbuch.java
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java BidirectionalDictionary.java
 * Geprüft:   ja, am 2026-11-15 mit java BidirectionalDictionary.java
 */
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

public class BidirectionalDictionary {

    // Beide Maps sind privat: nur die Methoden dieser Klasse dürfen schreiben. Wären sie
    // öffentlich, könnte jemand nur eine von beiden ändern.
    private final Map<String, String> germanToEnglish = new HashMap<>();
    private final Map<String, String> englishToGerman = new HashMap<>();

    /**
     * Schlüssel vereinheitlichen, damit "Haus", "haus" und " HAUS " dasselbe Wort sind.
     * Locale.ROOT, weil toLowerCase() sonst von der Systemsprache abhängt (türkisch: I -> ı).
     */
    private static String key(String word) {
        return word.strip().toLowerCase(Locale.ROOT);
    }

    void add(String german, String english) {
        // Erst aufräumen: Hat eines der Wörter schon einen Partner, muss dessen Gegeneintrag weg.
        // Sonst bliebe nach add("Haus","house") und add("Haus","home") in der Rückrichtung
        // "house" -> "Haus" stehen, obwohl "Haus" jetzt "home" heißt.
        // Richtungsgenau aufräumen: nur das Paar mit diesem DEUTSCHEN und das mit diesem ENGLISCHEN
        // Wort. remove(english) wäre falsch: es würde auch ein deutsches Wort gleicher
        // Schreibweise löschen ("Gift" beim Eintragen von "Geschenk" -> "gift").
        removeGerman(key(german));
        removeEnglish(key(english));
        // Schlüssel sind vereinheitlicht, die Werte behalten die Schreibweise der Eingabe.
        germanToEnglish.put(key(german), english.strip());
        englishToGerman.put(key(english), german.strip());
    }

    /**
     * Sucht in beiden Richtungen. Optional statt eines Platzhalter-Strings wie "Nope": ein
     * Platzhalter ist von einer echten Übersetzung nicht zu unterscheiden, und der Aufrufer
     * kann die Prüfung vergessen.
     *
     * Steht ein Wort in beiden Sprachen (deutsch "Gift" und englisch "gift"), gewinnt hier die
     * Richtung Deutsch -> Englisch. Wer das unterscheiden muss, fragt die Richtung ausdrücklich ab.
     */
    Optional<String> translate(String word) {
        String k = key(word);
        // Ein get() und Prüfung auf null statt containsKey() + get(): halb so viele Zugriffe.
        String english = germanToEnglish.get(k);
        if (english != null) return Optional.of(english);
        return Optional.ofNullable(englishToGerman.get(k));
    }

    /** Entfernt das Wort samt Partner aus beiden Maps. Liefert, ob es etwas zu entfernen gab. */
    boolean remove(String word) {
        String k = key(word);
        // "|" statt "||": beide Seiten sollen immer ausgeführt werden, "||" würde nach dem
        // ersten Treffer aufhören.
        return removeGerman(k) | removeEnglish(k);
    }

    private boolean removeGerman(String germanKey) {
        // remove() gibt den entfernten Wert zurück: das ist genau der Schlüssel für die andere Map.
        // Reihenfolge wichtig: erst den Gegenwert sichern, dann löschen.
        String english = germanToEnglish.remove(germanKey);
        if (english == null) return false;
        englishToGerman.remove(key(english));
        return true;
    }

    private boolean removeEnglish(String englishKey) {
        String german = englishToGerman.remove(englishKey);
        if (german == null) return false;
        germanToEnglish.remove(key(german));
        return true;
    }

    int size() {
        return germanToEnglish.size();
    }

    /** Die Zusicherung der Klasse: beide Maps beschreiben dieselben Paare. */
    boolean isConsistent() {
        if (germanToEnglish.size() != englishToGerman.size()) return false;
        return germanToEnglish.entrySet().stream()
                .allMatch(e -> key(englishToGerman.getOrDefault(key(e.getValue()), "")).equals(e.getKey()));
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        BidirectionalDictionary dictionary = new BidirectionalDictionary();
        dictionary.add("Haus", "house");
        dictionary.add("Baum", "tree");

        check(dictionary.translate("haus").equals(Optional.of("house")), "Deutsch -> Englisch, Schreibweise egal");
        check(dictionary.translate("TREE").equals(Optional.of("Baum")), "Englisch -> Deutsch");
        check(dictionary.translate("Katze").isEmpty(), "unbekannt ist leer, kein Platzhalter");

        // Zweite Übersetzung für dasselbe Wort ersetzt die erste, in BEIDEN Richtungen.
        dictionary.add("Haus", "home");
        check(dictionary.translate("Haus").equals(Optional.of("home")), "neue Übersetzung");
        check(dictionary.translate("house").isEmpty(), "kein verwaister Rückeintrag");
        check(dictionary.size() == 2 && dictionary.isConsistent(), "Maps stimmen überein");

        // Löschen über die englische Seite entfernt auch die deutsche.
        check(dictionary.remove("tree"), "gelöscht");
        check(dictionary.translate("Baum").isEmpty() && !dictionary.remove("tree"), "beide Richtungen weg");

        // Gleiches Wort in beiden Sprachen: Deutsch -> Englisch hat Vorrang.
        dictionary.add("Gift", "poison");
        dictionary.add("Geschenk", "gift");
        check(dictionary.translate("gift").equals(Optional.of("poison")), "Vorrang der deutschen Seite");
        check(dictionary.isConsistent(), "weiterhin konsistent");
        System.out.println("ok");
    }
}

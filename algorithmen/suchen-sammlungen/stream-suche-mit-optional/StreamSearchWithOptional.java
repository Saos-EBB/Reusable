/*
 * Suche per Stream: filter, findFirst, orElseThrow
 *
 * Wozu:      Ein Element in einer Liste nach einem Textfeld suchen und sauber scheitern, wenn es
 *            keins gibt: der Aufrufer bekommt entweder das Objekt oder eine sprechende Ausnahme,
 *            nie null.
 * Ablauf:    1. Suchbegriff prüfen (null abweisen) und einmal vorab normalisieren (trim).
 *            2. stream() öffnen, filter(...) mit dem Prädikat.
 *            3. findFirst() liefert ein Optional (Treffer oder leer) und bricht nach dem ersten Treffer ab.
 *            4. orElseThrow(...) packt das Optional aus oder wirft die Ausnahme.
 *            5. Gegenstück zum Löschen: removeIf(...) mit demselben Prädikat, Rückgabewert auswerten.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Management/PM.java (findPersonByLastName,
 *            removePerson); knappe Fassung: eigenes Projekt (privat): PersonalManagement/PM.java
 * Braucht:   nichts (JDK 16+ wegen record und Stream.toList(); geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out StreamSearchWithOptional.java && java -ea -cp /tmp/out StreamSearchWithOptional
 * Geprüft:   ja, am 2026-11-15 mit javac + java -ea (OpenJDK 21)
 */
import java.util.ArrayList;
import java.util.List;
import java.util.NoSuchElementException;

public class StreamSearchWithOptional {

    record Person(String firstName, String lastName, int age) {}

    /** Eigene Ausnahme, damit der Aufrufer "nicht gefunden" gezielt fangen kann. */
    static class ItemNotFoundException extends NoSuchElementException {
        ItemNotFoundException(String message) { super(message); }
    }

    private final List<Person> persons = new ArrayList<>();

    void add(Person p) { persons.add(p); }

    Person findByLastName(String lastName) {
        // Die Prüfung MUSS vor dem Stream stehen: sonst knallt erst lastName.trim() im Lambda, also
        // mitten in der Verarbeitung und mit einer nichtssagenden NullPointerException.
        if (lastName == null) throw new IllegalArgumentException("Suchbegriff darf nicht null sein.");
        // Einmal normalisieren statt bei jedem Element im Lambda (das Original rief trim() pro Element auf).
        String wanted = lastName.trim();

        return persons.stream()
                // equalsIgnoreCase: tolerant bei Groß-/Kleinschreibung, ohne neue Strings zu bauen.
                .filter(p -> p.lastName().equalsIgnoreCase(wanted))
                // Streams sind faul: findFirst zieht nur so viele Elemente durch den Filter, bis der
                // erste Treffer da ist. Der Rest der Liste wird nicht mehr angefasst.
                .findFirst()
                // orElseThrow will einen LIEFERANTEN (() -> new ...), keine fertige Ausnahme. So wird
                // das Ausnahmeobjekt (samt Stacktrace) nur gebaut, wenn wirklich nichts gefunden wurde.
                .orElseThrow(() -> new ItemNotFoundException(
                        "Person mit Nachnamen '" + wanted + "' nicht gefunden."));
    }

    /** Die typische längere Kette: filtern, umwandeln, sortieren, begrenzen, einsammeln. */
    List<String> firstAdultLastNames(int limit) {
        return persons.stream()
                .filter(p -> p.age() >= 18)
                .map(Person::lastName)
                .sorted()
                .limit(limit)
                .toList(); // unveränderliche Liste (ab Java 16)
    }

    /**
     * Löschen mit demselben Prädikat. removeIf sagt per boolean, ob etwas entfernt wurde.
     * Im Original wurde dieser Rückgabewert ignoriert und IMMER "Nicht im System" ausgegeben;
     * richtig ist: den Wert an den Aufrufer weitergeben.
     */
    boolean removeByLastName(String lastName) {
        if (lastName == null) return false;
        String wanted = lastName.trim();
        return persons.removeIf(p -> p.lastName().equalsIgnoreCase(wanted));
    }

    public static void main(String[] args) {
        StreamSearchWithOptional registry = new StreamSearchWithOptional();
        registry.add(new Person("Ada", "Lovelace", 36));
        registry.add(new Person("Alan", "Turing", 41));
        registry.add(new Person("Tim", "Turing", 12));
        registry.add(new Person("Grace", "Hopper", 85));

        // Tolerante Suche; bei mehreren Treffern gewinnt der erste in Listenreihenfolge.
        check(registry.findByLastName("  tURING ").firstName().equals("Alan"));

        boolean thrown = false;
        try {
            registry.findByLastName("Nobody");
        } catch (ItemNotFoundException e) {
            thrown = true;
            System.out.println("erwartet: " + e.getMessage());
        }
        check(thrown);

        thrown = false;
        try {
            registry.findByLastName(null);
        } catch (IllegalArgumentException e) {
            thrown = true;
        }
        check(thrown);

        check(registry.firstAdultLastNames(2).equals(List.of("Hopper", "Lovelace")));

        check(registry.removeByLastName("hopper"));
        check(!registry.removeByLastName("hopper")); // zweites Mal: nichts mehr da
        System.out.println("ok");
    }

    // Eigene Prüfung statt assert, damit die Demo auch ohne -ea wirklich prüft.
    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

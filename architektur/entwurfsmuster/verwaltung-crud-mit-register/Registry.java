/*
 * Kleine Verwaltung: Anlegen, Suchen, Löschen in zwei Ebenen
 * Wozu:      Grundgerüst für "mehrere benannte Sammlungen von Dingen" (Standorte mit Personen,
 *            Projekte mit Aufgaben): oben ein Register nach Namen, darunter je eine Liste mit
 *            Anlegen, Suchen und Löschen. Die Bedienschicht (Konsole, HTTP) liegt darüber und
 *            enthält keine Regeln.
 * Ablauf:    1. Registry hält Directory-Objekte in einer Map nach Name; add() legt nur an, wenn der
 *               Name frei ist, und meldet das als boolean.
 *            2. Directory hält seine Personenliste privat; überladene create-Methoden für wenig/viele Angaben.
 *            3. Suche liefert Optional (kann fehlen), Löschen liefert, ob etwas entfernt wurde.
 *            4. Nach außen gehen nur Kopien bzw. unveränderliche Sichten der Liste.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/PM.java, PM_Appl.java;
 *            Bedienschicht: java-learning: ausbildung-uebungen/src/main/java/PM/Main.java
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out Registry.java && java -cp /tmp/out Registry
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> Registry.java && java -cp <tmp> Registry
 */
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

public class Registry {

    record Person(String firstName, String lastName, String city) {}

    /** Untere Ebene: eine benannte Sammlung. */
    static class Directory {
        private final String name;
        private final List<Person> persons = new ArrayList<>();

        Directory(String name) { this.name = name; }

        // Überladung: die kurze Fassung füllt den Vorgabewert ein und ruft die lange.
        // So steht das eigentliche Anlegen nur an einer Stelle.
        Person create(String firstName, String lastName) {
            return create(firstName, lastName, "");
        }

        Person create(String firstName, String lastName, String city) {
            Person person = new Person(firstName.trim(), lastName.trim(), city.trim());
            persons.add(person);
            return person;
        }

        /**
         * Optional statt null oder Ausnahme: "nicht gefunden" ist bei einer Suche ein normales Ergebnis.
         * (Das Original warf eine eigene ItemNotFoundException; das passt, wenn Fehlen wirklich ein
         * Fehler ist. Der Aufrufer kann das hier mit orElseThrow(...) selbst entscheiden.)
         */
        Optional<Person> findByLastName(String lastName) {
            if (lastName == null) return Optional.empty();
            String wanted = lastName.trim();
            return persons.stream().filter(p -> p.lastName().equalsIgnoreCase(wanted)).findFirst();
        }

        /**
         * Liefert, ob jemand entfernt wurde; removeIf gibt das schon zurück.
         * Die ältere Fassung im Original verglich per contains() auf dem ganzen Namen ("Li" löschte
         * auch "Lindner" und "Emil") und druckte danach immer "Nicht im System". Deshalb: exakter
         * Vergleich auf dem Nachnamen, und die Meldung macht die Bedienschicht anhand des Rückgabewerts.
         */
        boolean remove(String lastName) {
            if (lastName == null) return false;
            String wanted = lastName.trim();
            return persons.removeIf(p -> p.lastName().equalsIgnoreCase(wanted));
        }

        /**
         * List.copyOf: unveränderliche Kopie. Gäbe man `persons` selbst heraus, könnte jeder Aufrufer
         * an allen Regeln vorbei hinzufügen und löschen.
         */
        List<Person> getPersons() { return List.copyOf(persons); }

        String getName() { return name; }
    }

    // ---------- Obere Ebene: Register nach Namen ----------
    // LinkedHashMap: Ausgabe in Anlege-Reihenfolge (HashMap hätte eine zufällig wirkende).
    private final Map<String, Directory> directories = new LinkedHashMap<>();

    /**
     * Schlüssel an EINER Stelle normalisieren (trim + Kleinschreibung). Im Original trimmte das
     * Register, und die Konsolenschicht schrieb zusätzlich klein; ein zweiter Aufrufer ohne diese
     * Umwandlung hätte "Wien" und "wien" als zwei Einträge angelegt.
     */
    private static String key(String name) { return name.trim().toLowerCase(Locale.ROOT); }

    /** false statt Ausnahme: ein belegter Name ist eine erwartbare Antwort, kein Programmfehler. */
    public boolean add(String name) {
        if (name == null || name.isBlank()) return false;
        // putIfAbsent prüft und legt in einem Schritt an; null = Schlüssel war frei.
        return directories.putIfAbsent(key(name), new Directory(name.trim())) == null;
    }

    public Optional<Directory> get(String name) {
        return name == null ? Optional.empty() : Optional.ofNullable(directories.get(key(name)));
    }

    // Ein Ändern (Update) gab es im Original nicht. Da Person ein Record (unveränderlich) ist,
    // hieße Ändern: in der Liste durch eine neue Person ersetzen.

    public static void main(String[] args) {
        Registry registry = new Registry();
        check(registry.add("Wien"), "neuer Name");
        check(!registry.add("  wien "), "gleicher Name (andere Schreibweise) wird abgelehnt");
        check(!registry.add("  "), "leerer Name");
        check(registry.get("Graz").isEmpty(), "unbekannt");

        Directory vienna = registry.get("WIEN").orElseThrow();
        vienna.create("Ada", "Lovelace");
        vienna.create(" Alan ", "Turing", "Linz");
        vienna.create("Emil", "Lindner", "Wien");

        check(vienna.findByLastName("turing").map(Person::firstName).orElse("").equals("Alan"), "Suche ohne Groß/Klein");
        check(vienna.findByLastName("Hopper").isEmpty(), "nicht gefunden ist kein Fehler");

        List<Person> copy = vienna.getPersons();
        boolean immutable = false;
        try { copy.clear(); } catch (UnsupportedOperationException e) { immutable = true; }
        check(immutable && vienna.getPersons().size() == 3, "Kopie schützt die interne Liste");

        check(!vienna.remove("Li"), "Teilwort löscht nichts");
        check(vienna.remove("Lovelace") && !vienna.remove("Lovelace"), "Rückgabewert sagt, ob gelöscht wurde");
        check(vienna.getPersons().size() == 2, "zwei übrig");
        // So sähe die Bedienschicht aus: sie übersetzt nur Rückgabewerte in Meldungen.
        System.out.println(vienna.remove("Hopper") ? "Gelöscht." : "Nicht im System.");
        System.out.println(vienna.getName() + ": " + vienna.getPersons() + "\nok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

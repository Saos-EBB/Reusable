/*
 * Ein Schlüssel, viele Werte: HashMap mit HashSet als Wert
 *
 * Wozu:      Eine Map hält pro Schlüssel genau einen Wert. Gehören zu einem Schlüssel mehrere
 *            Werte ohne Doppelte (Autor -> seine Titel, Tag -> Artikel, Nutzer -> Rollen), nimmt
 *            man als Wert eine Menge.
 * Ablauf:    1. Einfügen: Menge zum Schlüssel holen oder neu anlegen, dann den Wert hineinlegen.
 *               Das Set meldet selbst, ob der Wert neu war.
 *            2. Lesen: Menge zum Schlüssel liefern; für unbekannte Schlüssel eine leere Menge.
 *            3. Löschen: Wert aus der Menge nehmen; wird sie leer, den Schlüssel mit entfernen.
 *            4. Rückwärtssuche (Wert -> Schlüssel): entweder alle Schlüssel durchgehen (langsam)
 *               oder eine zweite Map in Gegenrichtung mitführen (schnell).
 * Herkunft:  java-learning: first-steps-in-java/src/BibFixed.java (Vorfassung Bibliothek.java)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java MapOfSets.java
 * Geprüft:   ja, am 2026-11-15 mit java MapOfSets.java
 */
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Scanner;
import java.util.Set;
import java.util.TreeSet;

public class MapOfSets {

    static final class Library {
        private final Map<String, Set<String>> titlesByAuthor = new HashMap<>();
        // Dieselbe Bauart in Gegenrichtung. Auch hier ein Set als Wert, weil ein Titel mehrere
        // Autoren haben kann.
        private final Map<String, Set<String>> authorsByTitle = new HashMap<>();

        // Im Original wurde der Autor an jeder Stelle einzeln mit toUpperCase() behandelt.
        // Eine Funktion für alle Zugriffe, damit keine Stelle vergessen wird.
        private static String authorKey(String author) {
            return author.strip().toUpperCase(Locale.ROOT);
        }

        /** Liefert true, wenn der Titel für diesen Autor neu war. */
        boolean add(String author, String title) {
            String key = authorKey(author);
            // computeIfAbsent legt die Menge nur an, wenn der Schlüssel fehlt, und gibt sie in
            // beiden Fällen zurück. Ohne das wirft get(key).add(...) beim ersten Titel eines
            // neuen Autors eine NullPointerException.
            // Die Schreibweise des Originals, putIfAbsent(key, new HashSet<>()) und danach
            // get(key), tut dasselbe, erzeugt aber bei jedem Aufruf ein HashSet, das meist
            // sofort weggeworfen wird.
            // Set.add() sagt selbst, ob der Wert neu war; ein contains() davor ist überflüssig.
            boolean added = titlesByAuthor.computeIfAbsent(key, k -> new HashSet<>()).add(title);
            authorsByTitle.computeIfAbsent(title, k -> new HashSet<>()).add(key);
            return added;
        }

        /**
         * Für unbekannte Autoren eine leere Menge statt null: Der Aufrufer kann ohne Sonderfall
         * darüber iterieren. Zurück geht eine sortierte KOPIE. Gäbe man die innere Menge heraus,
         * könnte der Aufrufer sie ändern und die beiden Maps liefen auseinander. Sortiert, weil
         * ein HashSet keine verlässliche Reihenfolge hat.
         */
        Set<String> titlesOf(String author) {
            return new TreeSet<>(titlesByAuthor.getOrDefault(authorKey(author), Set.of()));
        }

        /** Rückwärtssuche über die zweite Map: ein Zugriff, egal wie viele Autoren es gibt. */
        Set<String> authorsOf(String title) {
            return new TreeSet<>(authorsByTitle.getOrDefault(title, Set.of()));
        }

        /**
         * Rückwärtssuche ohne zweite Map, wie im Original: jeden Autor fragen. Kostet einen
         * Schritt pro Autor. Für seltene Abfragen und kleine Datenmengen reicht das und spart
         * die Pflege der zweiten Map.
         */
        Set<String> authorsOfByScan(String title) {
            Set<String> authors = new TreeSet<>();
            for (Map.Entry<String, Set<String>> entry : titlesByAuthor.entrySet()) {
                if (entry.getValue().contains(title)) {
                    authors.add(entry.getKey());
                }
            }
            return authors;
        }

        boolean remove(String author, String title) {
            String key = authorKey(author);
            Set<String> titles = titlesByAuthor.get(key);
            if (titles == null || !titles.remove(title)) {
                return false;
            }
            // Leere Mengen mit entfernen. Sonst bleibt der Autor als Schlüssel stehen und
            // taucht in authors() weiter auf, obwohl er keinen Titel mehr hat.
            if (titles.isEmpty()) {
                titlesByAuthor.remove(key);
            }
            Set<String> authors = authorsByTitle.get(title);
            authors.remove(key);
            if (authors.isEmpty()) {
                authorsByTitle.remove(title);
            }
            return true;
        }

        Set<String> authors() {
            return new TreeSet<>(titlesByAuthor.keySet());
        }
    }

    /**
     * Ein Menüzweig liefert seinen Text zurück, statt selbst zu drucken. So gibt es genau eine
     * Stelle mit println, und die Zweige lassen sich ohne Konsole prüfen (siehe main).
     */
    static String handle(Library library, Scanner input) {
        // next() liest nur das Wort und lässt den Zeilenumbruch dahinter stehen.
        String choice = input.next();
        // Ohne dieses nextLine() bekäme das nächste nextLine() nur den leeren Rest der
        // Menüzeile und der Titel würde übersprungen.
        input.nextLine();
        switch (choice) {
            case "1":
                return String.join("\n", library.authors());
            case "2":
                // nextLine() statt next(), weil Titel Leerzeichen enthalten.
                return String.join("\n", library.titlesOf(input.nextLine()));
            case "3":
                Set<String> authors = library.authorsOf(input.nextLine());
                return authors.isEmpty() ? "Kein Autor für diesen Titel gefunden." : "Autor: " + String.join(", ", authors);
            default:
                return "Ungültig.";
        }
    }

    public static void main(String[] args) {
        Library library = new Library();
        check(library.add("Kafka", "Der Prozess"), "erster Titel eines neuen Autors");
        check(library.add("kafka", "Das Schloss"), "Schreibweise des Autors egal");
        check(!library.add("KAFKA", "Der Prozess"), "doppelter Titel wird abgelehnt");
        library.add("Orwell", "1984");
        library.add("Autorin A", "Gemeinsames Werk");
        library.add("Autor B", "Gemeinsames Werk");

        check(library.titlesOf("Kafka").equals(Set.of("Der Prozess", "Das Schloss")), "zwei Titel, kein Doppelter");
        check(library.titlesOf("Unbekannt").isEmpty(), "unbekannter Autor: leere Menge, kein null");
        check(library.authorsOf("1984").equals(Set.of("ORWELL")), "Rückwärtssuche über zweite Map");
        check(library.authorsOf("Gemeinsames Werk").equals(Set.of("AUTORIN A", "AUTOR B")), "ein Titel, zwei Autoren");
        for (String title : new String[] {"1984", "Gemeinsames Werk", "Gibt es nicht"}) {
            check(library.authorsOf(title).equals(library.authorsOfByScan(title)), "beide Rückwärtssuchen gleich");
        }

        check(library.remove("Orwell", "1984"), "löschen");
        check(!library.remove("Orwell", "1984"), "zweimal löschen geht nicht");
        check(!library.authors().contains("ORWELL"), "Autor ohne Titel verschwindet");
        check(library.authorsOf("1984").isEmpty(), "Gegenrichtung ist mit aufgeräumt");

        // Menü mit vorbereiteter Eingabe statt Tastatur: "2" wählt den Zweig, die nächste Zeile ist der Autor.
        check(handle(library, new Scanner("2\nKafka\n")).equals("Das Schloss\nDer Prozess"), "Menüzweig 2");
        check(handle(library, new Scanner("3\nDer Prozess\n")).equals("Autor: KAFKA"), "Titel mit Leerzeichen");
        check(handle(library, new Scanner("9\n")).equals("Ungültig."), "unbekannte Auswahl");
        System.out.println("ok");
    }

    // Eigene Prüfung statt "assert": assert ist ohne den Schalter -ea abgeschaltet.
    private static void check(boolean condition, String what) {
        if (!condition) {
            throw new AssertionError(what);
        }
    }
}

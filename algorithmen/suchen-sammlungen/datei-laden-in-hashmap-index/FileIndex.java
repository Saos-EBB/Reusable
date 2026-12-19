/*
 * Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen
 *
 * Wozu:      Stammdaten (Artikel, Figuren, Länder ...) liegen als Textdatei vor und werden im
 *            Programm ständig nachgeschlagen, mal über die Nummer, mal über den Namen. Einmal
 *            beim Start laden und in zwei Maps ablegen macht jeden Zugriff zu O(1), statt bei
 *            jeder Frage die Liste zu durchsuchen.
 * Ablauf:    1. Datei zeilenweise lesen, Leer- und Kommentarzeilen überspringen.
 *            2. Jede Zeile über eine Fabrikmethode (Item.parse) in ein Objekt verwandeln.
 *            3. DASSELBE Objekt in zwei Maps eintragen: nach Nummer und nach vereinheitlichtem Namen.
 *            4. Nachschlagen über den passenden Schlüssel; "nicht gefunden" ist ein leeres Optional.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/PokemonData.java (Namenssuche: src/UI/Menu.java, pokeChoice)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java FileIndex.java
 * Geprüft:   ja, am 2026-11-15 mit java FileIndex.java
 */
import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;

public class FileIndex {

    /** Ein Datensatz. Zeilenformat der Datei: id;name;stock */
    static final class Item {
        final int id;
        final String name;
        int stock; // absichtlich veränderbar, siehe Demo: Änderung ist über beide Maps sichtbar

        Item(int id, String name, int stock) {
            this.id = id;
            this.name = name;
            this.stock = stock;
        }

        /** Fabrikmethode: Nur hier steht, wie eine Zeile aufgebaut ist. */
        static Item parse(String line) {
            String[] parts = line.split(";");
            if (parts.length != 3) {
                throw new IllegalArgumentException("erwartet 3 Felder, gefunden " + parts.length);
            }
            try {
                return new Item(Integer.parseInt(parts[0].strip()), parts[1].strip(), Integer.parseInt(parts[2].strip()));
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("keine ganze Zahl: " + e.getMessage(), e);
            }
        }
    }

    static final class Catalog {
        private final Map<Integer, Item> byId = new HashMap<>();
        private final Map<String, Item> byName = new HashMap<>();

        /**
         * Der Schlüssel wird beim Eintragen UND beim Suchen durch dieselbe Funktion geschickt.
         * Im Original stand der Name so in der Map, wie er in der Datei stand ("Pikachu"), das
         * Menü suchte aber kleingeschrieben ("pikachu") und fand deshalb nichts.
         * Locale.ROOT, weil toLowerCase() sonst von der Systemsprache abhängt (türkisches I).
         */
        private static String nameKey(String name) {
            return name.strip().toLowerCase(Locale.ROOT);
        }

        /**
         * Lädt in einen NEUEN Katalog und gibt ihn erst zurück, wenn die ganze Datei gelesen ist.
         * So sieht niemand einen halb gefüllten Katalog, wenn Zeile 500 kaputt ist.
         *
         * Wirft IOException bei Dateiproblemen und IllegalArgumentException bei Inhaltsfehlern
         * (mit Zeilennummer). Ein pauschales "throws Exception" wie im Original zwingt jeden
         * Aufrufer, alles zu fangen, ohne zu wissen, was schiefgehen kann.
         */
        static Catalog load(Path file) throws IOException {
            Catalog catalog = new Catalog();
            // try-with-resources schließt die Datei auch dann, wenn mittendrin eine Ausnahme fliegt.
            // Ein br.close() am Ende der Methode wird in dem Fall nie erreicht, die Datei bleibt offen.
            try (BufferedReader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
                String line;
                int lineNumber = 0;
                // Dateiende erkennt man an readLine() == null. reader.ready() sagt nur, ob gerade
                // Daten ohne Warten lesbar sind, bei Netzwerk- oder Pipe-Quellen bricht die
                // Schleife damit zu früh ab.
                while ((line = reader.readLine()) != null) {
                    lineNumber++;
                    if (line.isBlank() || line.startsWith("#")) {
                        continue;
                    }
                    try {
                        catalog.add(Item.parse(line));
                    } catch (IllegalArgumentException e) {
                        throw new IllegalArgumentException(file.getFileName() + " Zeile " + lineNumber + ": " + e.getMessage(), e);
                    }
                }
            }
            return catalog;
        }

        /**
         * Erst beide Schlüssel prüfen, dann in beide Maps schreiben. Würde man nach dem ersten
         * put() scheitern, stünde der Datensatz nur in einer Map. Ein stilles Überschreiben per
         * put() wäre noch schlimmer: Der alte Datensatz bliebe über den anderen Schlüssel erreichbar.
         */
        void add(Item item) {
            String key = nameKey(item.name);
            if (byId.containsKey(item.id)) {
                throw new IllegalArgumentException("Nummer doppelt: " + item.id);
            }
            if (byName.containsKey(key)) {
                throw new IllegalArgumentException("Name doppelt: " + item.name);
            }
            byId.put(item.id, item);
            byName.put(key, item);
        }

        // Optional statt null: Das Original rief byIdx.get(idx).toString() auf und stürzte bei
        // einer unbekannten Nummer mit NullPointerException ab.
        Optional<Item> find(int id) {
            return Optional.ofNullable(byId.get(id));
        }

        Optional<Item> find(String name) {
            return Optional.ofNullable(byName.get(nameKey(name)));
        }

        int size() {
            return byId.size();
        }
    }

    public static void main(String[] args) throws IOException {
        Path file = Files.createTempFile("items", ".txt");
        try {
            Files.writeString(file, "# id;name;stock\n1;Hammer;12\n2;Wasserwaage;3\n\n3;Zange;7\n");
            Catalog catalog = Catalog.load(file);

            check(catalog.size() == 3, "drei Datensätze");
            check(catalog.find(2).orElseThrow().name.equals("Wasserwaage"), "Suche nach Nummer");
            check(catalog.find("  ZANGE ").orElseThrow().id == 3, "Suche nach Name, Schreibweise egal");
            check(catalog.find(99).isEmpty() && catalog.find("Säge").isEmpty(), "unbekannt ist leer, kein Absturz");

            // Beide Maps zeigen auf dasselbe Objekt, nicht auf zwei Kopien.
            Item viaId = catalog.find(1).orElseThrow();
            Item viaName = catalog.find("hammer").orElseThrow();
            check(viaId == viaName, "dasselbe Objekt");
            viaId.stock -= 2;
            check(viaName.stock == 10, "Änderung über beide Wege sichtbar");

            Files.writeString(file, "1;Hammer;12\n2;Zange\n");
            try {
                Catalog.load(file);
                check(false, "kaputte Zeile muss auffallen");
            } catch (IllegalArgumentException e) {
                check(e.getMessage().contains("Zeile 2"), "Fehlermeldung nennt die Zeile");
            }

            Files.writeString(file, "1;Hammer;12\n2;hammer;5\n");
            try {
                Catalog.load(file);
                check(false, "doppelter Name muss auffallen");
            } catch (IllegalArgumentException e) {
                check(e.getMessage().contains("Name doppelt"), "doppelter Name gemeldet");
            }
            System.out.println("ok");
        } finally {
            Files.deleteIfExists(file);
        }
    }

    // Eigene Prüfung statt "assert": assert ist ohne den Schalter -ea abgeschaltet.
    private static void check(boolean condition, String what) {
        if (!condition) {
            throw new AssertionError(what);
        }
    }
}

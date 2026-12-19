/*
Textmenü mit Schleife und switch als Verteiler

Wozu:      Das Grundgerüst jedes Konsolenprogramms mit mehreren Funktionen: Menü zeigen, Wahl lesen,
           passende Methode aufrufen, wiederholen, bis "Beenden" gewählt wird.
Ablauf:    1. Schleife: Menü ausgeben, eine Zeile lesen.
           2. `switch` über die Wahl: je Menüpunkt GENAU EIN Methodenaufruf. Die Methode holt sich ihre
              weiteren Eingaben selbst und gibt einen Text zurück.
           3. Der Rückgabetext wird an EINER Stelle ausgegeben (nach dem switch).
           4. Eine Wahl beendet die Schleife; unbekannte Wahl -> Hinweis und weiter.
           5. Ein try/catch um den ganzen Befehl: ein Fehler in einem Menüpunkt beendet nicht das Programm.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Main.java (Menüschleife, switch als Ausdruck
           für Gender), first-steps-in-java/src/BibFixed.java (Zweige liefern Text zurück);
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (Befehlswörter, try/catch um den Befehl,
           continue im default)
Braucht:   Java 17+; geprüft mit dem JDK der Prüfumgebung
Starten:   java MenuDispatcher.java               (Selbsttest mit vorgegebenen Eingaben)
           java MenuDispatcher.java --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `java MenuDispatcher.java`

Fallstricke:
- Alte Schreibweise `case "1": …; break;`: fehlt das break, läuft der nächste Zweig mit ("Durchfallen").
  Neue Schreibweise `case "1" -> …` (Java 14+) fällt nie durch. Beide stehen unten zum Vergleich.
- `switch` als AUSDRUCK (`x = switch (…) { … };`) muss alle Fälle abdecken, sonst Compilerfehler.
  Das ist der Vorteil bei Zuordnungen Eingabe -> Enum: ein vergessener Fall fällt sofort auf.
- Zweige, die selbst drucken, lassen sich nur über die Konsole prüfen. Zweige, die Text zurückgeben,
  prüft man mit einem einfachen Vergleich (siehe Selbsttest).
- Die Logik nicht in die case-Zweige schreiben. Sobald ein Zweig mehr als eine Zeile hat: eigene Methode.
- `continue` im default überspringt den Rest des Schleifendurchlaufs (hier: die Ergebnisausgabe).
  Bei einem verschachtelten switch-Ausdruck geht das nicht; dort einen Text zurückgeben.
- Eingabeende (readLine == null) wie "Beenden" behandeln, sonst Endlosschleife bei leerer Pipe.
*/
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.StringReader;
import java.util.ArrayList;
import java.util.List;

public class MenuDispatcher {

    enum Priority { HIGH, NORMAL, LOW }

    record Task(String title, Priority priority) { }

    private static final String MENU = """

            --- MENÜ ---
            [1] Aufgaben anzeigen
            [2] Aufgabe hinzufügen
            [3] Aufgabe erledigen
            [0] Beenden
            Wahl:\s""";

    private final List<Task> tasks = new ArrayList<>();
    private final BufferedReader in;
    private final StringBuilder out;   // gesammelte Ausgabe; im Programm wird sie laufend gedruckt

    MenuDispatcher(BufferedReader in, StringBuilder out) { this.in = in; this.out = out; }

    /** Die Schleife. Kurz, weil jeder Menüpunkt in seiner eigenen Methode steckt. */
    void run() throws IOException {
        while (true) {
            print(MENU);
            String choice = in.readLine();
            if (choice == null || choice.trim().equals("0")) {
                print("Tschüss.\n");
                return;
            }
            String result;
            try {
                // Neue Schreibweise als Ausdruck: jeder Zweig liefert den Text, kein break, kein Durchfallen.
                result = switch (choice.trim()) {
                    case "1" -> listTasks();
                    case "2" -> addTask();
                    case "3" -> completeTask();
                    default -> "Ungültige Wahl: " + choice;
                };
            } catch (RuntimeException e) {
                // Ein Netz um den ganzen Befehl: Fehlermeldung statt Programmabbruch, Menü kommt wieder.
                result = "Fehler: " + e.getMessage();
            }
            print(result + "\n");   // die EINE Ausgabestelle
        }
    }

    // ── Je Menüpunkt eine Methode, Rückgabe = Text ───────────────────────────────────────────────────
    String listTasks() {
        if (tasks.isEmpty()) return "Keine Aufgaben.";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < tasks.size(); i++) {
            sb.append(i + 1).append(". ").append(tasks.get(i).title())
              .append(" (").append(label(tasks.get(i).priority())).append(")\n");
        }
        return sb.toString().stripTrailing();
    }

    String addTask() {
        String title = prompt("Titel: ");
        if (title.isBlank()) return "Abgebrochen: Titel fehlt.";
        Priority priority = parsePriority(prompt("Priorität (H/N/T): "));
        tasks.add(new Task(title, priority));
        return "Hinzugefügt: " + title;
    }

    String completeTask() {
        int number = Integer.parseInt(prompt("Nummer: "));   // "abc" -> NumberFormatException -> catch in run()
        if (number < 1 || number > tasks.size()) throw new IllegalArgumentException("Nummer " + number + " gibt es nicht");
        return "Erledigt: " + tasks.remove(number - 1).title();
    }

    /** switch als Ausdruck für die Zuordnung Eingabe -> Enum. Mehrere Werte pro Zweig mit Komma. */
    static Priority parsePriority(String input) {
        return switch (input.trim().toUpperCase()) {
            case "H", "HOCH" -> Priority.HIGH;
            case "T", "TIEF" -> Priority.LOW;
            default -> Priority.NORMAL;
        };
    }

    /** Zum Vergleich die ALTE Schreibweise. Über ein Enum ohne default: der Compiler kennt alle Fälle. */
    static String label(Priority priority) {
        String text;
        switch (priority) {
            case HIGH:
                text = "hoch";
                break;            // ohne dieses break würde "normal" den Wert überschreiben
            case NORMAL:
                text = "normal";
                break;
            case LOW:
                text = "tief";
                break;
            default:
                throw new IllegalStateException("unbekannt: " + priority);
        }
        return text;
    }

    // ── Ein-/Ausgabe ─────────────────────────────────────────────────────────────────────────────────
    static class UncheckedIO extends RuntimeException {
        UncheckedIO(IOException cause) { super(cause.getMessage(), cause); }
    }

    private String prompt(String text) {
        print(text);
        try {
            String line = in.readLine();
            return line == null ? "" : line.trim();
        } catch (IOException e) {
            throw new UncheckedIO(e);
        }
    }

    private void print(String text) {
        out.append(text);
        System.out.print(text);
    }

    public static void main(String[] args) throws IOException {
        if (args.length > 0 && args[0].equals("--interaktiv")) {
            new MenuDispatcher(new BufferedReader(new InputStreamReader(System.in)), new StringBuilder()).run();
            return;
        }
        // Zweige, die Text zurückgeben, lassen sich ohne Konsole prüfen:
        check(parsePriority(" h ") == Priority.HIGH && parsePriority("?") == Priority.NORMAL, "parsePriority");
        check(label(Priority.LOW).equals("tief"), "label");

        // Ganzer Ablauf mit vorgegebenen Eingaben.
        String script = String.join("\n", "1", "2", "Bericht schreiben", "h", "2", "Blumen gießen", "",
                "9", "3", "abc", "3", "7", "3", "1", "1", "0") + "\n";
        StringBuilder out = new StringBuilder();
        new MenuDispatcher(new BufferedReader(new StringReader(script)), out).run();
        String log = out.toString();
        check(log.contains("Keine Aufgaben."), "leere Liste");
        check(log.contains("Ungültige Wahl: 9"), "default-Zweig");
        check(log.contains("Fehler: For input string: \"abc\""), "Fehler im Menüpunkt beendet das Programm nicht");
        check(log.contains("Fehler: Nummer 7 gibt es nicht"), "eigene Fehlermeldung");
        check(log.contains("Erledigt: Bericht schreiben"), "erledigen");
        check(log.contains("1. Blumen gießen (normal)"), "Liste nach dem Erledigen");
        check(log.endsWith("Tschüss.\n"), "Beenden");
        System.out.println("\nDemo ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

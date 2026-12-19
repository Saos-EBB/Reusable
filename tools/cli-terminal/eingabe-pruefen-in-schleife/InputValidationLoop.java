/*
Konsoleneingabe so lange wiederholen, bis sie gültig ist

Wozu:      Ein Konsolenprogramm soll bei Tippfehlern nicht abstürzen und nicht mit halb gültigen Werten
           weiterarbeiten. Kleine Lesemethoden je Eingabeart fragen so lange nach, bis der Wert passt;
           der restliche Code bekommt nur noch gültige, fertig umgewandelte Werte (int, LocalDate, boolean).
Ablauf:    1. Eine allgemeine Schleife `ask(frage, pruefer)`: Zeile lesen, trimmen, Prüfer aufrufen.
           2. Der Prüfer liefert entweder den umgewandelten Wert oder einen Fehlertext (`Parsed`).
           3. Fehlertext -> ausgeben und erneut fragen. Wert -> zurückgeben.
           4. Je Eingabeart eine kurze Methode, die nur ihren Prüfer an `ask` übergibt
              (Menüziffer von-bis, Name, nur Ziffern, Datum, ja/nein).
           5. Eingabeende (Strg+D, leere Pipe) ist kein Tippfehler: Ausnahme statt Endlosschleife.
Herkunft:  eigenes Projekt (privat): src/UI/Menu.java (inputToIntOnetoThree, inputToString, inputToBoolean);
           java-learning: ausbildung-uebungen/src/main/java/PM/Main.java (keineSonderzeichen, nurZahlen,
           kuchenTag, getValidNameInput)
Braucht:   Java 17+ (Records, Textblöcke); geprüft mit dem JDK der Prüfumgebung
Starten:   java InputValidationLoop.java               (Selbsttest mit vorgegebenen Eingaben)
           java InputValidationLoop.java --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `java InputValidationLoop.java`

Fallstricke:
- `String.matches` prüft immer den GANZEN Text, `^…$` ist dort überflüssig. In fast allen anderen Sprachen
  sucht die Standardfunktion nur irgendwo im Text (siehe die Fassungen daneben).
- `[ -ü]` ist ein Codebereich von Leerzeichen bis ü und enthält Ziffern, Satzzeichen, Klammern.
  Für "Buchstaben" `\p{L}` nehmen.
- Erst trimmen, dann prüfen. Andersherum gilt "   " als gültiger Name und wird danach zum leeren Text.
- `Scanner.next()`/`nextInt()` und `nextLine()` nicht mischen: next() lässt das Zeilenende stehen, das
  folgende nextLine() liefert dann sofort eine leere Zeile. Hier wird nur zeilenweise gelesen.
- Datum: die Regex prüft nur die Form, 2024-02-30 passt. Die Gültigkeit prüft erst `LocalDate.parse`.
- Nicht eine Methode pro Zahlenbereich kopieren (1-2, 1-3, 0-5): Grenzen als Parameter.
- Keine Ausnahme werfen, nur um sie zwei Zeilen später selbst zu fangen. Ein if reicht. Ausnahmen sind
  für Fälle, die die Methode NICHT selbst behandeln kann (hier: Eingabeende).
*/
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.io.StringReader;
import java.io.UncheckedIOException;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.NoSuchElementException;
import java.util.function.Function;

public class InputValidationLoop {

    /** Ergebnis eines Prüfers: genau eines von beiden ist gesetzt. */
    record Parsed<T>(T value, String error) {
        static <T> Parsed<T> ok(T value) { return new Parsed<>(value, null); }
        static <T> Parsed<T> fail(String error) { return new Parsed<>(null, error); }
    }

    /** Quelle und Ziel werden hereingereicht: so lässt sich alles ohne Tastatur prüfen. */
    static class ConsoleInput {
        private final BufferedReader in;
        private final PrintStream out;

        ConsoleInput(BufferedReader in, PrintStream out) { this.in = in; this.out = out; }

        /** Die eine Schleife. Alle Lesemethoden unten bestehen nur aus ihrem Prüfer. */
        <T> T ask(String prompt, Function<String, Parsed<T>> parser) {
            while (true) {
                out.print(prompt + ": ");
                String line;
                try {
                    line = in.readLine();
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
                // null = Eingabe zu Ende. Ohne diese Abfrage dreht die Schleife endlos (oder es knallt mit NPE).
                if (line == null) throw new NoSuchElementException("Eingabe beendet, bevor '" + prompt + "' beantwortet war");
                Parsed<T> result = parser.apply(line.trim());
                if (result.error() == null) return result.value();
                out.println("  Fehler: " + result.error());
            }
        }

        /** Menüziffer in einem Bereich. Erst die Form prüfen, dann umwandeln: so kann parseInt nicht werfen. */
        int readChoice(String prompt, int min, int max) {
            return ask(prompt + " (" + min + "-" + max + ")", text -> {
                if (!text.matches("\\d{1,3}")) return Parsed.fail("bitte eine Zahl eingeben");
                int n = Integer.parseInt(text);
                return n >= min && n <= max ? Parsed.ok(n) : Parsed.fail("nur " + min + " bis " + max);
            });
        }

        /** Name: Buchstaben (auch Umlaute, Akzente), Leerzeichen, Bindestrich, Apostroph; 2-30 Zeichen. */
        String readName(String prompt) {
            return ask(prompt, text -> text.matches("\\p{L}[\\p{L} '-]{1,29}")
                    ? Parsed.ok(text)
                    : Parsed.fail("2-30 Zeichen, nur Buchstaben, Leerzeichen, - und '"));
        }

        /** Ziffernfolge, die Text bleibt (PLZ, Hausnummer): führende Nullen dürfen nicht verloren gehen. */
        String readDigits(String prompt, int minLength, int maxLength) {
            return ask(prompt, text -> text.matches("\\d{" + minLength + "," + maxLength + "}")
                    ? Parsed.ok(text)
                    : Parsed.fail("nur Ziffern, " + minLength + " bis " + maxLength + " Stellen"));
        }

        /** Datum: Form per Regex, Gültigkeit per LocalDate.parse (ISO-Format, standardmäßig streng). */
        LocalDate readDate(String prompt) {
            return ask(prompt + " (JJJJ-MM-TT)", text -> {
                if (!text.matches("\\d{4}-\\d{2}-\\d{2}")) return Parsed.fail("Form JJJJ-MM-TT");
                try {
                    return Parsed.ok(LocalDate.parse(text));
                } catch (DateTimeParseException e) {
                    // Hier ist das Fangen richtig: parse() ist der einzige Weg, die Gültigkeit zu erfahren.
                    return Parsed.fail("dieses Datum gibt es nicht");
                }
            });
        }

        boolean readYesNo(String prompt) {
            return ask(prompt + " (j/n)", text -> switch (text.toLowerCase()) {
                case "j", "ja", "y", "true" -> Parsed.ok(true);
                case "n", "nein", "no", "false" -> Parsed.ok(false);
                default -> Parsed.fail("nur j oder n");
            });
        }
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("--interaktiv")) {
            var console = new ConsoleInput(new BufferedReader(new InputStreamReader(System.in)), System.out);
            int choice = console.readChoice("Wahl", 1, 3);
            String name = console.readName("Name");
            LocalDate day = console.readDate("Geburtstag");
            System.out.println(choice + " / " + name + " / " + day);
            return;
        }

        // Selbsttest: jede Frage bekommt erst falsche, dann eine richtige Antwort.
        String script = """
                abc
                7
                2
                R2D2
                  Zoë Müller-Lüdenscheidt \s
                12a
                01234
                2024-2-3
                2024-02-30
                2024-02-29
                vielleicht
                J
                """;
        var console = new ConsoleInput(new BufferedReader(new StringReader(script)), System.out);
        check(console.readChoice("Wahl", 1, 3) == 2, "Menüziffer");
        check(console.readName("Name").equals("Zoë Müller-Lüdenscheidt"), "Name getrimmt, Umlaute erlaubt");
        check(console.readDigits("PLZ", 4, 5).equals("01234"), "führende Null bleibt");
        check(console.readDate("Geburtstag").equals(LocalDate.of(2024, 2, 29)), "Schalttag gültig, 30.2. nicht");
        check(console.readYesNo("Regeln bekannt"), "ja/nein");
        try {
            console.readChoice("Wahl", 1, 3);
            check(false, "Eingabeende muss eine Ausnahme geben");
        } catch (NoSuchElementException expected) {
            System.out.println("\n  (Eingabeende erkannt: " + expected.getMessage() + ")");
        }
        System.out.println("Demo ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);   // `assert` wäre ohne -ea wirkungslos
    }
}

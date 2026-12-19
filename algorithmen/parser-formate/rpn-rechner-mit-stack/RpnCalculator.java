/*
 * Rechner in umgekehrter polnischer Notation (RPN)
 *
 * Wozu:      Ausdrücke wie "3 4 + 2 *" ohne Klammern und ohne Vorrangregeln auswerten. Das ist die
 *            einfachste Form eines Interpreters und zeigt, wie ein Stack als Zwischenspeicher dient.
 * Ablauf:    1. Eingabe an Leerzeichen in Token zerlegen.
 *            2. Token ist eine Zahl -> auf den Stack.
 *            3. Token ist ein Befehl -> prüfen, ob genug Werte auf dem Stack liegen (Stelligkeit).
 *            4. Operanden nur ANSEHEN, Ergebnis berechnen; bei einem Fehler bleibt der Stack unverändert.
 *            5. Erst bei Erfolg die Operanden entfernen und das Ergebnis ablegen.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/TaschenRechnerV42Adv.java (Beschreibung: RPNRechner/README.md)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java RpnCalculator.java            (Demo)   oder   java RpnCalculator.java -i   (interaktiv)
 * Geprüft:   ja, am 2026-11-15 mit java RpnCalculator.java
 */
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Scanner;
import java.util.function.Function;

public class RpnCalculator {

    /** Fachlicher Fehler (Division durch 0 usw.). Der Stack ist danach unverändert. */
    static class RpnException extends RuntimeException {
        RpnException(String message) { super(message); }
    }

    /**
     * Ein Befehl: wie viele Werte er vom Stack braucht und was er dafür zurücklegt.
     * Die Operanden kommen in Eingabereihenfolge an: args[0] wurde zuerst eingegeben, das letzte
     * Element lag oben. "5 3 -" ruft also apply([5, 3]) auf und ergibt 2. Genau hier passiert der
     * klassische Fehler: wer zweimal pop() aufruft, bekommt zuerst die 3 und rechnet leicht 3 - 5.
     */
    record Command(int arity, Function<double[], double[]> apply) { }

    private static double[] one(double value) { return new double[] {value}; }

    private static final Map<String, Command> COMMANDS = Map.ofEntries(
            Map.entry("+", new Command(2, a -> one(a[0] + a[1]))),
            Map.entry("-", new Command(2, a -> one(a[0] - a[1]))),
            Map.entry("*", new Command(2, a -> one(a[0] * a[1]))),
            Map.entry("/", new Command(2, a -> {
                // Ohne die Prüfung käme bei double keine Ausnahme, sondern Infinity oder NaN heraus.
                if (a[1] == 0) throw new RpnException("Division durch 0");
                return one(a[0] / a[1]);
            })),
            Map.entry("yx", new Command(2, a -> one(Math.pow(a[0], a[1])))),
            Map.entry("sqrt", new Command(1, a -> {
                if (a[0] < 0) throw new RpnException("Wurzel aus negativer Zahl");
                return one(Math.sqrt(a[0]));
            })),
            Map.entry("inv", new Command(1, a -> {
                if (a[0] == 0) throw new RpnException("Kehrwert von 0");
                return one(1 / a[0]);
            })),
            Map.entry("ln", new Command(1, a -> {
                if (a[0] <= 0) throw new RpnException("ln braucht eine positive Zahl");
                return one(Math.log(a[0]));
            })),
            Map.entry("fact", new Command(1, a -> {
                // Math.floor statt (int)-Cast: der Cast kappt große Werte still auf Integer.MAX_VALUE.
                // Über 170! läuft double über (Infinity).
                if (a[0] < 0 || a[0] != Math.floor(a[0]) || a[0] > 170) {
                    throw new RpnException("Fakultät braucht eine ganze Zahl von 0 bis 170");
                }
                double result = 1;
                for (int i = 2; i <= a[0]; i++) result *= i;
                return one(result);
            })),
            // Stack-Befehle passen ins selbe Schema: sie legen nur andere Werte zurück.
            Map.entry("swap", new Command(2, a -> new double[] {a[1], a[0]})),
            Map.entry("dup", new Command(1, a -> new double[] {a[0], a[0]})),
            Map.entry("drop", new Command(1, a -> new double[0])),
            Map.entry("pi", new Command(0, a -> one(Math.PI))));

    /** Ende der Liste = oberstes Element. Eine Liste statt Deque, weil die Anzeige per Index liest. */
    private final List<Double> stack = new ArrayList<>();

    List<Double> stack() { return List.copyOf(stack); }

    void enter(String token) {
        Double number = parseNumber(token);
        if (number != null) {
            stack.add(number);
            return;
        }
        if (token.equals("clear")) {
            stack.clear();
            return;
        }
        Command command = COMMANDS.get(token);
        if (command == null) throw new RpnException("Unbekannter Befehl: " + token);
        // Stelligkeit VOR der Ausführung prüfen, sonst scheitert pop() auf leerem Stack mittendrin.
        if (stack.size() < command.arity()) {
            throw new RpnException(token + " braucht " + command.arity() + " Wert(e) auf dem Stack");
        }
        List<Double> top = stack.subList(stack.size() - command.arity(), stack.size());
        double[] args = top.stream().mapToDouble(Double::doubleValue).toArray();
        double[] results = command.apply().apply(args); // wirft bei Fehler; Stack noch unberührt
        top.clear(); // subList ist eine Sicht: clear() entfernt die Operanden aus dem Stack
        for (double result : results) stack.add(result);
    }

    void enterLine(String line) {
        for (String token : line.trim().split("\\s+")) {
            if (!token.isEmpty()) enter(token);
        }
    }

    /** Zahlerkennung per Parse-Versuch. Negative Zahlen ("-3") sind Zahlen, ein einzelnes "-" nicht. */
    private static Double parseNumber(String token) {
        // parseDouble nimmt auch "NaN", "Infinity" und "1d" an; hier nur Ziffernformen zulassen.
        if (!token.matches("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?")) return null;
        return Double.parseDouble(token);
    }

    /** Die obersten vier Ebenen, Ebene 1 (oben auf dem Stack) steht unten, wie beim Taschenrechner. */
    String display() {
        StringBuilder out = new StringBuilder();
        for (int level = 4; level >= 1; level--) {
            int index = stack.size() - level;
            out.append(index >= 0
                    ? String.format("%d:%22f%n", level, stack.get(index))
                    : String.format("%d:%n", level));
        }
        return out.toString();
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    static boolean fails(RpnCalculator calculator, String token) {
        try {
            calculator.enter(token);
            return false;
        } catch (RpnException e) {
            return true;
        }
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("-i")) {
            RpnCalculator calculator = new RpnCalculator();
            try (Scanner scanner = new Scanner(System.in)) {
                while (scanner.hasNext()) {
                    String token = scanner.next();
                    if (token.equals("exit")) break;
                    try {
                        calculator.enter(token);
                    } catch (RpnException e) {
                        System.out.println(e.getMessage());
                    }
                    System.out.print(calculator.display());
                }
            }
            return;
        }

        RpnCalculator c = new RpnCalculator();
        c.enterLine("3 4 + 2 *");                      // (3 + 4) * 2
        check(c.stack().equals(List.of(14.0)), "(3+4)*2 = 14");

        c.enterLine("clear 5 3 -");                    // Reihenfolge: 5 - 3, nicht 3 - 5
        check(c.stack().equals(List.of(2.0)), "5 3 - = 2");
        c.enterLine("clear 2 10 yx");
        check(c.stack().equals(List.of(1024.0)), "2 hoch 10");
        c.enterLine("clear 8 -2 /");                   // "-2" ist eine Zahl, kein Minus
        check(c.stack().equals(List.of(-4.0)), "negative Zahl");
        c.enterLine("clear 1 2 swap dup");
        check(c.stack().equals(List.of(2.0, 1.0, 1.0)), "swap und dup");
        c.enterLine("clear 5 fact 16 sqrt");
        check(c.stack().equals(List.of(120.0, 4.0)), "fact und sqrt");

        // Fehler lassen den Stack unverändert.
        c.enterLine("clear 7 0");
        check(fails(c, "/") && c.stack().equals(List.of(7.0, 0.0)), "Division durch 0");
        c.enterLine("clear -4");
        check(fails(c, "sqrt") && fails(c, "ln") && fails(c, "fact"), "ungültige Operanden");
        check(fails(c, "+") && c.stack().equals(List.of(-4.0)), "zu wenige Werte");
        check(fails(c, "foo") && fails(c, "NaN"), "unbekannte Token");

        c.enterLine("clear 1 2 3 4 5");
        System.out.print(c.display());                 // zeigt 2 bis 5, die 1 liegt tiefer
        check(c.display().lines().count() == 4 && c.display().startsWith("4:"), "vier Ebenen");
        System.out.println("ok");
    }
}

/*
 * Eigene Ausnahmeklassen: geprüft gegen ungeprüft
 *
 * Wozu:      Eigene Ausnahmen geben einem Fehler einen Namen, den der Aufrufer gezielt fangen kann. Java
 *            kennt zwei Arten: geprüfte (der Compiler zwingt zum Fangen oder Weiterreichen) und ungeprüfte.
 * Ablauf:    1. Ungeprüft: von RuntimeException erben. Für Programmierfehler und verletzte Vorbedingungen.
 *            2. Geprüft: von Exception erben. Die Methode nennt sie in "throws", der Aufrufer MUSS reagieren.
 *               Für erwartbare Fälle, auf die der Aufrufer sinnvoll antworten kann.
 *            3. Beim Fangen: spezielle catch-Blöcke vor allgemeinen.
 *            4. Beim Umverpacken die Ursache (cause) mitgeben, sonst geht der ursprüngliche Stacktrace verloren.
 * Herkunft:  eigenes Projekt (privat): PersonalManagement/InvalidPersonNameException.java, ItemNotFoundException.java;
 *            eigenes Projekt (privat): calc/calc/NegativeNumberError.java, Calculator.java, CalculatorApp.java;
 *            java-learning: ausbildung-uebungen/src/main/java/PM/Main.java (printStackTrace)
 * Braucht:   Java 17 oder neuer (geprüft mit OpenJDK 21), sonst nichts
 * Starten:   java CustomExceptions.java
 * Geprüft:   ja, am 2026-11-15 mit java CustomExceptions.java
 */
import java.util.ArrayList;
import java.util.InputMismatchException;
import java.util.List;
import java.util.Locale;
import java.util.Scanner;

public class CustomExceptions {

    // ---------- Ungeprüft: erbt von RuntimeException, muss nirgends deklariert oder gefangen werden ----------
    static class InvalidNameException extends RuntimeException {
        InvalidNameException(String message) { super(message); }
        // Zweiter Konstruktor mit Ursache. Im Original fehlte er; ohne ihn kann man beim Umverpacken
        // die auslösende Ausnahme nicht anhängen.
        InvalidNameException(String message, Throwable cause) { super(message, cause); }
    }

    // ---------- Geprüft: erbt von Exception ----------
    // Im Original hieß die Klasse NegativeNumberError. "Error" meint in Java aber etwas anderes
    // (java.lang.Error: OutOfMemoryError usw., nicht zum Fangen gedacht), daher hier ...Exception.
    static class NegativeNumberException extends Exception {
        NegativeNumberException(String message) { super(message); }
    }

    // "throws" gehört zur Signatur: ohne try/catch oder eigenes throws übersetzt kein Aufrufer.
    static double squareRoot(double a) throws NegativeNumberException {
        if (a < 0) throw new NegativeNumberException("Wurzel aus negativer Zahl nicht möglich: " + a);
        return Math.sqrt(a);
    }

    // Kein throws nötig, obwohl die Methode wirft: InvalidNameException ist ungeprüft.
    static String requireName(String name) {
        if (name == null || name.isBlank()) throw new InvalidNameException("Name darf nicht leer sein");
        return name.trim();
    }

    // Umverpacken: die technische Ausnahme wird zur fachlichen, die Ursache bleibt als cause erhalten.
    static int parseAge(String text) {
        try {
            return Integer.parseInt(text);
        } catch (NumberFormatException e) {
            throw new InvalidNameException("Alter ist keine Zahl: " + text, e);
        }
    }

    // Die Eingabeschleife des Rechners, hier mit einem Scanner über einem festen Text statt System.in.
    static List<String> runCalculator(String input) {
        List<String> log = new ArrayList<>();
        // Locale.ROOT: sonst erwartet nextDouble() auf einem deutschen System "2,5" statt "2.5".
        Scanner scanner = new Scanner(input).useLocale(Locale.ROOT);
        while (scanner.hasNext()) {
            try {
                double value = scanner.nextDouble();
                log.add("sqrt = " + squareRoot(value));
            } catch (NegativeNumberException e) {
                // Speziell VOR allgemein. Umgekehrt (catch Exception zuerst) lehnt der Compiler ab,
                // weil der zweite Block nie erreicht würde.
                log.add("Fehler: " + e.getMessage());
            } catch (InputMismatchException e) {
                log.add("Fehler: ungültige Eingabe");
                // Fallstrick: nextDouble() lässt die unlesbare Eingabe im Puffer stehen. Ohne diese Zeile
                // liest der nächste Durchlauf dasselbe Wort wieder: Endlosschleife.
                scanner.nextLine();
            }
            // Bewusst kein "catch (Exception e)": das würde auch echte Programmierfehler
            // (NullPointerException …) als "ungültige Eingabe" verstecken.
        }
        return log;
    }

    public static void main(String[] args) {
        List<String> log = runCalculator("9\nabc\n-4\n2.25\n");
        log.forEach(System.out::println);
        check(log.equals(List.of("sqrt = 3.0", "Fehler: ungültige Eingabe",
                "Fehler: Wurzel aus negativer Zahl nicht möglich: -4.0", "sqrt = 1.5")), "Ablauf der Eingabeschleife");

        // Ungeprüfte Ausnahme: fangen ist freiwillig, hier zur Demonstration.
        try {
            requireName("   ");
            check(false, "hätte werfen müssen");
        } catch (InvalidNameException e) {
            check(e.getMessage().contains("leer"), "Nachricht");
        }

        // Ursache bleibt erhalten und erscheint im Stacktrace als "Caused by: …".
        try {
            parseAge("zwölf");
            check(false, "hätte werfen müssen");
        } catch (InvalidNameException e) {
            check(e.getCause() instanceof NumberFormatException, "cause muss erhalten bleiben");
            // Stacktrace nach System.out statt System.err, damit er in der Ausgabe an der richtigen
            // Stelle steht (stderr ist ungepuffert und überholt sonst die normale Ausgabe).
            System.out.println("--- Stacktrace (gekürzt) ---");
            StackTraceElement top = e.getStackTrace()[0];
            System.out.println(e + "\n\tat " + top + "\nCaused by: " + e.getCause());
        }
        System.out.println("ok");
    }

    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

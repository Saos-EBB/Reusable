/*
 * Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern
 *
 * Wozu:      Ein Lauf ruft für hunderte Einträge denselben fremden Dienst auf. Sperrt der Dienst oder ist er
 *            weg, säße jeder weitere Aufruf seinen Timeout ab (300 × 30 s). Die Bremse merkt sich Fehler in
 *            Folge und lässt ab dem Limit alle weiteren Aufrufe sofort scheitern, ohne den Dienst zu berühren.
 * Ablauf:    1. new FailureBrake<>(fn, max) umhüllt eine Funktion; call(arg) hat dieselbe Bedeutung wie fn.
 *            2. Vor jedem Aufruf: Zähler >= max → sofort BrakeOpenException.
 *            3. Erfolg setzt den Zähler auf 0, ein Fehler erhöht ihn und wird unverändert weitergeworfen.
 * Grenzen:   Bewusst minimal, kein voller Circuit Breaker: kein Half-Open, kein Zurücksetzen über Zeit.
 *            Die Bremse gilt für einen Lauf; neuer Lauf = neue Instanz = zurückgesetzt.
 * Herkunft:  eigenes Projekt (privat): lib/find-email.ts (mitFehlerBremse); hier nach Java übertragen
 * Braucht:   Java 17, nur Standardbibliothek
 * Starten:   java -ea FailureBrake.java
 * Geprüft:   ja, am 2026-11-15 mit java -ea FailureBrake.java
 */
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

public class FailureBrake<A, R> {

    /** java.util.function.Function darf keine geprüften Ausnahmen werfen; Netzaufrufe tun das aber. */
    @FunctionalInterface
    public interface ThrowingFunction<A, R> {
        R apply(A arg) throws Exception;
    }

    /** Eigener Typ: Der Aufrufer kann "Bremse zu" von einem echten Fehlschlag unterscheiden. */
    public static class BrakeOpenException extends RuntimeException {
        BrakeOpenException(int max) {
            super("Aufrufe ausgesetzt nach " + max + " Fehlschlägen in Folge");
        }
    }

    private final ThrowingFunction<A, R> fn;
    private final int max;
    // Atomic, damit die Bremse auch aus mehreren Threads benutzt werden kann. Bei parallelen Aufrufen
    // ist "in Folge" unscharf (ein später Erfolg setzt zurück); als Schutz vor Timeouts reicht das.
    private final AtomicInteger failures = new AtomicInteger();

    public FailureBrake(ThrowingFunction<A, R> fn, int max) {
        this.fn = fn;
        this.max = max;
    }

    public R call(A arg) throws Exception {
        if (failures.get() >= max) throw new BrakeOpenException(max);
        try {
            R result = fn.apply(arg);
            failures.set(0); // "in Folge": ein Erfolg beweist, dass der Dienst lebt
            return result;
        } catch (Exception e) {
            failures.incrementAndGet();
            throw e;
        }
    }

    /*
     * Fallstrick beim Aufrufer: fn muss "gescheitert" (Exception) und "nichts gefunden" (null bzw. Optional.empty)
     * sauber trennen. Fängt fn seine Fehler selbst und gibt null zurück, zählt die Bremse nie hoch. Und
     * speichert der Aufrufer bei einer Exception "nichts gefunden", steht das dauerhaft falsch in den Daten
     * und der Eintrag wird nie wieder versucht. Bei Fehler also: Ergebnis offen lassen.
     */

    // ---------------------------------------------------------------- Demo
    private static int calls = 0;
    private static boolean serviceDown = false;

    private static String lookup(String company) throws IOException {
        calls++;
        if (serviceDown) throw new IOException("Timeout");
        return company.equals("Unbekannt GmbH") ? null : "kontakt@" + company.toLowerCase() + ".example.com";
    }

    private static boolean failsWith(FailureBrake<String, String> brake, String arg, Class<? extends Exception> type) {
        try {
            brake.call(arg);
            return false;
        } catch (Exception e) {
            return type.isInstance(e);
        }
    }

    public static void main(String[] args) throws Exception {
        var guarded = new FailureBrake<String, String>(FailureBrake::lookup, 3);
        assert guarded.call("Acme").equals("kontakt@acme.example.com");
        assert guarded.call("Unbekannt GmbH") == null; // "nichts gefunden" ist kein Fehler

        serviceDown = true;
        assert failsWith(guarded, "A", IOException.class);
        assert failsWith(guarded, "B", IOException.class);
        serviceDown = false;
        assert guarded.call("C") != null; // Erfolg dazwischen: Zähler wieder 0
        serviceDown = true;
        for (String name : List.of("D", "E", "F")) assert failsWith(guarded, name, IOException.class);

        int before = calls;
        assert failsWith(guarded, "G", BrakeOpenException.class); // sofort, ohne Aufruf
        serviceDown = false;
        assert failsWith(guarded, "H", BrakeOpenException.class); // bleibt zu, auch wenn der Dienst wieder da wäre
        assert calls == before;

        // Die Schleife im Lauf: Fehler → Eintrag bleibt offen, nicht "keine Adresse".
        Map<String, String> results = new LinkedHashMap<>();
        var fresh = new FailureBrake<String, String>(FailureBrake::lookup, 3); // neuer Lauf, neue Bremse
        for (String company : List.of("Acme", "Unbekannt GmbH")) {
            try {
                results.put(company, fresh.call(company));
            } catch (Exception e) {
                // offen lassen, der nächste Lauf versucht es wieder
            }
        }
        assert results.size() == 2 && results.get("Unbekannt GmbH") == null && results.get("Acme") != null;

        boolean assertionsOn = false;
        assert assertionsOn = true; // läuft nur mit -ea
        if (!assertionsOn) throw new IllegalStateException("Bitte mit -ea starten, sonst prüft die Demo nichts");
        System.out.println("ok: nach 3 Fehlern in Folge wird nicht mehr aufgerufen");
    }
}

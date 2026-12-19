/*
 * Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen
 *
 * Wozu:      Eine Konfigdatei enthält eine Liste gleichartiger Einträge (hier: Suchanfragen pro Portal), die
 *            ein Mensch pflegt. Ein Tippfehler in einem von zwanzig Einträgen soll weder still verschluckt
 *            werden noch den ganzen Lauf kosten. Jeder Adapter beschreibt seine Felder als Daten.
 * Ablauf:    1. Schema pro Adapter: Liste von QueryField (key, required).
 *            2. checkQuery(schema, query) liefert Probleme als Daten: Missing oder Unknown (sealed interface).
 *            3. describe macht daraus Text; der switch ist vollständig, der Compiler prüft das.
 *            4. usableQueries filtert beim Lauf: fehlerhafte Einträge fallen mit Warnung heraus.
 *            5. Beim Speichern dieselbe Prüfung streng anwenden: irgendein Problem → nichts schreiben.
 * Herkunft:  eigenes Projekt (privat): lib/query-schema.ts, lib/config-store.ts (validateSources); hier nach Java übertragen
 * Braucht:   Java 21 (sealed interface, Record-Muster im switch)
 * Starten:   java -ea QuerySchema.java
 * Geprüft:   ja, am 2026-11-15 mit java -ea QuerySchema.java
 */
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

public class QuerySchema {

    record QueryField(String key, boolean required) {}

    record Adapter(String name, List<QueryField> querySchema) {}

    // Probleme als Datentypen statt als fertige Sätze: Tests vergleichen Werte (Records haben equals),
    // und eine Oberfläche kann auf die Art reagieren. `sealed`: Kommt eine dritte Art dazu, meldet der
    // Compiler jeden switch, der sie noch nicht behandelt.
    sealed interface Problem permits Missing, Unknown {}

    record Missing(String key) implements Problem {}

    record Unknown(String key, List<String> expected) implements Problem {}

    /** Leere Liste = in Ordnung. */
    static List<Problem> checkQuery(List<QueryField> schema, Map<String, String> query) {
        List<String> known = schema.stream().map(QueryField::key).toList();
        List<Problem> problems = new ArrayList<>();
        for (QueryField field : schema) {
            // isBlank: nur Leerzeichen zählt als fehlend, sonst geht eine leere Suche hinaus.
            if (field.required() && query.getOrDefault(field.key(), "").isBlank()) {
                problems.add(new Missing(field.key()));
            }
        }
        for (String key : query.keySet()) {
            // Unbekannte Schlüssel sind fast immer Tippfehler ("locaton").
            if (!known.contains(key)) problems.add(new Unknown(key, known));
        }
        return problems;
    }

    static String describe(Problem p) {
        return switch (p) {
            case Missing(String key) -> "Pflichtfeld \"" + key + "\" fehlt";
            case Unknown(String key, List<String> expected) ->
                "unbekannter Schlüssel \"" + key + "\", erwartet: " + String.join(", ", expected);
        };
    }

    /**
     * Beim Lauf nachsichtig: Der Rest läuft weiter. `warn` ist ein Parameter, damit Tests die Meldungen
     * einsammeln können, ohne System.err umzuleiten.
     */
    static List<Map<String, String>> usableQueries(Adapter adapter, List<Map<String, String>> queries, Consumer<String> warn) {
        List<Map<String, String>> usable = new ArrayList<>();
        for (int i = 0; i < queries.size(); i++) {
            List<Problem> problems = checkQuery(adapter.querySchema(), queries.get(i));
            if (problems.isEmpty()) {
                usable.add(queries.get(i));
            } else {
                warn.accept("[" + adapter.name() + "] Anfrage " + (i + 1) + " übersprungen: "
                    + String.join("; ", problems.stream().map(QuerySchema::describe).toList()));
            }
        }
        return usable;
    }

    /** Beim Speichern streng: Ist die Liste nicht leer, wird nichts geschrieben. */
    static List<String> validateForSave(Adapter adapter, List<Map<String, String>> queries) {
        List<String> errors = new ArrayList<>();
        for (int i = 0; i < queries.size(); i++) {
            for (Problem p : checkQuery(adapter.querySchema(), queries.get(i))) {
                errors.add("Anfrage " + (i + 1) + ": " + describe(p));
            }
        }
        return errors;
    }

    /** Map mit fester Reihenfolge der Schlüssel (Map.of garantiert keine). */
    private static Map<String, String> query(String... pairs) {
        Map<String, String> m = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) m.put(pairs[i], pairs[i + 1]);
        return m;
    }

    public static void main(String[] args) {
        Adapter jobs = new Adapter("jobs", List.of(new QueryField("keyword", true), new QueryField("location", false)));

        assert checkQuery(jobs.querySchema(), query("keyword", "python", "location", "Wien")).isEmpty();
        assert checkQuery(jobs.querySchema(), query("keyword", "   ", "locaton", "Wien"))
            .equals(List.of(new Missing("keyword"), new Unknown("locaton", List.of("keyword", "location"))));

        List<String> warnings = new ArrayList<>();
        var queries = List.of(query("keyword", "python"), query("location", "Graz"), query("keyword", "java", "location", "Linz"));
        var usable = usableQueries(jobs, queries, warnings::add);
        assert usable.equals(List.of(queries.get(0), queries.get(2))) : usable; // zwei von drei laufen
        assert warnings.equals(List.of("[jobs] Anfrage 2 übersprungen: Pflichtfeld \"keyword\" fehlt")) : warnings;

        assert validateForSave(jobs, List.of(queries.get(0))).isEmpty();
        assert validateForSave(jobs, List.of(query("keyword", "x", "page", "2")))
            .equals(List.of("Anfrage 1: unbekannter Schlüssel \"page\", erwartet: keyword, location"));

        boolean assertionsOn = false;
        assert assertionsOn = true; // läuft nur mit -ea
        if (!assertionsOn) throw new IllegalStateException("Bitte mit -ea starten, sonst prüft die Demo nichts");
        System.out.println("ok: Probleme als Daten, Lauf überspringt, Speichern lehnt ab");
    }
}

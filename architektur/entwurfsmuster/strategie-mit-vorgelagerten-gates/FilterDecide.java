/*
 * Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil
 * Wozu:      Eine Entscheidung ("passt diese Stellenanzeige?") kann billig per Regex oder teuer per
 *            Sprachmodell getroffen werden. Beide Wege sollen austauschbar sein und dasselbe Ergebnis
 *            liefern; eindeutige Fälle sollen den teuren Weg nicht erreichen; und ein Fehler darf nie
 *            dazu führen, dass etwas still aussortiert wird.
 * Ablauf:    1. decide() prüft zuerst deterministische Gates (Ausschlusswörter im Titel).
 *               Treffer -> sofort FILTERED_OUT, die Strategie wird nicht aufgerufen.
 *            2. Sonst ruft decide() die gewählte FilterStrategy auf (Regex oder Modell).
 *            3. Jede Strategie liefert dieselbe Decision: MATCHED | UNCERTAIN | FILTERED_OUT (+ Grund).
 *            4. Die Modell-Strategie lässt das Modell nur Einzelkriterien mit JA/NEIN/UNSICHER
 *               beantworten; die Abbildung auf die Entscheidung macht Code (mapJudgment).
 *            5. Ungültige Antwort oder Fehler -> UNCERTAIN (Prüfstapel), nie Ablehnung.
 * Herkunft:  eigenes Projekt (privat): lib/filter-decide.ts, lib/filter-types.ts, lib/filter-regex.ts,
 *            lib/filter-nimble.ts, lib/filter-judgment.ts, lib/title-filter.ts;
 *            eigenes Projekt (privat)/tools/scrape-to-mail: lib/filter-decide.ts, lib/filter-llm.ts
 * Braucht:   nichts (geprüft mit Java 21). Das Modell ist hier eine eingesetzte Funktion.
 * Starten:   javac -d /tmp/out FilterDecide.java && java -cp /tmp/out FilterDecide
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> FilterDecide.java && java -cp <tmp> FilterDecide
 */
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class FilterDecide {

    record Posting(String title, String text) {}

    enum Status { MATCHED, UNCERTAIN, FILTERED_OUT }

    // Dieses Urteil getrennt vom Arbeitsstatus des Datensatzes speichern, sonst überschreibt der
    // nächste Arbeitsschritt, warum etwas im Stapel gelandet ist.
    record Decision(Status status, String rejectedBy) {
        static Decision of(Status status) { return new Decision(status, null); }
        static Decision rejected(String reason) { return new Decision(Status.FILTERED_OUT, reason); }
    }

    // Ein Interface mit genau einer Methode: Strategien können Klassen, Lambdas oder
    // Methodenreferenzen sein.
    @FunctionalInterface
    interface FilterStrategy {
        Decision decide(Posting posting);
    }

    // ---------- Gate: billig, deterministisch, für alle Strategien gleich ----------
    private static final List<String> HARD_EXCLUDE = List.of("senior", "lead", "principal");

    static Optional<Decision> titleGate(String title) {
        // In Wörter zerlegen, dann contains pro Wort: findet Zusammensetzungen ("Seniorentwickler").
        String[] tokens = title.toLowerCase(Locale.ROOT).split("[^a-zäöüß]+");
        for (String term : HARD_EXCLUDE) {
            for (String token : tokens) {
                if (token.contains(term)) return Optional.of(Decision.rejected("Titel enthält '" + term + "'"));
            }
        }
        return Optional.empty();
    }

    // ---------- Strategie 1: Regex ----------
    private static final Pattern YEARS = Pattern.compile("mindestens (\\d+) jahre", Pattern.CASE_INSENSITIVE);
    private static final Pattern JUNIOR = Pattern.compile("\\bjunior\\b|berufseinsteiger", Pattern.CASE_INSENSITIVE);

    static Decision regexStrategy(Posting posting) {
        Matcher years = YEARS.matcher(posting.text());
        if (years.find() && Integer.parseInt(years.group(1)) >= 3) {
            return Decision.rejected("Erfahrung: '" + years.group() + "'");
        }
        if (JUNIOR.matcher(posting.text()).find()) return Decision.of(Status.MATCHED);
        // Die Regex-Strategie lehnt nur ab, was sie SICHER erkennt. Alles andere ist UNCERTAIN.
        return Decision.of(Status.UNCERTAIN);
    }

    // ---------- Strategie 2: Modell urteilt über Einzelkriterien, Code entscheidet ----------
    enum Tri { JA, NEIN, UNSICHER }

    record Judgment(Tri relevantRole, Tri needsSeniorExperience) {}

    /** Die Antwort eines Modells ist fremde Eingabe: strikt prüfen. */
    static Optional<Judgment> parseJudgment(Map<String, String> raw) {
        try {
            // valueOf wirft IllegalArgumentException bei unbekanntem Namen und NullPointerException
            // bei fehlendem Schlüssel: beides heißt "ungültige Antwort".
            return Optional.of(new Judgment(
                    Tri.valueOf(raw.get("relevantRole").toUpperCase(Locale.ROOT)),
                    Tri.valueOf(raw.get("needsSeniorExperience").toUpperCase(Locale.ROOT))));
        } catch (IllegalArgumentException | NullPointerException e) {
            return Optional.empty();
        }
    }

    /** Kriterien -> Entscheidung, rein. Das Modell sagt nie "ablehnen", es beantwortet Fragen. */
    static Decision mapJudgment(Optional<Judgment> judgment) {
        if (judgment.isEmpty()) return Decision.of(Status.UNCERTAIN);  // nie wegen eines Fehlers ablehnen
        Judgment j = judgment.get();
        if (j.relevantRole() == Tri.NEIN) return Decision.rejected("Rolle passt nicht");
        if (j.needsSeniorExperience() == Tri.JA) return Decision.rejected("Erfahrung gefordert");
        if (j.relevantRole() == Tri.JA && j.needsSeniorExperience() == Tri.NEIN) return Decision.of(Status.MATCHED);
        return Decision.of(Status.UNCERTAIN);
    }

    /** judge schickt den Text ans Modell; hereingereicht, damit Tests kein Modell brauchen. */
    static FilterStrategy modelStrategy(Function<Posting, Map<String, String>> judge, int retries) {
        return posting -> {
            for (int attempt = 0; attempt <= retries; attempt++) {
                Optional<Judgment> judgment;
                try {
                    judgment = parseJudgment(judge.apply(posting));
                } catch (RuntimeException e) {  // Netz- oder Serverfehler. In echt loggen.
                    judgment = Optional.empty();
                }
                if (judgment.isPresent()) return mapJudgment(judgment);
            }
            return mapJudgment(Optional.empty());
        };
    }

    // ---------- Orchestrator ----------
    static Decision decide(Posting posting, FilterStrategy strategy) {
        // orElseGet (nicht orElse): die Strategie läuft nur, wenn das Gate nichts entschieden hat.
        // orElse(strategy.decide(posting)) würde den teuren Aufruf IMMER auswerten.
        return titleGate(posting.title()).orElseGet(() -> strategy.decide(posting));
    }

    static FilterStrategy resolveStrategy(String mode, Function<Posting, Map<String, String>> judge) {
        return switch (mode) {
            case "regex" -> FilterDecide::regexStrategy;
            case "model" -> modelStrategy(judge, 1);
            default -> throw new IllegalArgumentException("Ungültiger Modus '" + mode + "'. Erlaubt: regex, model");
        };
    }

    public static void main(String[] args) {
        int[] calls = {0};
        Deque<Object> answers = new ArrayDeque<>();
        Function<Posting, Map<String, String>> fakeJudge = posting -> {
            calls[0]++;
            Object next = answers.removeFirst();
            if (next instanceof RuntimeException e) throw e;
            @SuppressWarnings("unchecked") Map<String, String> answer = (Map<String, String>) next;
            return answer;
        };
        FilterStrategy model = resolveStrategy("model", fakeJudge);

        // 1. Gate greift: das Modell wird nicht aufgerufen.
        check(decide(new Posting("Senior Developer", ""), model).status() == Status.FILTERED_OUT && calls[0] == 0,
                "Gate spart den Modellaufruf");

        // 2. Gültige Antwort -> Code bildet ab.
        answers.add(Map.of("relevantRole", "ja", "needsSeniorExperience", "nein"));
        check(decide(new Posting("Developer", ""), model).status() == Status.MATCHED, "matched");
        answers.add(Map.of("relevantRole", "ja", "needsSeniorExperience", "unsicher"));
        check(decide(new Posting("Developer", ""), model).status() == Status.UNCERTAIN, "unsicher bleibt unsicher");

        // 3. Erst kaputt, dann gültig: der zweite Versuch zählt.
        calls[0] = 0;
        answers.add(Map.of("relevantRole", "vielleicht"));
        answers.add(Map.of("relevantRole", "nein", "needsSeniorExperience", "nein"));
        check(decide(new Posting("Koch", ""), model).status() == Status.FILTERED_OUT && calls[0] == 2, "wiederholt");

        // 4. Zweimal Fehler -> UNCERTAIN, nie FILTERED_OUT.
        answers.add(new IllegalStateException("Verbindung weg"));
        answers.add(Map.of());
        check(decide(new Posting("Developer", ""), model).status() == Status.UNCERTAIN, "Fehler lehnt nie ab");

        // 5. Dieselbe Decision-Form aus der Regex-Strategie.
        FilterStrategy regex = resolveStrategy("regex", fakeJudge);
        check(decide(new Posting("Dev", "Mindestens 5 Jahre Erfahrung"), regex).status() == Status.FILTERED_OUT, "regex lehnt ab");
        check(decide(new Posting("Dev", "Junior willkommen"), regex).status() == Status.MATCHED, "regex matched");
        check(decide(new Posting("Dev", "Wir suchen dich"), regex).status() == Status.UNCERTAIN, "regex unsicher");
        System.out.println("ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

/*
 * Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern (Java-Fassung)
 *
 * Wozu:      Einen Text ohne LLM danach bewerten, ob er eine harte Anforderung enthält (Beispiel:
 *            "mindestens 3 Jahre Berufserfahrung"). Eine Zahl allein sagt nichts ("seit 20 Jahren am
 *            Markt"); erst der Satz drumherum entscheidet. Die Wortlisten sind Daten, kein Code.
 * Ablauf:    1. Text klein schreiben und in Sätze zerlegen (Satzzeichen, Zeilenumbruch, Aufzählungszeichen).
 *            2. Satz mit Entschärfer ("idealerweise", "keine", ...) überspringen.
 *            3. Enthält der Satz eine harte Phrase ("mehrjährige"), ist das ein Treffer.
 *            4. Sonst: nur wenn ein Kontextwort im Satz steht, die Jahreszahl herausziehen
 *               (Bereich "3-5" zuerst, untere Zahl zählt) und mit der Schwelle vergleichen.
 *            5. Kein Satz hat getroffen -> leeres Optional (im Zweifel durchlassen).
 * Herkunft:  eigenes Projekt (privat): lib/experience-regex.ts, config/experience-rules.json (TypeScript-Original)
 * Braucht:   nichts (JDK 16+ wegen record; geprüft mit OpenJDK 21). Das JDK hat keinen JSON-Parser:
 *            im echten Projekt die Regeln mit Jackson/Gson aus einer Datei in den record laden.
 * Starten:   javac -d /tmp/out SentenceRegexFilter.java && java -cp /tmp/out SentenceRegexFilter
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class SentenceRegexFilter {

    /**
     * @param contextWords die Zahl zählt nur, wenn eines davon im selben Satz steht
     * @param hardPhrases  genügen sich selbst, auch ohne Zahl
     * @param softeners    "optional"- und Verneinungsmarker: entschärfen den ganzen Satz
     */
    record FilterRules(int minYears, List<String> contextWords, List<String> hardPhrases, List<String> softeners) {}

    // Reihenfolge ist entscheidend: der Bereich "3-5 Jahre" MUSS vor der einfachen Regel stehen, die
    // in "3-5 Jahre" sonst "5 Jahre" findet (obere statt untere Grenze).
    // \d{1,2}: Jahreszahlen wie "ab 2020" sind keine Erfahrungsjahre.
    private static final List<Pattern> YEAR_PATTERNS = List.of(
            Pattern.compile("(\\d{1,2})\\s*[-–]\\s*\\d{1,2}\\s*\\+?\\s*(?:jahr\\w*|years?)"), // Gruppe 1 = untere Zahl
            Pattern.compile("(\\d{1,2})\\s*\\+\\s*(?:jahr\\w*|years?)"),
            Pattern.compile("\\b(\\d{1,2})\\s*(?:jahr\\w*|years?)"),
            Pattern.compile("\\b(?:mind\\.?|mindestens|ab)\\s*(\\d{1,2})\\b"));

    // Aufzählungszeichen (" - ", " • ") trennen wie Satzenden: aus einer <li>-Liste wird beim
    // HTML-Entfernen oft EINE Zeile, und ein "idealerweise" im letzten Punkt würde sonst alles davor
    // entschärfen. Bindestrich nur MIT Leerzeichen drumherum, sonst würde "3-5 Jahre" zerrissen.
    private static final Pattern SENTENCE_SPLIT = Pattern.compile("[.!?;\\n]+|\\s[-–•·]\\s");

    record YearMatch(int years, String text) {}

    static Optional<YearMatch> extractYears(String sentence) {
        for (Pattern pattern : YEAR_PATTERNS) {
            Matcher m = pattern.matcher(sentence);
            if (m.find()) { // find, nicht matches: matches verlangt, dass der GANZE Satz passt
                return Optional.of(new YearMatch(Integer.parseInt(m.group(1)), m.group()));
            }
        }
        return Optional.empty();
    }

    /** Liefert die Fundstelle (zum Nachvollziehen) oder ein leeres Optional. */
    static Optional<String> checkRequirement(String text, FilterRules rules) {
        // Locale.ROOT: mit türkischer Systemsprache würde aus "I" sonst ein "ı" ohne Punkt.
        for (String raw : SENTENCE_SPLIT.split(text.toLowerCase(Locale.ROOT))) {
            String sentence = raw.strip();
            if (sentence.isEmpty()) continue;
            // Entschärfer gilt für den ganzen Satz und kommt zuerst: lieber einen Treffer verpassen
            // als fälschlich aussortieren.
            if (rules.softeners().stream().anyMatch(sentence::contains)) continue;

            Optional<String> phrase = rules.hardPhrases().stream().filter(sentence::contains).findFirst();
            if (phrase.isPresent()) return phrase;

            if (rules.contextWords().stream().anyMatch(sentence::contains)) {
                Optional<YearMatch> found = extractYears(sentence);
                if (found.isPresent() && found.get().years() >= rules.minYears()) {
                    return Optional.of(found.get().text());
                }
            }
        }
        return Optional.empty();
    }

    public static void main(String[] args) {
        // Alles klein geschrieben, weil gegen klein geschriebenen Text verglichen wird.
        FilterRules rules = new FilterRules(3,
                List.of("erfahrung", "experience"),
                List.of("mehrjährige", "langjährige", "proven experience"),
                List.of("von vorteil", "wünschenswert", "idealerweise", "nice to have",
                        "keine", "ohne", "nicht erforderlich", "erste erfahrung"));

        expect(rules, "Du bringst mindestens 3 Jahre Berufserfahrung mit.", "3 jahre");
        expect(rules, "Wir sind seit 20 Jahren am Markt. Erfahrung mit Java hilft.", null);
        expect(rules, "Idealerweise 5 Jahre Erfahrung.", null);
        expect(rules, "Keine Berufserfahrung nötig, 3 Jahre Erfahrung sind kein Muss.", null);
        expect(rules, "2-4 Jahre Erfahrung", null); // die untere Zahl (2) zählt, nicht die 4
        expect(rules, "3-5 Jahre Erfahrung", "3-5 jahre");
        expect(rules, "Erfahrung: 5+ years", "5+ years");
        expect(rules, "Mehrjährige Praxis im Vertrieb", "mehrjährige");
        expect(rules, "Erfahrung im Team ab 2020 aufgebaut", null); // Jahreszahl ist keine Dauer
        expect(rules, "Langjährige Erfahrung in Java - idealerweise Kenntnisse in Kotlin", "langjährige");
        System.out.println("ok");
    }

    private static void expect(FilterRules rules, String text, String expected) {
        String actual = checkRequirement(text, rules).orElse(null);
        if (!java.util.Objects.equals(actual, expected)) {
            throw new AssertionError(text + ": erwartet " + expected + ", bekommen " + actual);
        }
    }
}

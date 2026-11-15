/*
 * Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung (Java-Fassung)
 *
 * Wozu:      Eine Wortliste (unerwünschte Wörter in Chat, Profiltext, Nickname) lässt sich mit "m1st",
 *            "m!st" oder "m i s t" trivial umgehen. Vor dem Abgleich wird der Text deshalb normalisiert.
 *            Gedacht zum MARKIEREN für die Moderation, nicht zum harten Blockieren (Fehlalarme möglich).
 * Ablauf:    1. Wortliste beim Start aufbauen: feste Liste plus eigene Wörter aus der Datenbank
 *               (Ladefehler abfangen, der Dienst startet trotzdem).
 *            2. Leetspeak zurückübersetzen: 0->o, 1->i, 3->e, 4->a, 5->s, @->a, $->s ...
 *            3. Sperrschrift zusammenziehen: ab drei Einzelzeichen, getrennt durch Leerzeichen/Punkt/Strich.
 *            4. Text in Wörter zerlegen und GANZE Wörter gegen die Liste prüfen.
 *            5. Original UND Normalform prüfen; das erste gefundene Wort zurückgeben.
 * Herkunft:  XXX: src/modules/core/moderation/profanity.service.ts (TypeScript-Original, mit leo-profanity)
 * Braucht:   nichts (geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out LeetWordFilter.java && java -cp /tmp/out LeetWordFilter
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class LeetWordFilter {

    private static final Map<String, String> LEET = Map.ofEntries(
            Map.entry("0", "o"), Map.entry("1", "i"), Map.entry("3", "e"), Map.entry("4", "a"),
            Map.entry("5", "s"), Map.entry("6", "b"), Map.entry("7", "t"), Map.entry("8", "b"),
            Map.entry("9", "g"), Map.entry("@", "a"), Map.entry("$", "s"), Map.entry("!", "i"));
    // Das "!" nur übersetzen, wenn direkt danach ein Buchstabe/eine Ziffer kommt ("m!st"). Sonst würde
    // aus "m1st!" am Satzende "misti" und rutschte durch.
    private static final Pattern LEET_RE = Pattern.compile("[013456789@$]|!(?=[\\p{L}\\p{N}])");
    // Sperrschrift: ein Einzelzeichen, dann mindestens ZWEI weitere mit Trennern dazwischen.
    // (?<!\S)/(?!\S): davor und danach Leerraum oder Textrand, sonst würde mitten in Wörtern angesetzt.
    // {2,}: erst ab drei Zeichen, sonst verkleben zwei normale Einbuchstaben-Wörter.
    private static final Pattern SPACED_RE = Pattern.compile("(?<!\\S)\\S(?:[.\\-_* ]+\\S){2,}(?!\\S)");
    private static final Pattern SEPARATORS_RE = Pattern.compile("[.\\-_* ]+");
    private static final Pattern NON_WORD_RE = Pattern.compile("[^\\p{L}\\p{N}]+");

    private final Set<String> words = new HashSet<>();

    LeetWordFilter(Collection<String> staticWords) {
        add(staticWords);
    }

    void add(Collection<String> newWords) {
        for (String w : newWords) words.add(w.toLowerCase(Locale.ROOT).strip());
    }

    /**
     * Eigene Wörter (z. B. aus der Datenbank) nachladen. Fehlt die Tabelle noch, startet der Dienst
     * mit der festen Liste statt gar nicht; der Fehler wird gemeldet, nicht verschluckt.
     */
    boolean loadCustomWords(Supplier<List<String>> loader) {
        try {
            add(loader.get());
            return true;
        } catch (RuntimeException e) {
            System.err.println("Eigene Wörter nicht geladen, weiter mit fester Liste: " + e.getMessage());
            return false;
        }
    }

    static String normalize(String text) {
        // quoteReplacement: im Ersatztext haben "$" und "\" Sonderbedeutung.
        String unleeted = LEET_RE.matcher(text)
                .replaceAll(m -> Matcher.quoteReplacement(LEET.get(m.group())));
        return SPACED_RE.matcher(unleeted)
                .replaceAll(m -> Matcher.quoteReplacement(SEPARATORS_RE.matcher(m.group()).replaceAll("")));
    }

    // Ganze Wörter vergleichen, keine Teilstrings: sonst schlägt "mist" in "Optimist" an.
    private Optional<String> findInWords(String text) {
        for (String token : NON_WORD_RE.split(text.toLowerCase(Locale.ROOT))) {
            if (words.contains(token)) return Optional.of(token);
        }
        return Optional.empty();
    }

    /**
     * BEIDE Fassungen prüfen: die Normalform fängt Verschleierung, das Original fängt Listeneinträge
     * mit Ziffern ("bl0ed") und alles, was die Normalisierung kaputt machen würde.
     */
    Optional<String> find(String text) {
        return findInWords(text).or(() -> findInWords(normalize(text)));
    }

    public static void main(String[] args) {
        LeetWordFilter filter = new LeetWordFilter(List.of("mist", "doof", "bl0ed")); // harmlose Platzhalter

        expect(normalize("ich b i n da"), "ich bin da");
        expect(normalize("a b"), "a b");
        expect(normalize("m.1.s-t"), "mist");

        expect(filter.find("So ein Mist").orElse(null), "mist");
        expect(filter.find("so ein m1st").orElse(null), "mist");
        expect(filter.find("so ein m!st").orElse(null), "mist");
        expect(filter.find("M1st!").orElse(null), "mist");
        expect(filter.find("du bist d 0 0 f").orElse(null), "doof");
        expect(filter.find("total bl0ed").orElse(null), "bl0ed");
        expect(filter.find("Ich bin Optimist").orElse(null), null);
        expect(filter.find("Treffen um 15 Uhr!").orElse(null), null);

        boolean loaded = filter.loadCustomWords(() -> {
            throw new IllegalStateException("relation \"custom_words\" does not exist");
        });
        expect(String.valueOf(loaded), "false");
        expect(filter.find("mist").orElse(null), "mist"); // läuft weiter
        filter.loadCustomWords(() -> List.of("Quatsch "));
        expect(filter.find("so ein qu4t5ch").orElse(null), "quatsch");
        System.out.println("ok");
    }

    private static void expect(String actual, String expected) {
        if (!java.util.Objects.equals(actual, expected)) {
            throw new AssertionError("erwartet " + expected + ", bekommen " + actual);
        }
    }
}

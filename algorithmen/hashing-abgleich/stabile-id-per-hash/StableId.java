/*
 * Stabile ID aus normalisierten Feldern per SHA-256
 * Wozu:      Derselbe Datensatz kommt aus mehreren Quellen in leicht anderer Schreibweise (hier: dieselbe Stelle
 *            auf zwei Jobportalen). Die ID wird nicht vergeben, sondern aus dem Inhalt berechnet: gleiche Stelle
 *            = gleiche ID, egal woher. Speichern unter dieser ID entfernt Dubletten von selbst.
 * Ablauf:    1. Die Felder wählen, die den Datensatz fachlich ausmachen (hier Titel + Firma, NICHT die URL).
 *            2. Jedes Feld normalisieren: Unwichtiges entfernen (Gender-Marker, Rechtsform, Diakritika),
 *               Kleinschreibung, Interpunktion und Leerraum zu EINEM Leerzeichen.
 *            3. Die Felder mit eindeutigen Feldgrenzen serialisieren (JSON-Array) und mit SHA-256 hashen.
 *            4. Den Hex-Wert auf 16 Zeichen (64 Bit) kürzen.
 * Herkunft:  eigenes Projekt (privat): lib/hash.ts, test/hash.test.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (HexFormat; geprüft mit OpenJDK 21)
 * Starten:   java StableId.java
 * Geprüft:   ja, am 2026-11-15 mit java StableId.java; die IDs der Demo stimmen mit der TypeScript- und der
 *            Python-Fassung überein
 *
 * Fallstrick: Wer die Normalisierung später ändert, ändert die IDs. Schon gespeicherte Datensätze tragen dann
 * die alte ID. Dagegen hilft ein Test mit fest eingetragenen IDs (siehe Demo).
 */
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.Normalizer;
import java.util.HexFormat;
import java.util.Locale;
import java.util.regex.Pattern;

public class StableId {
    private static final int FLAGS = Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE;

    // Rechtsformen am Ende des Firmennamens. Die LÄNGSTE zuerst: sonst passt "kg" auf "GmbH & Co KG" und
    // "GmbH & Co" bleibt stehen.
    private static final Pattern LEGAL_FORM = Pattern.compile(
        "\\s*[,.]?\\s*\\b(gmbh\\s*(?:&|und)\\s*co\\s*kg|gesmbh|gmbh|mbh|co\\s*kg|ohg|ag|kg|og|e\\.?u\\.?)\\b\\.?\\s*$", FLAGS);

    // Gender-Marker im Stellentitel: "(m/w/d)", "w-m-d", "m/f/x" in jeder Reihenfolge.
    private static final Pattern GENDER_MARKER = Pattern.compile("\\(?\\b[mwfdx](?:[/-][mwfdx]){1,3}\\b\\)?", FLAGS);

    // Angehängte Gender-Endungen: "Entwickler:in", "Expert*in", "Kolleg_innen". Der Anker ist das Satzzeichen;
    // ein Wort, das nur auf "in" endet (Berlin, Marketing), bleibt unberührt.
    private static final Pattern GENDER_SUFFIX = Pattern.compile("(\\p{L})[:*_/]in(?:nen)?\\b", FLAGS);

    private static final Pattern COMBINING_MARKS = Pattern.compile("[\\u0300-\\u036f]");
    private static final Pattern NOT_LETTER_OR_DIGIT = Pattern.compile("[^\\p{L}\\p{N}]+");

    /** "RÜBIG" -> "RUBIG": NFD zerlegt Ü in U + Trema-Zeichen, die fliegen dann raus. ß hat keine Zerlegung. */
    private static String stripDiacritics(String s) {
        String decomposed = Normalizer.normalize(s.replace("ß", "ss"), Normalizer.Form.NFD);
        return COMBINING_MARKS.matcher(decomposed).replaceAll("");
    }

    /** Alles, was kein Buchstabe und keine Ziffer ist, wird zu EINEM Leerzeichen. */
    private static String collapse(String s) {
        // Locale.ROOT ist Pflicht: mit der Systemsprache Türkisch wird aus "I" ein "ı" ohne Punkt, und dieselbe
        // Eingabe bekäme auf einem anderen Rechner eine andere ID.
        return NOT_LETTER_OR_DIGIT.matcher(s.toLowerCase(Locale.ROOT)).replaceAll(" ").strip();
    }

    private static String normalizeTitle(String s) {
        // Reihenfolge zählt: die Gender-Regeln hängen an Satzzeichen und müssen VOR collapse() laufen.
        String withoutMarker = GENDER_MARKER.matcher(s).replaceAll(" ");
        return collapse(GENDER_SUFFIX.matcher(withoutMarker).replaceAll("$1"));
    }

    private static String normalizeCompany(String s) {
        return collapse(LEGAL_FORM.matcher(stripDiacritics(s)).replaceFirst(""));
    }

    static String stableId(String title, String company) {
        // Eindeutige Feldgrenzen statt "titel|firma": mit einem bloßen Trennzeichen ergäben ("a|b", "c") und
        // ("a", "b|c") denselben Text. Die Form ist ein JSON-Array wie im Original. Von Hand zusammensetzen ist
        // hier erlaubt, weil die normalisierten Felder nur Buchstaben, Ziffern und Leerzeichen enthalten, also
        // nichts, was JSON maskieren müsste. Für rohe Felder einen JSON-Serialisierer nehmen.
        String canonical = "[\"" + normalizeTitle(title) + "\",\"" + normalizeCompany(company) + "\"]";
        try {
            // UTF-8 ausdrücklich angeben: getBytes() ohne Argument nimmt die Voreinstellung der Plattform.
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(canonical.getBytes(StandardCharsets.UTF_8));
            // 16 Hex-Zeichen = 64 Bit: für Millionen Datensätze kollisionsfrei genug, aber kein Sicherheitsmerkmal.
            return HexFormat.of().formatHex(digest).substring(0, 16);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);   // SHA-256 muss jede Java-Laufzeit mitbringen
        }
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        String base = stableId("Junior Dev", "ACME");
        check(base.matches("[0-9a-f]{16}"), "Format");
        check(stableId(" junior   dev ", "acme").equals(base), "Leerraum, Groß/Klein");
        check(!stableId("a|b", "c").equals(stableId("a", "b|c")), "Trennzeichen im Inhalt kollidiert nicht");

        check(stableId("Dev", "RÜBIG GmbH & Co KG").equals(stableId("Dev", "Rubig")), "Rechtsform + Diakritika");
        check(stableId("Dev", "Straßenbau Huber AG").equals(stableId("Dev", "Strassenbau Huber")), "ß");

        String plain = stableId("Junior-Projektleiter Elektrotechnik", "ACME");
        check(stableId("Junior-Projektleiter Elektrotechnik (m/w/d)", "ACME").equals(plain), "(m/w/d)");
        check(stableId("Junior-Projektleiter Elektrotechnik w-m-d", "ACME").equals(plain), "w-m-d");
        check(stableId("Technical Support Engineer (m/w/d) – 1st Level", "ACME")
            .equals(stableId("Technical Support Engineer 1st Level", "ACME")), "Gedankenstrich");
        check(stableId("Entwickler:in Backend", "ACME").equals(stableId("Entwickler Backend", "ACME")), ":in");
        check(!stableId("Marketing in Berlin", "ACME").equals(stableId("Marketg Berl", "ACME")), "'in' bleibt");
        check(!stableId("Dev", "").equals(stableId("Dev", "ACME")), "leere Firma ist ein eigener Schlüssel");

        // Festgeschriebene IDs: schlägt das fehl, wurde die Normalisierung geändert.
        String second = stableId("Softwareentwickler:in (m/w/d) – Köln", "Müller & Söhne GmbH");
        check(base.equals("dc6e706d7b4355ff"), base);
        check(second.equals("9e935a4f38dcafcb"), second);
        System.out.println("ok " + base + " " + second);
    }
}

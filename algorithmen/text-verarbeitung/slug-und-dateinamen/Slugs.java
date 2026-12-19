/*
 * Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten) (Java-Fassung)
 *
 * Wozu:      Aus beliebigem Text einen Namen machen, der in Dateinamen und URL-Pfaden gefahrlos ist:
 *            nur a-z, 0-9 und Bindestrich.
 * Ablauf:    1. Gemeinsame Normalisierung: klein schreiben, Umlaute ausschreiben (ä -> ae), übrige
 *               Akzente abwerfen (é -> e), jede Folge anderer Zeichen zu EINEM "-", Ränder säubern.
 *            2. fileSlug: zusätzlich auf 40 Zeichen kürzen und hängende "-" entfernen.
 *            3. searchSlug: dieselbe Normalisierung OHNE Kürzung (URL-Pfade, Suchbegriffe).
 * Herkunft:  eigenes Projekt (privat): lib/slugify.ts (TypeScript-Original); eigenes Projekt (privat): web/api/_mail.js (ordner)
 * Braucht:   nichts (geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out Slugs.java && java -cp /tmp/out Slugs
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

public class Slugs {

    static final int MAX_FILE_SLUG = 40;

    // Einmal übersetzen; String.replaceAll würde die Muster bei jedem Aufruf neu bauen.
    private static final Pattern MARKS = Pattern.compile("\\p{M}+");
    private static final Pattern NOT_ALNUM = Pattern.compile("[^a-z0-9]+");
    private static final Pattern EDGE_DASHES = Pattern.compile("^-+|-+$");
    private static final Pattern TRAILING_DASHES = Pattern.compile("-+$");

    private static String normalize(String text) {
        // Locale.ROOT: mit türkischer Systemsprache würde aus "I" sonst "ı" und fiele unten heraus.
        String s = text.toLowerCase(Locale.ROOT)
                // Umlaute VOR der Akzent-Entfernung, sonst würde aus "ä" ein "a" statt "ae".
                .replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss");
        // NFD zerlegt "é" in "e" + Akzentzeichen; \p{M} wirft die Akzentzeichen weg.
        s = MARKS.matcher(Normalizer.normalize(s, Normalizer.Form.NFD)).replaceAll("");
        // Positivliste: alles außer a-z0-9 wird zu "-" ("/", "..", Leerzeichen, Steuerzeichen).
        s = NOT_ALNUM.matcher(s).replaceAll("-");
        return EDGE_DASHES.matcher(s).replaceAll("");
    }

    /** Für Dateinamen: gekürzt. Kann leer sein ("???"), der Aufrufer braucht dann einen Ersatzwert. */
    static String fileSlug(String text) {
        String slug = normalize(text);
        if (slug.length() <= MAX_FILE_SLUG) return slug;
        // Nach dem Schnitt kann wieder ein "-" am Ende stehen (Schnitt an der Wortgrenze).
        return TRAILING_DASHES.matcher(slug.substring(0, MAX_FILE_SLUG)).replaceAll("");
    }

    /** Für URL-Pfade und Suchbegriffe: NICHT kürzen, sonst ändert sich still der Suchbegriff. */
    static String searchSlug(String text) {
        return normalize(text);
    }

    public static void main(String[] args) {
        expect(searchSlug("Tante Bär"), "tante-baer");
        expect(searchSlug("  Größe & Maß: Übersicht!  "), "groesse-mass-uebersicht");
        expect(searchSlug("Café Crème"), "cafe-creme");
        expect(searchSlug("../../etc/passwd"), "etc-passwd");
        expect(searchSlug("???"), "");

        String longTitle = "Junior Fullstack JavaScript TypeScript Entwickler";
        expect(searchSlug(longTitle), "junior-fullstack-javascript-typescript-entwickler");
        expect(fileSlug(longTitle), "junior-fullstack-javascript-typescript-e");
        expect(fileSlug("a".repeat(39) + " bcd"), "a".repeat(39)); // Schnitt fällt auf den Bindestrich
        System.out.println("ok");
    }

    private static void expect(String actual, String expected) {
        if (!actual.equals(expected)) throw new AssertionError("erwartet " + expected + ", bekommen " + actual);
    }
}

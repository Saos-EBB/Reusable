/*
 * HTML in lesbaren Text wandeln (Reihenfolge der Schritte zählt) (Java-Fassung)
 *
 * Wozu:      Aus gescraptem HTML wird schlichter Text mit etwas Struktur (Überschriften als "## ",
 *            Listenpunkte als "- "), z. B. als Eingabe für Regex-Filter oder ein LLM.
 *            Nur Regex, kein Parser: reicht für Fließtext, ist aber KEIN Sicherheits-Sanitizer.
 * Ablauf:    1. HTML-Kommentare, dann <script>/<style> samt Inhalt entfernen (auch </script > und ein offenes <script>).
 *            2. Öffnende Struktur-Tags in Textmarker übersetzen (h1-h6, li, br/p/div/ul/ol).
 *            3. Alle übrigen Tags entfernen, auch am Stringende abgeschnittene ("</ul").
 *            4. Entities GENAU EINMAL dekodieren, und erst jetzt.
 *            5. Zeilen trimmen, drei und mehr Zeilenumbrüche auf zwei kürzen, Gesamttext trimmen.
 * Herkunft:  eigenes Projekt (privat): lib/normalize-description.ts (TypeScript-Original)
 * Braucht:   nichts (JDK 11+ wegen strip(); geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out HtmlToText.java && java -cp /tmp/out HtmlToText
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

public class HtmlToText {

    // Pattern einmal übersetzen (static final). String.replaceAll(regex, ...) übersetzt bei jedem Aufruf neu.
    private static final int CI = Pattern.CASE_INSENSITIVE;
    // \1 = derselbe Tagname wie beim Öffnen; [\s\S]*? nicht gierig, sonst verschwindet alles
    // zwischen dem ersten <script> und dem letzten </script>.
    private static final Pattern SCRIPT_STYLE = Pattern.compile("<(script|style)\\b[^>]*>[\\s\\S]*?(?:</\\1\\s*>|\\z)", CI);
    // Kommentare zuerst (samt Inhalt, auch ein offener bis zum Ende): ANY_TAG verlangt nach "<" einen Buchstaben.
    private static final Pattern COMMENT = Pattern.compile("<!--[\\s\\S]*?(?:-->|\\z)");
    // (?:\s[^<>]*)? erlaubt Attribute, ohne dass <li> auch <link> trifft.
    private static final Pattern HEADING = Pattern.compile("<h[1-6](?:\\s[^<>]*)?\\s*/?>", CI);
    private static final Pattern LIST_ITEM = Pattern.compile("<li(?:\\s[^<>]*)?\\s*/?>", CI);
    private static final Pattern BLOCK_BREAK = Pattern.compile("<(?:br|p|div|ul|ol)(?:\\s[^<>]*)?\\s*/?>", CI);
    // ">" optional: ein abgeschnittenes "</ul" am Ende fällt mit weg. "3 < 5" bleibt unberührt.
    private static final Pattern ANY_TAG = Pattern.compile("</?[a-zA-Z][^<>]*>?");
    private static final Pattern ENTITY = Pattern.compile("&(#x?[0-9a-f]+|[a-z]+);", CI);
    private static final Pattern MANY_NEWLINES = Pattern.compile("\\n{3,}");

    private static final Map<String, String> NAMED_ENTITIES = Map.of(
            "amp", "&", "lt", "<", "gt", ">", "quot", "\"", "apos", "'", "nbsp", " ",
            "ndash", "–", "mdash", "—", "hellip", "…");

    /** EIN Durchlauf: die Ausgabe wird nicht erneut durchsucht, "&amp;amp;" wird zu "&amp;". */
    static String decodeEntitiesOnce(String text) {
        // Matcher.replaceAll(Function) gibt es ab Java 9. quoteReplacement ist Pflicht: im Ersatztext
        // haben "$" und "\" Sonderbedeutung, ein dekodiertes "$" würde sonst eine Ausnahme auslösen.
        return ENTITY.matcher(text).replaceAll(m -> Matcher.quoteReplacement(decodeEntity(m.group(), m.group(1))));
    }

    private static String decodeEntity(String whole, String code) {
        if (code.startsWith("#")) {
            boolean hex = code.length() > 1 && Character.toLowerCase(code.charAt(1)) == 'x';
            try {
                int num = Integer.parseInt(code.substring(hex ? 2 : 1), hex ? 16 : 10);
                // Character.toString(int) wirft bei ungültigem Codepoint; solche Angaben bleiben stehen.
                return num > 0 && Character.isValidCodePoint(num) ? Character.toString(num) : whole;
            } catch (NumberFormatException e) { // "&#x;" oder Zahl größer als int
                return whole;
            }
        }
        return NAMED_ENTITIES.getOrDefault(code.toLowerCase(Locale.ROOT), whole);
    }

    static String htmlToText(String html) {
        String text = SCRIPT_STYLE.matcher(COMMENT.matcher(html).replaceAll("")).replaceAll("");

        // Nur öffnende Tags übersetzen; die schließenden fallen im nächsten Schritt weg.
        text = HEADING.matcher(text).replaceAll("\n\n## ");
        text = LIST_ITEM.matcher(text).replaceAll("\n- ");
        text = BLOCK_BREAK.matcher(text).replaceAll("\n");

        text = ANY_TAG.matcher(text).replaceAll("");

        // Erst NACH dem Tag-Entfernen dekodieren, sonst wird aus dem als Text gemeinten
        // "&lt;script&gt;" wieder Markup.
        text = decodeEntitiesOnce(text);

        // split("\n", -1): ohne -1 wirft Java leere Zeilen am Ende weg. strip() kennt Unicode-Leerraum, trim() nicht.
        text = Arrays.stream(text.split("\n", -1)).map(String::strip).collect(Collectors.joining("\n"));
        text = MANY_NEWLINES.matcher(text).replaceAll("\n\n");
        return text.strip();
    }

    public static void main(String[] args) {
        expect("<h2>Titel</h2><ul><li>Erstens</li><li class=\"x\">Zweitens</li></ul>", "## Titel\n\n- Erstens\n- Zweitens");
        expect("<div>Text<script>alert(1)</script><style>.x{color:red}</style><p>Mehr Text</p></div>", "Text\nMehr Text");
        expect("<ul><li>Punkt</li></ul", "- Punkt");
        expect("<p>a</p><!-- versteckt: geheim -->b", "ab");
        expect("a<!-- nie geschlossen <b>x</b>", "a");
        expect("<script>x()</script >Text<script>unclosed()", "Text");
        expect("Spring &amp; Kotlin", "Spring & Kotlin");
        expect("Spring &amp;amp; Kotlin", "Spring &amp; Kotlin");
        expect("Tippe &lt;b&gt; f&uuml;r fett", "Tippe <b> f&uuml;r fett");
        expect("&#8211; &#x2013; &#x110000; &#36;1", "– – &#x110000; $1");
        expect("A\n\n\n\n\nB   \n3 < 5", "A\n\nB\n3 < 5");
        expect("", "");
        expect("Schon sauberer Text\n\nmit Absatz.", "Schon sauberer Text\n\nmit Absatz.");
        System.out.println("ok");
    }

    private static void expect(String html, String expected) {
        String actual = htmlToText(html);
        if (!actual.equals(expected)) {
            throw new AssertionError("erwartet [" + expected + "], bekommen [" + actual + "]");
        }
    }
}

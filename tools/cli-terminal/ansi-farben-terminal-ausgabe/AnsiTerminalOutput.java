/*
Farbige Terminal-Ausgabe mit ANSI-Codes, Rahmen und Tabellen

Wozu:      Konsolenprogramme (Spielbrett, Statuskasten, Fehlermeldung) lesbarer machen, ohne Bibliothek:
           Farben sind nur besondere Zeichenfolgen im Text, Rahmen sind Unicode-Linienzeichen.
Ablauf:    1. Farbcodes als Konstanten; `paint(text, farbe)` hängt IMMER ein RESET an.
           2. Zuordnung Zahl -> Farbe per switch (z. B. Spielsteine 1-6).
           3. Sichtbare Länge = Text ohne ANSI-Codes. Damit auffüllen (`padRight`), nicht mit %-10s.
           4. Rahmen: Breite aus der längsten sichtbaren Zeile berechnen, dann oben/Zeilen/unten ausgeben.
           5. Tabelle/Spielbrett: jede Zelle erst einfärben, dann auf feste sichtbare Breite bringen.
           6. Farben abschalten, wenn die Ausgabe kein Terminal ist oder NO_COLOR gesetzt ist.
Herkunft:  eigenes Projekt (privat): src/UI/Art.java (Textblöcke, color-switch); eigenes Projekt (privat): MasterMind/MasterMind.java (print, color,
           Farbkonstanten); eigenes Projekt (privat): calc/calc/CalculatorApp.java (printResult)
Braucht:   Java 17 (Textblöcke ab 15, switch-Ausdruck ab 14); geprüft mit dem javac/java der Prüfumgebung
Starten:   java AnsiTerminalOutput.java
Geprüft:   ja, am 2026-11-16 mit `java AnsiTerminalOutput.java` (Demo mit Prüfungen; in einer Pipe, also der Zweig
           ohne Farben, und mit FORCE_COLOR=1 der Zweig mit Farben)

Fallstricke:
- Nach jeder Farbe RESET, sonst bleibt alles Folgende gefärbt – auch der Prompt der Shell nach Programmende.
- Farbcodes sind Zeichen im String. `String.format("%-6s", RED + "ab" + RESET)` zählt sie mit (11 statt 2 Zeichen)
  und füllt deshalb NICHT auf: die Spalten verrutschen. Erst auf sichtbare Breite auffüllen, dann färben,
  oder wie hier die sichtbare Länge selbst berechnen.
- Die Originale bauten den Rahmen aus `text.length()` des ungefärbten Textes: funktioniert, solange man die Farbe
  erst danach anhängt. Sicherer ist eine Funktion, die die Codes herausrechnet.
- "Bildschirm löschen" per "\n".repeat(40) schiebt nur weg. Richtig: ESC[2J (löschen) + ESC[H (Cursor oben links).
- Rahmenzeichen brauchen UTF-8 auf der Ausgabe; Java richtet sich nach der Umgebung, siehe erste Zeile von main().
- Breite Zeichen (Emoji, CJK) belegen zwei Spalten, zählen aber als ein Zeichen; hier nicht behandelt.
*/
import java.util.List;
import java.util.regex.Pattern;

public class AnsiTerminalOutput {

    // ESC [ <Zahlen> m  = "Select Graphic Rendition". \u001B ist das ESC-Zeichen.
    static final String RESET = "\u001B[0m";
    static final String BOLD = "\u001B[1m";
    static final String RED = "\u001B[31m";
    static final String GREEN = "\u001B[32m";
    static final String YELLOW = "\u001B[33m";
    static final String BLUE = "\u001B[34m";
    static final String PURPLE = "\u001B[35m";
    static final String CYAN = "\u001B[36m";
    static final String CLEAR_SCREEN = "\u001B[2J\u001B[H";

    // Mehrzeilige Grafik als Textblock: Einrückung richtet sich nach dem schließenden """.
    static final String BANNER = """
            ╔═╗╔═╗╔╦╗╔═╗
            ║ ╦╠═╣║║║║╣
            ╚═╝╩ ╩╩ ╩╚═╝
            """;

    private static final Pattern ANSI = Pattern.compile("\u001B\\[[0-9;]*m");

    // Farben nur, wenn ein Mensch am Terminal sitzt. In einer Datei oder Pipe wären die Codes Datenmüll.
    // NO_COLOR ist eine verbreitete Konvention (no-color.org).
    static boolean colorEnabled = System.getenv("FORCE_COLOR") != null
            || (System.console() != null && System.getenv("NO_COLOR") == null);

    /** 24-Bit-Farbe für die Schrift: ESC[38;2;R;G;Bm (48 statt 38 = Hintergrund). */
    static String rgb(int r, int g, int b) {
        return "\u001B[38;2;" + r + ";" + g + ";" + b + "m";
    }

    /** Einzige Stelle, die Farbe anhängt – und damit die einzige, die RESET vergessen könnte. */
    static String paint(String text, String color) {
        return colorEnabled ? color + text + RESET : text;
    }

    /** Zahl -> Farbe, z. B. für Spielsteine. switch als Ausdruck: kein break, kein Durchfallen. */
    static String colorOf(int n) {
        return switch (n) {
            case 1 -> RED;
            case 2 -> YELLOW;
            case 3 -> GREEN;
            case 4 -> BLUE;
            case 5 -> PURPLE;
            case 6 -> CYAN;
            default -> RESET;
        };
    }

    static int visibleLength(String text) {
        String plain = ANSI.matcher(text).replaceAll("");
        return plain.codePointCount(0, plain.length()); // length() zählt manche Zeichen (Emoji) doppelt
    }

    static String padRight(String text, int width) {
        return text + " ".repeat(Math.max(0, width - visibleLength(text)));
    }

    /** Rahmen um beliebig viele (auch gefärbte) Zeilen. Gibt Zeilen zurück statt zu drucken: testbar. */
    static List<String> box(List<String> lines) {
        int inner = lines.stream().mapToInt(AnsiTerminalOutput::visibleLength).max().orElse(0) + 2;
        var out = new java.util.ArrayList<String>();
        out.add("┌" + "─".repeat(inner) + "┐");
        for (String line : lines) out.add("│ " + padRight(line, inner - 2) + " │");
        out.add("└" + "─".repeat(inner) + "┘");
        return out;
    }

    /** Eine Brettzeile: jede Zelle 3 breit, Stein in seiner Farbe, 0 = leer. */
    static String boardRow(int[] cells, String note) {
        var sb = new StringBuilder("|");
        for (int c : cells) {
            String stone = c == 0 ? " " : paint(String.valueOf(c), colorOf(c));
            sb.append(' ').append(stone).append(" |");
        }
        return sb.append(' ').append(padRight(note, 6)).append('|').toString();
    }

    public static void main(String[] args) {
        // Ohne das druckt Java die Linienzeichen als "?", wenn die Umgebung kein UTF-8 meldet (LANG=C, Docker, CI).
        System.setOut(new java.io.PrintStream(System.out, true, java.nio.charset.StandardCharsets.UTF_8));
        System.out.print(paint(BANNER, rgb(205, 87, 255)));

        String separator = "+---+---+---+---+-------+";
        int[][] board = { { 1, 2, 3, 4 }, { 6, 5, 0, 0 } };
        String[] notes = { paint("WON!", GREEN), "##+" };
        for (int i = 0; i < board.length; i++) {
            System.out.println(separator);
            System.out.println(boardRow(board[i], notes[i]));
        }
        System.out.println(separator);

        List<String> framed = box(List.of("Ergebnis: " + paint("42.00", BOLD + GREEN), paint("Fehler: keine", RED)));
        framed.forEach(System.out::println);

        // ---- Prüfungen ----
        boolean saved = colorEnabled;
        colorEnabled = true;
        String red = paint("ab", RED);
        check(red.equals("\u001B[31mab\u001B[0m"), "paint hängt RESET an");
        check(red.length() == 11 && visibleLength(red) == 2, "Codes zählen in length(), nicht in visibleLength()");
        check(String.format("%-6s", red).length() == 11, "printf-Breite füllt gefärbten Text nicht auf");
        check(visibleLength(padRight(red, 6)) == 6, "padRight füllt auf sichtbare Breite");
        check(visibleLength(boardRow(board[0], paint("WON!", GREEN))) == separator.length(), "Brettzeile passt zur Trennlinie");
        List<String> b = box(List.of(paint("kurz", RED), "eine längere Zeile"));
        check(b.stream().mapToInt(AnsiTerminalOutput::visibleLength).distinct().count() == 1, "alle Rahmenzeilen gleich breit");
        check(rgb(1, 2, 3).equals("\u001B[38;2;1;2;3m"), "24-Bit-Code");
        colorEnabled = false;
        check(paint("ab", RED).equals("ab"), "ohne Terminal keine Codes");
        colorEnabled = saved;
        System.out.println("Demo ok");
    }

    static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }
}

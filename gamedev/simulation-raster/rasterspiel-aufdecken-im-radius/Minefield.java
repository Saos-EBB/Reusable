/*
 * Rasterspiel mit Feldcodes und Aufdecken im Umkreis
 *
 * Wozu:      Gerüst für Rasterspiele im Terminal (Minesweeper, Schiffe versenken, Brettspiele): ein 2D-Feld aus
 *            Zustandscodes, Eingaben wie "B7" prüfen und in Indizes umrechnen, einen Umkreis um ein Feld bearbeiten,
 *            ohne über den Rand zu greifen, und das Spielende über Zähler bestimmen.
 * Ablauf:    1. Feld füllen: jeder Wert ist ein Code (Mine, sicher mit Radius 0/1/2, aufgedeckt, aufgedeckte Mine).
 *            2. Eingabe lesen, auf Form und Grenzen prüfen, in (Zeile, Spalte) umrechnen.
 *            3. Der Code des gewählten Feldes bestimmt den Radius: 1×1, 3×3 oder 5×5 wird aufgedeckt. Mine = verloren.
 *            4. Im Umkreis jedes Feld innerhalb der Grenzen umsetzen und dabei zwei Zähler führen.
 *            5. Gewonnen, wenn alle sicheren Felder aufgedeckt oder alle Minen im Umkreis sichtbar geworden sind.
 *            Bewusst anders als echtes Minesweeper: keine Nachbarzahlen, kein rekursives Aufdecken.
 * Herkunft:  eigenes Projekt (privat): MineSweaper/MinesweaperV2.java
 *            Berichtigt gegenüber dem Original: Spaltengrenze gegen die Spaltenzahl statt gegen die Zeilenzahl
 *            (fiel beim quadratischen Feld nicht auf); eine schon aufgedeckte Mine zählt als "schon aufgedeckt".
 * Braucht:   nichts (JDK 17+).
 * Starten:   java Minefield.java          (Prüfungen an einem festen Feld)
 *            java Minefield.java play     (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit java Minefield.java (Demo mit Prüfungen) und einem Lauf mit "play" und eingespielten Eingaben
 */

import java.util.HashSet;
import java.util.Random;
import java.util.Scanner;
import java.util.Set;

public class Minefield {

    // Feldzustände mit Namen statt nackter Zahlen: `cell == Cell.MINE` liest sich, `map[x][y] == 0` nicht.
    enum Cell { MINE, SAFE_SMALL, SAFE_MEDIUM, SAFE_LARGE, REVEALED, REVEALED_MINE }

    enum Outcome { CONTINUE, ALREADY_REVEALED, EXPLODED, WON }

    record Position(int row, int col) {}

    private final Cell[][] cells;
    private final int rows, cols;
    private int hiddenMines = 0;     // Minen, die noch nicht sichtbar sind
    private int safeTotal = 0;       // sichere Felder insgesamt
    private int revealed = 0;        // davon aufgedeckt

    Minefield(Cell[][] cells) {
        this.cells = cells;
        this.rows = cells.length;
        this.cols = cells[0].length;
        for (Cell[] row : cells)
            for (Cell c : row) { if (c == Cell.MINE) hiddenMines++; else safeTotal++; }
    }

    /** Festes Feld aus Ziffern '0'..'3' je Zelle (0 = Mine), für Tests. */
    static Minefield parse(String... lines) {
        Cell[][] cells = new Cell[lines.length][lines[0].length()];
        for (int r = 0; r < lines.length; r++)
            for (int c = 0; c < lines[r].length(); c++) cells[r][c] = Cell.values()[lines[r].charAt(c) - '0'];
        return new Minefield(cells);
    }

    static Minefield random(int rows, int cols, Random random) {
        Cell[][] cells = new Cell[rows][cols];
        for (Cell[] row : cells)
            for (int c = 0; c < cols; c++) row[c] = Cell.values()[random.nextInt(4)];   // 0..3: ein Viertel Minen
        return new Minefield(cells);
    }

    /**
     * "B7" -> Zeile 1, Spalte 7. null bei falscher Form oder außerhalb des Feldes.
     * Zeichen sind Zahlen: 'B' - 'A' == 1 und '7' - '0' == 7. Die Grenzen danach prüfen, nicht per festem Muster
     * [A-J][0-9]: sonst passt die Prüfung nicht mehr, sobald das Feld eine andere Größe hat.
     */
    Position parsePosition(String input) {
        String s = input.trim().toUpperCase();
        if (s.length() != 2) return null;            // eine Ziffer: reicht für bis zu 10 Spalten
        int row = s.charAt(0) - 'A', col = s.charAt(1) - '0';
        return row >= 0 && row < rows && col >= 0 && col < cols ? new Position(row, col) : null;
    }

    Outcome pick(Position p) {
        boolean exploded = false;
        // switch als Ausdruck: der Compiler verlangt, dass jeder Enum-Wert behandelt ist. Ein Zweig mit
        // Nebenwirkung braucht einen Block und gibt seinen Wert mit `yield` zurück.
        int radius = switch (cells[p.row()][p.col()]) {
            case SAFE_SMALL -> 0;
            case SAFE_MEDIUM -> 1;
            case SAFE_LARGE -> 2;
            case MINE -> { exploded = true; yield 0; }
            case REVEALED, REVEALED_MINE -> -1;
        };
        if (exploded) return Outcome.EXPLODED;
        if (radius < 0) return Outcome.ALREADY_REVEALED;

        // Umkreis: jede Schleife prüft ihre EIGENE Grenze (Zeilen gegen rows, Spalten gegen cols).
        for (int dr = -radius; dr <= radius; dr++) {
            int r = p.row() + dr;
            if (r < 0 || r >= rows) continue;
            for (int dc = -radius; dc <= radius; dc++) {
                int c = p.col() + dc;
                if (c < 0 || c >= cols) continue;
                switch (cells[r][c]) {
                    case MINE -> { cells[r][c] = Cell.REVEALED_MINE; hiddenMines--; }
                    case SAFE_SMALL, SAFE_MEDIUM, SAFE_LARGE -> { cells[r][c] = Cell.REVEALED; revealed++; }
                    default -> { }                    // schon aufgedeckt: nicht doppelt zählen
                }
            }
        }
        return revealed == safeTotal || hiddenMines == 0 ? Outcome.WON : Outcome.CONTINUE;
    }

    int revealed() { return revealed; }
    int safeTotal() { return safeTotal; }
    int hiddenMines() { return hiddenMines; }

    String render() {
        StringBuilder sb = new StringBuilder("  ");
        for (int c = 0; c < cols; c++) sb.append(' ').append(c).append(' ');
        sb.append('\n');
        for (int r = 0; r < rows; r++) {
            sb.append((char) ('A' + r)).append(' ');
            for (Cell cell : cells[r]) sb.append(cell == Cell.REVEALED ? "[ ]" : cell == Cell.REVEALED_MINE ? "[*]" : "[?]");
            sb.append('\n');
        }
        return sb.toString();
    }

    // ------------------------------------------------------------ Spiel im Terminal
    static void play() {
        Minefield field = random(10, 10, new Random());
        Set<String> tried = new HashSet<>();          // Set statt Liste: contains() ohne Durchsuchen
        try (Scanner scanner = new Scanner(System.in)) {
            while (true) {
                System.out.print(field.render() + "Feld (z. B. B7)? ");
                if (!scanner.hasNext()) return;       // Eingabe zu Ende (Strg+D): sauber aufhören statt Exception
                String input = scanner.next().toUpperCase();
                Position p = field.parsePosition(input);
                if (p == null || !tried.add(input)) { System.out.println("Ungültig oder schon versucht."); continue; }
                switch (field.pick(p)) {
                    case EXPLODED -> { System.out.println("Mine. Verloren."); return; }
                    case WON -> { System.out.println(field.render() + "Gewonnen!"); return; }
                    case ALREADY_REVEALED -> System.out.println("Schon aufgedeckt.");
                    case CONTINUE -> System.out.printf("%d/%d aufgedeckt, noch %d Minen verborgen.%n",
                            field.revealed(), field.safeTotal(), field.hiddenMines());
                }
            }
        }
    }

    // ------------------------------------------------------------ Demo
    private static void require(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);      // eigenes require: `assert` ist ohne -ea abgeschaltet
    }

    public static void main(String[] args) {
        if (args.length > 0 && args[0].equals("play")) { play(); return; }

        // 4 Zeilen × 6 Spalten, absichtlich nicht quadratisch. Minen (0) auf B1 und D0.
        Minefield f = parse("113111",
                            "101111",
                            "111112",
                            "011111");
        require(f.safeTotal() == 22 && f.hiddenMines() == 2, "Zähler nach dem Aufbau");

        require(new Position(1, 3).equals(f.parsePosition(" b3 ")), "Kleinbuchstaben und Leerraum");
        for (String bad : new String[] { "E0", "A6", "A", "A10", "7B", "" })
            require(f.parsePosition(bad) == null, "ungültig: " + bad);

        require(f.pick(f.parsePosition("A0")) == Outcome.CONTINUE && f.revealed() == 1, "Radius 0 deckt ein Feld auf");
        require(f.pick(f.parsePosition("A0")) == Outcome.ALREADY_REVEALED, "zweimal dasselbe Feld");

        // C5 hat Radius 1 und liegt am rechten Rand: Zeilen B-D, Spalten 4-5 = 6 Felder.
        // Mit der Spaltengrenze gegen die Zeilenzahl (4) wären die Spalten 4 und 5 nie aufgedeckt worden.
        require(f.pick(f.parsePosition("C5")) == Outcome.CONTINUE && f.revealed() == 7, "Umkreis am rechten Rand");

        // A2 hat Radius 2 am oberen Rand: Zeilen A-C, Spalten 0-4 = 15 Felder, davon 1 Mine und 3 schon aufgedeckt.
        require(f.pick(f.parsePosition("A2")) == Outcome.CONTINUE, "Umkreis am oberen Rand");
        require(f.revealed() == 18 && f.hiddenMines() == 1, "nichts doppelt gezählt: " + f.revealed());
        require(f.pick(f.parsePosition("B1")) == Outcome.ALREADY_REVEALED, "sichtbare Mine ist kein neuer Zug");
        require(f.pick(f.parsePosition("D0")) == Outcome.EXPLODED, "verborgene Mine");

        // Ein Zug deckt alles auf: gewonnen.
        require(parse("31", "11").pick(new Position(0, 0)) == Outcome.WON, "alle sicheren Felder aufgedeckt");
        // Die einzige Mine wird im Umkreis sichtbar: auch gewonnen, obwohl noch Felder zu sind.
        require(parse("2011", "1111").pick(new Position(0, 0)) == Outcome.WON, "alle Minen sichtbar");

        System.out.print(f.render());
        System.out.println("demo ok: Eingabeprüfung, Umkreis an den Rändern, Zähler und Spielende geprüft");
    }
}

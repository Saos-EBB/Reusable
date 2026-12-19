/*
 * MasterMind: schwarze und weiße Stifte korrekt zählen
 *
 * Wozu:      Einen Tipp gegen den Geheimcode bewerten: schwarz = richtige Zahl an richtiger Stelle,
 *            weiß = richtige Zahl an falscher Stelle. Knifflig sind doppelte Zahlen: jede Stelle
 *            des Codes darf nur einen Stift auslösen. Naives Zählen ("kommt die Zahl irgendwo im
 *            Code vor?") vergibt zu viele weiße Stifte.
 * Ablauf:    1. Auf Kopien von Tipp und Code arbeiten.
 *            2. Durchgang 1: alle exakten Treffer zählen und in beiden Kopien als verbraucht markieren.
 *            3. Durchgang 2: für jede übrige Tipp-Stelle die erste noch freie Code-Stelle mit
 *               derselben Zahl suchen, weiß zählen, Code-Stelle markieren, Suche abbrechen.
 * Herkunft:  eigenes Projekt (privat): MasterMind/MasterMind.java (evaluate), Beschreibung MasterMind/README_MasterMind.md
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java MastermindScore.java
 * Geprüft:   ja, am 2026-11-15 mit java MastermindScore.java
 */
import java.util.Arrays;

public class MastermindScore {

    record Pins(int black, int white) { }

    // Markierungen für "verbraucht". Beide liegen außerhalb des Wertebereichs 1-6 und sind
    // VERSCHIEDEN: wären sie gleich, würde in Durchgang 2 eine markierte Tipp-Stelle auf eine
    // markierte Code-Stelle passen und einen weißen Stift zu viel ergeben.
    private static final int USED_IN_GUESS = 0;
    private static final int USED_IN_SECRET = 7;

    static Pins evaluate(int[] guess, int[] secret) {
        if (guess.length != secret.length) throw new IllegalArgumentException("Tipp und Code müssen gleich lang sein");
        // Kopien, weil unten markiert wird. Arrays werden als Referenz übergeben; ohne Kopie
        // wäre nach dem ersten Aufruf der Geheimcode des Aufrufers zerstört.
        int[] g = Arrays.copyOf(guess, guess.length);
        int[] s = Arrays.copyOf(secret, secret.length);
        int black = 0, white = 0;

        // Durchgang 1 muss vollständig durchlaufen, bevor weiß gezählt wird. Sonst könnte eine
        // Tipp-Stelle eine Code-Stelle als "weiß" verbrauchen, die weiter hinten ein exakter
        // Treffer gewesen wäre.
        for (int i = 0; i < g.length; i++) {
            if (g[i] == s[i]) {
                black++;
                g[i] = USED_IN_GUESS;
                s[i] = USED_IN_SECRET;
            }
        }

        for (int i = 0; i < g.length; i++) {
            if (g[i] == USED_IN_GUESS) continue;
            for (int j = 0; j < s.length; j++) {
                if (g[i] == s[j]) {
                    white++;
                    s[j] = USED_IN_SECRET;
                    break; // eine Tipp-Stelle löst höchstens einen Stift aus
                }
            }
        }
        return new Pins(black, white);
    }

    /** Eingabe wie "1234" prüfen und in Zahlen umwandeln; null bei ungültiger Eingabe. */
    static int[] parseCode(String input) {
        if (!input.matches("[1-6]{4}")) return null;
        // charAt liefert das Zeichen; "- '0'" macht aus dem Zeichencode ('3' = 51) den Wert 3.
        return input.chars().map(c -> c - '0').toArray();
    }

    // ---- Demo ----
    static void check(String guess, String secret, int black, int white) {
        Pins pins = evaluate(parseCode(guess), parseCode(secret));
        if (!pins.equals(new Pins(black, white))) {
            throw new AssertionError(guess + " gegen " + secret + ": " + pins);
        }
    }

    public static void main(String[] args) {
        check("1234", "1234", 4, 0);
        check("4321", "1234", 0, 4);
        check("5555", "1234", 0, 0);
        // Die Doppel-Falle: der Code enthält nur EINE 1, also nur ein Stift (der schwarze).
        check("1111", "1234", 1, 0);
        // Tipp 1 2 1 1 gegen 1 1 2 2: Stelle 1 schwarz; die 2 und eine der übrigen Einsen weiß.
        check("1211", "1122", 1, 2);
        check("1166", "6611", 0, 4);
        // Die erste 2 darf die 2 im Code nicht als weiß verbrauchen: sie gehört dem exakten Treffer dahinter.
        check("2255", "1234", 1, 0);

        int[] secret = {1, 1, 2, 2};
        evaluate(new int[] {1, 2, 1, 1}, secret);
        if (!Arrays.equals(secret, new int[] {1, 1, 2, 2})) throw new AssertionError("Code wurde verändert");
        if (parseCode("1237") != null || parseCode("123") != null) throw new AssertionError("Eingabeprüfung");
        System.out.println("ok");
    }
}

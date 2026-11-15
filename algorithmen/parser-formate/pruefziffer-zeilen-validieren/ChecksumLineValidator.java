/*
 * Datensätze aus Textdatei lesen und per Prüfziffer aussortieren
 *
 * Wozu:      Eine Datei enthält pro Zeile einen Datensatz, dessen letzte Stelle eine Prüfziffer
 *            ist. Beschädigte oder vertippte Zeilen sollen erkannt und getrennt gesammelt werden,
 *            bevor mit den gültigen gerechnet wird.
 *            Format hier: Seriennummer;z1;z2;z3;z4;z5;z6;Prüfziffer   (Lottoschein mit 6 Zahlen)
 * Ablauf:    1. Datei zeilenweise lesen (Datei wird sicher wieder geschlossen).
 *            2. Je Zeile die Prüfsumme über alles vor der letzten Stelle bilden und vergleichen.
 *            3. Gültige Zeilen in Objekte umwandeln, ungültige mit Seriennummer merken.
 *            4. Gültige auswerten (hier: Anzahl Scheine mit 3, 4, 5, 6 Richtigen).
 * Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (transferTxtToArray, validate, getTip, getSerialnumber)
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java ChecksumLineValidator.java
 * Geprüft:   ja, am 2026-11-15 mit java ChecksumLineValidator.java
 */
import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class ChecksumLineValidator {

    record Ticket(String serial, int[] numbers) { }

    record ReadResult(List<Ticket> valid, List<String> invalidSerials) { }

    /**
     * Prüfziffer = Summe der ZEICHENCODES modulo 10, nicht der Ziffernwerte. Die Trennzeichen ';'
     * (Code 59) zählen also mit. Wer hier "c - '0'" rechnet, bekommt andere Ergebnisse als das
     * Programm, das die Datei erzeugt hat. Beide Seiten müssen dieselbe Regel verwenden.
     */
    static int checkDigit(String payload) {
        int sum = 0;
        for (int i = 0; i < payload.length(); i++) sum += payload.charAt(i);
        return sum % 10;
    }

    static boolean isValid(String line) {
        if (line.length() < 2) return false;
        char last = line.charAt(line.length() - 1);
        // Nur bei der Prüfziffer selbst wird das Zeichen in seinen Ziffernwert umgerechnet.
        return last >= '0' && last <= '9' && checkDigit(line.substring(0, line.length() - 1)) == last - '0';
    }

    static ReadResult read(Path file) throws IOException {
        List<Ticket> valid = new ArrayList<>();
        List<String> invalidSerials = new ArrayList<>();
        // try-with-resources schließt die Datei auch dann, wenn mittendrin eine Ausnahme fliegt.
        // Ein br.close() am Ende der Methode würde in dem Fall nie erreicht.
        try (BufferedReader reader = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            String line;
            // readLine() == null ist das verlässliche Dateiende. ready() sagt nur, ob gerade
            // Daten ohne Warten anliegen.
            while ((line = reader.readLine()) != null) {
                if (line.isBlank()) continue;
                // split statt fester Positionen (substring(0, 5)): die Seriennummer darf dann
                // beliebig lang sein. -1 behält leere Felder am Ende.
                String[] fields = line.strip().split(";", -1);
                Ticket ticket = isValid(line.strip()) ? toTicket(fields) : null;
                // Zwei Listen füllen statt aus einer Liste zu löschen: Wer während einer
                // Zählschleife list.remove(i) aufruft, muss i-- nachziehen, sonst wird das
                // nachgerückte Element übersprungen.
                if (ticket != null) valid.add(ticket);
                else invalidSerials.add(fields[0]);
            }
        }
        return new ReadResult(valid, invalidSerials);
    }

    /** Eine Zeile kann eine passende Prüfziffer haben und trotzdem unbrauchbar sein. */
    private static Ticket toTicket(String[] fields) {
        if (fields.length != 8) return null;
        int[] numbers = new int[6];
        try {
            for (int i = 0; i < 6; i++) numbers[i] = Integer.parseInt(fields[i + 1]);
        } catch (NumberFormatException e) {
            return null;
        }
        return new Ticket(fields[0], numbers);
    }

    /** hits[n] = Anzahl Scheine mit genau n Richtigen. */
    static int[] countHits(List<Ticket> tickets, int[] draw) {
        int[] hits = new int[7];
        for (Ticket ticket : tickets) {
            int matches = 0;
            for (int number : ticket.numbers()) {
                if (Arrays.stream(draw).anyMatch(d -> d == number)) matches++;
            }
            hits[matches]++;
        }
        return hits;
    }

    // ---- Demo ----
    static String withCheckDigit(String payload) {
        return payload + checkDigit(payload);
    }

    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws IOException {
        Path file = Files.createTempFile("tickets", ".txt");
        try {
            Files.write(file, List.of(
                    withCheckDigit("100001;1;3;13;14;18;44;"),   // 6 Richtige
                    withCheckDigit("100002;1;3;13;20;30;40;"),   // 3 Richtige
                    "100003;6;7;11;27;37;41;" + ((checkDigit("100003;6;7;11;27;37;41;") + 1) % 10), // falsche Prüfziffer
                    withCheckDigit("100004;2;4;6;8;10;12;"),     // 0 Richtige
                    "",
                    withCheckDigit("100005;1;3;13;14;"),         // Prüfziffer stimmt, aber Zahlen fehlen
                    withCheckDigit("100006;1;3;13;14;18;45;")    // 5 Richtige
            ), StandardCharsets.UTF_8);

            // Vorgerechnet: Summe der Zeichencodes von "1;" ist 49 + 59 = 108, also Prüfziffer 8.
            check(checkDigit("1;") == 8, "Zeichencodes samt Trennzeichen");

            ReadResult result = read(file);
            check(result.valid().size() == 4, "vier gültige Scheine");
            check(result.invalidSerials().equals(List.of("100003", "100005")), "zwei aussortiert");

            int[] hits = countHits(result.valid(), new int[] {1, 3, 13, 14, 18, 44});
            check(hits[0] == 1 && hits[3] == 1 && hits[5] == 1 && hits[6] == 1, "Trefferverteilung");

            System.out.println("gültig: " + result.valid().size() + ", ungültig: " + result.invalidSerials());
            System.out.println("3er: " + hits[3] + ", 4er: " + hits[4] + ", 5er: " + hits[5] + ", 6er: " + hits[6]);
            System.out.println("ok");
        } finally {
            Files.delete(file);
        }
    }
}

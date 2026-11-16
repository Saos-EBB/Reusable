/*
 * Spielstand als kopierbarer Code: kompakter Text, Base64, Prüfsumme, Versionsfeld
 *
 * Wozu:      Ein Spiel ohne Server soll den Stand als Text mitgeben können (kopieren, verschicken, abtippen).
 *            Die Prüfsumme fängt Tippfehler und abgeschnittene Codes ab, das Versionsfeld Codes aus einem anderen Format.
 *            Ausdrücklich KEIN Schutz gegen Schummeln: jeder kann den Code dekodieren.
 * Ablauf:    Export: 1. Stand kompakt als Text schreiben, Version als erstes Feld.
 *                    2. Text -> UTF-8-Bytes -> Base64.
 *                    3. Prüfsumme über den Base64-Text als 4 Hex-Zeichen anhängen.
 *            Import: 1. Leerraum entfernen. 2. Prüfsumme abtrennen und vergleichen. 3. Base64 dekodieren, Version prüfen.
 *                    4. Erst prüfen (check), dann Rückfrage, dann ersetzen. 5. Jedes Feld säubern.
 * Herkunft:  AoeGrinder: src/ui/saveCode.ts, src/ui/confirm.ts (TypeScript; hier nach Java übertragen).
 *            Abweichung: Das Original schreibt JSON. Java hat keinen JSON-Parser in der Standardbibliothek; damit die
 *            Datei ohne Abhängigkeit läuft, steht hier ein Zeilenformat "schlüssel<TAB>wert". Mit Jackson oder Gson
 *            tauscht man nur write()/read() aus, alles andere bleibt. Prüfsumme und Hülle sind wie im Original.
 * Braucht:   nichts (JDK 17+ wegen record und Textmustern in instanceof). Geprüft mit javac/java aus der Prüfumgebung.
 * Starten:   java SaveCode.java
 * Geprüft:   ja, am 2026-11-16 mit java SaveCode.java (Demo mit Prüfungen, wirft bei Abweichung)
 */

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;

public class SaveCode {
    static final int VERSION = 1;
    static final int CHECK_LEN = 4;

    /** Unveränderlicher Stand. List.copyOf im Konstruktor, damit niemand die Liste von außen ändert. */
    record Save(int dust, List<String> unlocked, String name) {
        Save { unlocked = List.copyOf(unlocked); }
    }

    /** Der Code ist nicht lesbar; die Meldung ist für den Spieler gedacht. */
    static class CodeException extends Exception {
        CodeException(String message) { super(message); }
    }

    // Polynom-Hash modulo 65521 (größte Primzahl unter 2^16) = genau 4 Hex-Zeichen.
    // Über den Base64-Text gerechnet, damit man prüfen kann, bevor dekodiert wird.
    // Das Modulo in jedem Schritt verhindert den int-Überlauf (65520 * 31 + 65535 passt bequem in int).
    static String checksum(String text) {
        int h = 7;
        for (int i = 0; i < text.length(); i++) h = (h * 31 + text.charAt(i)) % 65521;
        return String.format("%0" + CHECK_LEN + "x", h);
    }

    // Zeilenformat: ein Feld pro Zeile, Schlüssel und Wert durch TAB getrennt. Kurze Schlüssel, der Code wird von Hand kopiert.
    // TAB und Zeilenumbruch dürfen deshalb in Werten nicht vorkommen und werden beim Schreiben entfernt.
    private static String write(Save save) {
        return "v\t" + VERSION + "\n"
             + "d\t" + save.dust() + "\n"
             + "u\t" + String.join(",", save.unlocked()) + "\n"
             + "n\t" + save.name().replaceAll("[\\t\\n\\r]", " ");
    }

    private static Map<String, String> read(String text) {
        Map<String, String> fields = new HashMap<>();
        for (String line : text.split("\n")) {
            int tab = line.indexOf('\t');
            if (tab > 0) fields.put(line.substring(0, tab), line.substring(tab + 1));
        }
        return fields;
    }

    static String export(Save save) {
        String b64 = Base64.getEncoder().encodeToString(write(save).getBytes(StandardCharsets.UTF_8));
        return b64 + checksum(b64);
    }

    /** Prüft und liest den Code, verändert nichts. */
    static Save check(String code) throws CodeException {
        String s = code.replaceAll("\\s+", "");      // Zeilenumbrüche vom Kopieren aus Mail oder Chat
        if (s.length() <= CHECK_LEN) throw new CodeException("Code zu kurz");
        String b64 = s.substring(0, s.length() - CHECK_LEN);
        String check = s.substring(s.length() - CHECK_LEN).toLowerCase();
        if (!checksum(b64).equals(check)) throw new CodeException("Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)");

        String text;
        try {
            byte[] bytes = Base64.getDecoder().decode(b64);
            // new String(bytes, UTF_8) ersetzt kaputte Bytes still durch "?". REPORT lässt den Decoder stattdessen werfen.
            text = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes)).toString();
        } catch (IllegalArgumentException | CharacterCodingException e) {
            throw new CodeException("Code ist beschädigt");
        }
        Map<String, String> f = read(text);
        // Version NACH der Prüfsumme: so heißt "falsche Version" wirklich "anderes Format" und nicht "vertippt".
        if (!String.valueOf(VERSION).equals(f.get("v")))
            throw new CodeException("Code hat Version " + f.getOrDefault("v", "?") + ", erwartet " + VERSION);

        // Daten von außen: jedes Feld prüfen, Fehlendes und Unsinniges fällt auf den Standardwert.
        List<String> unlocked = new ArrayList<>();
        for (String id : f.getOrDefault("u", "").split(",")) if (!id.isBlank()) unlocked.add(id);
        return new Save(count(f.get("d")), unlocked, f.getOrDefault("n", ""));
    }

    private static int count(String value) {
        try { return Math.max(0, Integer.parseInt(value)); }
        catch (NumberFormatException e) { return 0; }   // fängt auch null ab
    }

    /**
     * Liefert den neuen Stand nur nach Rückfrage, sonst den alten. Ein ungültiger Code wirft, bevor gefragt wird.
     * Der Stand ist unveränderlich, deshalb gibt die Methode ihn zurück, statt ein Objekt zu überschreiben.
     */
    static Save importCode(String code, Save current, BooleanSupplier confirm) throws CodeException {
        Save loaded = check(code);
        return confirm.getAsBoolean() ? loaded : current;
    }

    // ------------------------------------------------------------ Demo
    private static void require(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);      // eigenes require: `assert` ist ohne -ea abgeschaltet
    }

    private static String errorOf(String code) {
        try { check(code); return ""; } catch (CodeException e) { return e.getMessage(); }
    }

    public static void main(String[] args) throws CodeException {
        Save save = new Save(1234, List.of("frost", "fire"), "Jörg ❄ €");
        String code = export(save);
        require(check(code).equals(save), "Hin und zurück ergibt denselben Stand");
        require(checksum("SGVsbG8=").equals("ac4f"), "Prüfsumme wie in den anderen Sprachfassungen");

        // Leerraum und Großschreibung der Prüfsumme stören nicht.
        String wrapped = code.substring(0, 10) + "\n  " + code.substring(10, code.length() - 4) + " " + code.substring(code.length() - 4).toUpperCase();
        require(check(wrapped).equals(save), "Leerraum wird entfernt");

        String typo = code.substring(0, 5) + (code.charAt(5) == 'A' ? 'B' : 'A') + code.substring(6);
        require(errorOf(typo).startsWith("Prüfsumme"), "Tippfehler fällt auf");
        require(errorOf("ab").equals("Code zu kurz"), "zu kurz");

        String v2 = Base64.getEncoder().encodeToString("v\t2".getBytes(StandardCharsets.UTF_8));
        require(errorOf(v2 + checksum(v2)).contains("Version 2"), "fremde Version");

        // Fehlende und unsinnige Felder fallen auf Standard.
        String sparse = Base64.getEncoder().encodeToString("v\t1\nd\tviel".getBytes(StandardCharsets.UTF_8));
        require(check(sparse + checksum(sparse)).equals(new Save(0, List.of(), "")), "Standardwerte");

        Save current = new Save(1, List.of(), "alt");
        require(importCode(code, current, () -> false) == current, "ohne Zustimmung bleibt der alte Stand");
        require(importCode(code, current, () -> true).equals(save), "mit Zustimmung kommt der neue");

        System.out.println("demo ok: Code mit " + code.length() + " Zeichen, Prüfsumme " + code.substring(code.length() - 4));
    }
}

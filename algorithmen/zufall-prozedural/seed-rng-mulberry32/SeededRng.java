/*
 * Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL
 *
 * Wozu:      Für erzeugte Karten, Tests mit Zufall oder "alle spielen dieselbe Runde" braucht man einen
 *            Generator, der aus demselben Seed immer dieselbe Zahlenfolge liefert, und einen Weg, aus
 *            einem Start-Seed beliebig viele weitere Seeds abzuleiten (Karte 1, Karte 2, Versuch 3 …).
 *            java.util.Random(seed) kann das auch, liefert aber andere Zahlen als ein Client in
 *            TypeScript. Mit mulberry32 rechnen Server und Browser dieselbe Karte aus.
 * Ablauf:    1. new SeededRng(seed): next() gibt bei jedem Aufruf eine Zahl in [0, 1)
 *               (mulberry32: ein 32-Bit-Zähler, dessen Wert durchgemischt wird).
 *            2. Helfer darauf: range (Kommazahl), nextInt (beide Grenzen inklusive), pick, chance.
 *            3. mixSeed(teile...) macht per FNV-1a-Hash aus Text und Zahlen einen neuen Seed.
 *            4. seedFromUrl liest ?seed=<n>; ohne gültigen Wert 0 = "kein fester Seed, selbst würfeln".
 *            5. Der Generator wird an alle Methoden durchgereicht, die Zufall brauchen.
 * Herkunft:  AoeGrinder: src/mapgen/rng.ts, tests/rng.test.ts; eigenes Projekt (privat): PainInTextForm/test/seed.ts;
 *            eigenes Projekt (privat): src/ct/dots.ts (mulberry); dort TypeScript
 * Braucht:   nichts (geprüft mit dem JDK der Prüfumgebung)
 * Starten:   javac -d out SeededRng.java && java -cp out SeededRng
 * Geprüft:   ja, am 2026-11-15 mit javac -Xlint:all und java -ea SeededRng; Ausgabe zeichengleich
 *            mit der TypeScript-, Python- und C++-Fassung
 *
 * Fallstricke:
 * - Die Reihenfolge der next()-Aufrufe ist Teil des Formats. Ein zusätzlicher Aufruf mitten im Generator
 *   verschiebt alles danach: alte Seeds ergeben dann andere Karten. Die festen Werte in der Demo sind
 *   deshalb als Test gedacht, der nie rot werden darf.
 * - Nirgends daneben Math.random() oder new Random() verwenden, sonst ist der Lauf nicht nachspielbar.
 * - Nicht für Sicherheit (Tokens, Passwörter): dafür java.security.SecureRandom.
 */

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.StringJoiner;

public final class SeededRng {
    private int state;

    /** Seeds sind 32 Bit ohne Vorzeichen und stecken deshalb in einem long; hier zählen nur die unteren 32 Bit. */
    public SeededRng(long seed) {
        this.state = (int) seed;
    }

    /** 0 <= x < 1. int läuft in Java von selbst über (genau die 32-Bit-Rechnung), >>> schiebt ohne Vorzeichen. */
    public double next() {
        state += 0x6d2b79f5;
        int t = state;
        t = (t ^ (t >>> 15)) * (t | 1);
        t ^= t + (t ^ (t >>> 7)) * (t | 61);
        // Als vorzeichenlose Zahl lesen, sonst käme die Hälfte der Werte negativ heraus.
        return Integer.toUnsignedLong(t ^ (t >>> 14)) / 4294967296.0;
    }

    /** a <= x < b */
    public double range(double a, double b) {
        return a + next() * (b - a);
    }

    /** a … b, beide inklusive (+1, damit b selbst vorkommt). */
    public int nextInt(int a, int b) {
        return (int) Math.floor(a + next() * (b - a + 1));
    }

    public <T> T pick(List<T> items) {
        if (items.isEmpty()) throw new IllegalArgumentException("pick: leere Liste");
        return items.get((int) Math.floor(next() * items.size()));
    }

    /** true mit Wahrscheinlichkeit p */
    public boolean chance(double p) {
        return next() < p;
    }

    /**
     * FNV-1a über die mit "|" verbundenen Teile. Das Trennzeichen sorgt dafür, dass ("ab", "c") und
     * ("a", "bc") verschiedene Seeds ergeben. Gehasht werden die UTF-8-Bytes, damit Umlaute in jeder
     * Sprache denselben Seed ergeben. Nur Text und ganze Zahlen übergeben: Kommazahlen schreibt jede
     * Sprache anders als Text.
     */
    public static long mixSeed(Object... parts) {
        StringJoiner joined = new StringJoiner("|");
        for (Object part : parts) joined.add(String.valueOf(part));
        int h = 0x811C9DC5; // 2166136261
        for (byte b : joined.toString().getBytes(StandardCharsets.UTF_8)) {
            h ^= b & 0xFF; // byte hat in Java ein Vorzeichen; ohne Maske würden Bytes ab 0x80 falsch eingemischt
            h *= 16777619;
        }
        return Integer.toUnsignedLong(h);
    }

    /**
     * ?seed=<n> aus dem Query-Teil einer Adresse. Nur 1 bis 9 Ziffern gelten; alles andere ergibt
     * 0 = kein fester Seed. Bei doppeltem Parameter zählt der erste.
     */
    public static long seedFromUrl(String search) {
        String query = search.startsWith("?") ? search.substring(1) : search;
        for (String pair : query.split("&")) {
            int eq = pair.indexOf('=');
            if (eq < 0 || !pair.substring(0, eq).equals("seed")) continue;
            String raw = pair.substring(eq + 1);
            return raw.matches("[0-9]{1,9}") ? Long.parseLong(raw) : 0;
        }
        return 0;
    }

    // --- Demo ---
    /** Eine Methode mit Zufall bekommt den Generator als Parameter, statt selbst zu würfeln. */
    static String buildRow(SeededRng rng, int length) {
        StringBuilder row = new StringBuilder();
        for (int i = 0; i < length; i++) row.append(rng.chance(0.2) ? "#" : rng.pick(List.of(".", ".", "~")));
        return row.toString();
    }

    public static void main(String[] args) {
        SeededRng fixed = new SeededRng(4242);
        String first = Math.round(fixed.next() * 1e9) + "," + Math.round(fixed.next() * 1e9) + "," + Math.round(fixed.next() * 1e9);
        System.out.println("first=" + first);
        check(first.equals("546706134,278608789,931236917"), "feste Werte mulberry32 (dürfen sich nie ändern)");

        String mixed = mixSeed("wald", 4242, 0) + "," + mixSeed(4242, "portal", 1) + "," + mixSeed();
        System.out.println("mix=" + mixed);
        check(mixed.equals("2037677191,3029907482,2166136261"), "feste Werte FNV-1a (dürfen sich nie ändern)");
        check(mixSeed("ab", "c") != mixSeed("a", "bc"), "Trennzeichen hält die Teile auseinander");

        SeededRng rng = new SeededRng(7);
        List<String> dice = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            int d = rng.nextInt(1, 6);
            check(d >= 1 && d <= 6, "nextInt bleibt in den Grenzen");
            dice.add(String.valueOf(d));
        }
        String picked = rng.pick(List.of("a", "b", "c"));
        boolean coin = rng.chance(0.5);
        long ranged = (long) Math.floor(rng.range(-3, 5) * 1000);
        System.out.println("dice=" + String.join(",", dice) + " pick=" + picked + " chance=" + coin + " range=" + ranged);
        check(ranged >= -3000 && ranged < 5000, "range bleibt in den Grenzen");

        // Ein Start-Seed, daraus je Karte ein eigener Seed: derselbe Start-Seed spielt denselben Lauf nach.
        long runSeed = 4242;
        List<String> rows = new ArrayList<>();
        for (int n = 1; n <= 3; n++) rows.add(buildRow(new SeededRng(mixSeed(runSeed, "map", n)), 16));
        System.out.println("maps=" + String.join("|", rows));
        check(buildRow(new SeededRng(mixSeed(runSeed, "map", 1)), 16).equals(rows.get(0)), "gleicher Seed, gleiche Karte");
        check(new HashSet<>(rows).size() == 3, "abgeleitete Seeds ergeben verschiedene Karten");

        List<String> fromUrl = new ArrayList<>();
        for (String s : List.of("?seed=4242", "?seed=abc", "?other=1", "?seed=-5", "")) fromUrl.add(String.valueOf(seedFromUrl(s)));
        System.out.println("url=" + String.join(",", fromUrl));
        check(String.join(",", fromUrl).equals("4242,0,0,0,0"), "Seed aus der URL");

        boolean threw = false;
        try { rng.pick(List.of()); } catch (IllegalArgumentException e) { threw = true; }
        check(threw, "pick auf leerer Liste wirft");
        System.out.println("ok");
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen: " + what);
    }
}

/*
 * Gewichteter Ablaufplan: Smooth Weighted Round-Robin (Java-Fassung)
 *
 * Wozu:      Mehrere Ziele (Endpunkte im Lasttest, Server, Job-Arten) sollen in festen Anteilen
 *            drankommen, z. B. 70/20/10, aber gleichmäßig verstreut statt in Blöcken und ohne Zufall.
 * Ablauf:    1. Gewichte je Ziel bestimmen (je Key oder je Gruppe, Gruppenanteil gleich aufgeteilt).
 *            2. Ziele mit Gewicht 0 entfernen. Sind alle Gewichte gleich: einfaches Reihum, fertig.
 *            3. Sonst pro Slot: zu JEDEM Zähler sein Gewicht addieren, das Ziel mit dem größten Zähler
 *               gewinnt den Slot, sein Zähler wird um die GewichtsSUMME verringert.
 *            4. Den Plan (Feld von Indizes) zyklisch abarbeiten.
 * Herkunft:  eigenes Projekt (privat): engine/cpp/src/endpoints.cpp (apply_weights, build_schedule; C++-Original)
 * Braucht:   nichts (JDK 16+ wegen record; geprüft mit OpenJDK 21).
 * Starten:   javac -d /tmp/out SmoothWeightedRoundRobin.java && java -cp /tmp/out SmoothWeightedRoundRobin
 * Geprüft:   ja, am 2026-11-15 mit javac + java (OpenJDK 21)
 */
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.IntStream;

public class SmoothWeightedRoundRobin {

    /**
     * Die Summe aller Zähler ist nach jedem Slot wieder 0. Wer gerade dran war, fällt weit zurück; ein
     * schweres Ziel holt schneller wieder auf. Ganze Zahlen als Gewichte: mit double sammeln sich über
     * tausende Slots Rundungsreste.
     */
    static int[] buildSchedule(long[] weights, int length) {
        if (weights.length == 0) return new int[0];
        // Abkürzung: Alle gleich schwer heißt schlichtes Reihum, ein Durchgang genügt als Plan.
        if (Arrays.stream(weights).allMatch(w -> w == weights[0])) {
            return IntStream.range(0, weights.length).toArray();
        }

        long total = Arrays.stream(weights).sum();
        long[] current = new long[weights.length];
        int[] schedule = new int[length];
        for (int slot = 0; slot < length; slot++) {
            int best = 0;
            for (int i = 0; i < weights.length; i++) {
                current[i] += weights[i];
                // Striktes ">": bei Gleichstand gewinnt der kleinere Index, der Plan ist damit eindeutig.
                if (current[i] > current[best]) best = i;
            }
            current[best] -= total;
            schedule[slot] = best;
        }
        return schedule;
    }

    /** sendable = false z. B. wenn ein Platzhalter im Pfad nicht gefüllt werden kann. */
    record Endpoint(String key, String group, boolean sendable) {
        Endpoint(String key, String group) { this(key, group, true); }
    }

    /**
     * @param byKey   gilt genau für diesen Endpunkt
     * @param byGroup wird auf die Endpunkte der Gruppe aufgeteilt
     * @param rest    für Gruppen ohne eigene Zeile (0 = fällt weg)
     */
    record WeightRules(Map<String, Long> byKey, Map<String, Long> byGroup, long rest) {}

    static Map<String, Long> resolveWeights(List<Endpoint> endpoints, WeightRules rules) {
        // Nicht sendbare ZUERST entfernen: nur so geht ihr Gruppenanteil an die übrigen der Gruppe.
        List<Endpoint> usable = endpoints.stream().filter(Endpoint::sendable).toList();

        // Nur Mitglieder OHNE eigenen Key-Anteil teilen sich den Gruppenanteil.
        Map<String, Integer> groupSize = new HashMap<>();
        for (Endpoint ep : usable) {
            if (!rules.byKey().containsKey(ep.key())) groupSize.merge(ep.group(), 1, Integer::sum);
        }

        Map<String, Long> weights = new LinkedHashMap<>(); // LinkedHashMap behält die Reihenfolge der Endpunkte
        for (Endpoint ep : usable) {
            Long own = rules.byKey().get(ep.key());
            long weight = own != null
                    ? own
                    // Ganzzahlige Division; Gewichte fein genug wählen (z. B. Promille).
                    : rules.byGroup().getOrDefault(ep.group(), rules.rest()) / groupSize.get(ep.group());
            if (weight > 0) weights.put(ep.key(), weight);
        }
        return weights;
    }

    public static void main(String[] args) {
        // Das klassische Beispiel 5:1:1. Geblockt wäre es "aaaaabc".
        StringBuilder pattern = new StringBuilder();
        for (int i : buildSchedule(new long[]{5, 1, 1}, 7)) pattern.append("abc".charAt(i));
        System.out.println(pattern);
        check(pattern.toString().equals("aabacaa"));
        check(Arrays.equals(buildSchedule(new long[]{3, 3, 3}, 10_000), new int[]{0, 1, 2}));
        check(buildSchedule(new long[0], 10).length == 0);

        // Anteile stimmen exakt, wenn die Planlänge ein Vielfaches der Gewichtssumme ist.
        int[] schedule = buildSchedule(new long[]{70, 20, 10}, 10_000);
        int[] counts = new int[3];
        for (int i : schedule) counts[i]++;
        check(Arrays.equals(counts, new int[]{7000, 2000, 1000}));
        for (int s = 1; s < schedule.length; s++) check(!(schedule[s] == 2 && schedule[s - 1] == 2)); // kein Block

        Map<String, Long> weights = resolveWeights(
                List.of(new Endpoint("chat_list", "chat"), new Endpoint("chat_read", "chat"),
                        new Endpoint("chat_send", "chat"), new Endpoint("chat_export", "chat", false),
                        new Endpoint("profile_view", "profile"), new Endpoint("admin_stats", "admin")),
                new WeightRules(Map.of("chat_send", 200L), Map.of("chat", 300L, "profile", 500L), 0)); // Promille
        System.out.println(weights);
        check(weights.toString().equals("{chat_list=150, chat_read=150, chat_send=200, profile_view=500}"));

        // Benutzung: Plan einmal bauen, dann zyklisch lesen. AtomicLong, damit mehrere Threads
        // denselben Plan teilen können; floorMod, falls der Zähler je überläuft.
        List<String> keys = List.copyOf(weights.keySet());
        int[] plan = buildSchedule(weights.values().stream().mapToLong(Long::longValue).toArray(), 1000);
        AtomicLong cursor = new AtomicLong();
        int profileHits = 0;
        for (int n = 0; n < 10; n++) {
            String key = keys.get(plan[(int) Math.floorMod(cursor.getAndIncrement(), (long) plan.length)]);
            if (key.equals("profile_view")) profileHits++;
        }
        check(profileHits == 5);
        System.out.println("ok");
    }

    static void check(boolean condition) {
        if (!condition) throw new AssertionError("Prüfung fehlgeschlagen");
    }
}

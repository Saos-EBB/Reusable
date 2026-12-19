/*
 * Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden
 * Wozu:      Ein Bestand (hier: ein Lebenslauf-Profil) bekommt einen zweiten Import, etwa aus einem neueren
 *            Dokument. Der Import darf nur hinzufügen oder anreichern. Wo beide Seiten etwas Verschiedenes
 *            behaupten, entscheidet nicht der Code: der bestehende Wert bleibt, der Widerspruch geht als
 *            Konflikt an die Oberfläche. Falsch geraten stünde sonst eine falsche Angabe im Profil.
 * Ablauf:    1. Für jeden neuen Eintrag den passenden bestehenden suchen (normalisierter Name, bei Zeiträumen
 *               zusätzlich Überlappung).
 *            2. Kein Treffer: anhängen (bei ID-Kollision neue ID vergeben).
 *            3. Treffer: Feld für Feld zusammenführen. Leer + Wert = Wert. Gleich = bleibt. Verschieden = Konflikt
 *               melden, bestehender Wert bleibt. Listen werden vereinigt.
 *            4. Ergebnis: neuer Bestand, Konfliktliste, Zähler. Der alte Bestand wird nicht verändert.
 * Herkunft:  eigenes Projekt (privat): profile/merge.ts, test/merge.test.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 21)
 * Starten:   java LosslessMerge.java
 * Geprüft:   ja, am 2026-11-15 mit java LosslessMerge.java
 */
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiPredicate;
import java.util.function.Function;

public class LosslessMerge {
    /** label ist lesbar, damit die Oberfläche zeigen kann, welcher Eintrag gemeint ist. */
    record Conflict(String id, String label, String field, String existing, String incoming) {}

    interface Entry<T> {
        String id();
        T withId(String id);
    }

    /** to == null heißt "läuft noch"; confirmedAt == null heißt "noch nicht vom Menschen bestätigt". */
    record Experience(String id, String company, String from, String to, String position,
                      List<String> technologies, String confirmedAt) implements Entry<Experience> {
        public Experience withId(String newId) { return new Experience(newId, company, from, to, position, technologies, confirmedAt); }
    }

    enum Level { BASIC, GOOD, EXPERT }

    record Skill(String id, String name, Level level) implements Entry<Skill> {
        public Skill withId(String newId) { return new Skill(newId, name, level); }
    }

    record Profile(List<Experience> experience, List<Skill> skills) {}
    record ListResult<T>(List<T> list, int added, int merged) {}
    record MergeResult(Profile profile, List<Conflict> conflicts, ListResult<Experience> experience, ListResult<Skill> skills) {}

    // ---- Bausteine ----
    /** "ACME GmbH" und "Acme-GmbH " sind derselbe Name: klein, ohne Diakritika, nur Buchstaben und Ziffern. */
    static String normalizeName(String value) {
        String decomposed = Normalizer.normalize(value.toLowerCase(Locale.ROOT), Normalizer.Form.NFKD);
        return decomposed.replaceAll("[^a-z0-9]", "");   // entfernt auch die abgetrennten Akzentzeichen
    }

    // Kurzformen, die Leute wirklich schreiben. Absichtlich klein gehalten: eine lange Liste fängt an, Dinge
    // zusammenzulegen, die sich nur ähnlich sehen.
    private static final Map<String, String> SKILL_ALIASES =
        Map.of("js", "javascript", "ts", "typescript", "postgres", "postgresql", "k8s", "kubernetes");

    static String normalizeSkill(String name) {
        String key = normalizeName(name);
        return SKILL_ALIASES.getOrDefault(key, key);
    }

    /** Monate seit dem Jahr 0. Damit lassen sich "2021" und "2021-03" vergleichen: ein bloßes Jahr steht als
     *  Anfang für Januar und als Ende für Dezember. */
    private static long toMonth(String point, boolean asEnd) {
        String[] parts = point.split("-");
        if (parts.length == 1) return Long.parseLong(parts[0]) * 12 + (asEnd ? 11 : 0);
        return Long.parseLong(parts[0]) * 12 + Long.parseLong(parts[1]) - 1;
    }

    static boolean periodsOverlap(String aFrom, String aTo, String bFrom, String bTo) {
        long aEnd = aTo == null ? Long.MAX_VALUE : toMonth(aTo, true);
        long bEnd = bTo == null ? Long.MAX_VALUE : toMonth(bTo, true);
        return toMonth(aFrom, false) <= bEnd && toMonth(bFrom, false) <= aEnd;
    }

    /** Vereinigt zwei Listen; die Schreibweise des ersten Vorkommens bleibt ("TypeScript" vor "typescript"). */
    static List<String> union(List<String> a, List<String> b) {
        Map<String, String> seen = new LinkedHashMap<>();
        for (List<String> source : List.of(a, b))
            for (String value : source) {
                String key = normalizeName(value);
                if (!key.isEmpty()) seen.putIfAbsent(key, value);
            }
        return List.copyOf(seen.values());
    }

    /** Sammelt Konflikte für EINEN bestehenden Eintrag. */
    record ConflictSink(List<Conflict> conflicts, String id, String label) {
        /** Das Herz des Musters. Übernimmt den neuen Wert nur, wo vorher nichts stand. Zwei verschiedene gefüllte
         *  Werte sind ein Konflikt; der bestehende bleibt, bis ein Mensch entscheidet.
         *  Achtung: null zählt als "leer". Ein Feld, in dem null eine eigene Aussage ist (to == null heißt "läuft
         *  noch"), wird deshalb von einem Enddatum aus dem Import gefüllt. Das ist hier gewollt. */
        String mergeField(String field, String existing, String incoming) {
            boolean existingEmpty = existing == null || existing.isEmpty();
            boolean incomingEmpty = incoming == null || incoming.isEmpty();
            if (existingEmpty) return incomingEmpty ? existing : incoming;
            if (incomingEmpty || existing.equals(incoming)) return existing;
            conflicts.add(new Conflict(id, label, field, existing, incoming));
            return existing;
        }
    }

    interface Merger<T> {
        T merge(T existing, T incoming, ConflictSink sink);
    }

    /** Allgemeiner Listen-Merge. Was "derselbe Eintrag" heißt und wie zwei Einträge verschmelzen, kommt als
     *  Funktion herein; der Ablauf (suchen, anhängen oder verschmelzen, zählen) ist für alle Arten gleich. */
    static <T extends Entry<T>> ListResult<T> mergeList(List<T> existing, List<T> incoming, BiPredicate<T, T> matches,
                                                        Function<T, String> label, Merger<T> merger, List<Conflict> conflicts) {
        List<T> list = new ArrayList<>(existing);   // Kopie: die übergebene Liste bleibt unverändert
        Set<String> usedIds = new HashSet<>();
        list.forEach(e -> usedIds.add(e.id()));
        int added = 0, merged = 0;
        for (T candidate : incoming) {
            int index = -1;
            for (int i = 0; i < list.size() && index < 0; i++) if (matches.test(list.get(i), candidate)) index = i;
            if (index < 0) {
                // Zwei Einträge mit derselben ID: beim nächsten Zugriff über die ID wäre einer still verschwunden.
                T entry = usedIds.contains(candidate.id()) ? candidate.withId(UUID.randomUUID().toString()) : candidate;
                usedIds.add(entry.id());
                list.add(entry);
                added++;
            } else {
                T current = list.get(index);
                list.set(index, merger.merge(current, candidate, new ConflictSink(conflicts, current.id(), label.apply(current))));
                merged++;
            }
        }
        return new ListResult<>(List.copyOf(list), added, merged);
    }

    // ---- Anwendung auf zwei Arten von Einträgen ----
    static MergeResult mergeProfile(Profile base, Profile incoming) {
        List<Conflict> conflicts = new ArrayList<>();
        ListResult<Experience> experience = mergeList(base.experience(), incoming.experience(),
            // Name allein reicht nicht: wer zweimal bei derselben Firma war, hat zwei Einträge. Erst Name UND
            // überlappender Zeitraum heißt "dieselbe Station".
            (a, b) -> normalizeName(a.company()).equals(normalizeName(b.company())) && periodsOverlap(a.from(), a.to(), b.from(), b.to()),
            e -> e.company() + ", " + e.position(),
            (old, neu, sink) -> new Experience(old.id(), old.company(), old.from(),
                sink.mergeField("to", old.to(), neu.to()),
                sink.mergeField("position", old.position(), neu.position()),
                union(old.technologies(), neu.technologies()),
                old.confirmedAt() != null ? old.confirmedAt() : neu.confirmedAt()),   // bestätigt schlägt unbestätigt
            conflicts);
        ListResult<Skill> skills = mergeList(base.skills(), incoming.skills(),
            (a, b) -> normalizeSkill(a.name()).equals(normalizeSkill(b.name())),
            Skill::name,
            // Beim Niveau gewinnt das höhere OHNE Konflikt: zwei Belege für dieselbe Fähigkeit widersprechen sich
            // nicht. Welche Regel gilt, ist eine fachliche Entscheidung je Feld.
            (old, neu, sink) -> new Skill(old.id(), old.name(), rank(neu.level()) > rank(old.level()) ? neu.level() : old.level()),
            conflicts);
        return new MergeResult(new Profile(experience.list(), skills.list()), conflicts, experience, skills);
    }

    private static int rank(Level level) { return level == null ? -1 : level.ordinal(); }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        check(periodsOverlap("2020", "2021", "2021-12", null), "'2021' endet im Dezember");
        check(!periodsOverlap("2020", "2021-06", "2021-07", null), "aneinander anschließend ist keine Überlappung");

        Profile base = new Profile(
            List.of(new Experience("e1", "Acme GmbH", "2020", null, "Developer", List.of("TypeScript"), null)),
            List.of(new Skill("s1", "JS", Level.BASIC)));

        MergeResult result = mergeProfile(base, new Profile(
            List.of(
                // dieselbe Station, anders geschrieben: füllt "to", widerspricht bei "position", bringt eine Technologie mit
                new Experience("x1", "ACME-GmbH", "2021-03", "2022-06", "Senior Developer", List.of("typescript", "Docker"), "2026-01-01"),
                // gleiche Firma, aber Jahre früher: eigene Station. Ihre ID kollidiert mit der bestehenden.
                new Experience("e1", "Acme GmbH", "2015", "2016", "Intern", List.of(), null)),
            List.of(new Skill("x2", "JavaScript", Level.EXPERT), new Skill("x3", "Rust", null))));

        // Der alte Bestand ist unverändert: records und List.of sind unveränderlich, das garantiert der Compiler.
        check(base.experience().get(0).to() == null && base.experience().size() == 1, "Basis unverändert");
        check(result.experience().added() == 1 && result.experience().merged() == 1, "Stationen: 1 neu, 1 verschmolzen");
        check(result.skills().added() == 1 && result.skills().merged() == 1, "Skills: 1 neu, 1 verschmolzen");

        Experience station = result.profile().experience().get(0);
        check("2022-06".equals(station.to()), "Lücke gefüllt");
        check(station.position().equals("Developer"), "bestehender Wert bleibt");
        check(result.conflicts().equals(List.of(
            new Conflict("e1", "Acme GmbH, Developer", "position", "Developer", "Senior Developer"))), "Widerspruch gemeldet: " + result.conflicts());
        check(station.technologies().equals(List.of("TypeScript", "Docker")), "Listen vereinigt");
        check("2026-01-01".equals(station.confirmedAt()), "Bestätigung übernommen");

        Experience intern = result.profile().experience().get(1);
        check(intern.position().equals("Intern") && !intern.id().equals("e1"), "kollidierende ID wurde ersetzt");
        check(result.profile().skills().get(0).level() == Level.EXPERT && result.profile().skills().get(1).name().equals("Rust"), "höheres Niveau gewinnt");
        System.out.println("ok");
    }
}

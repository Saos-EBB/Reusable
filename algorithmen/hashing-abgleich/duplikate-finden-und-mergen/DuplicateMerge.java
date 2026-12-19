/*
 * Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen
 * Wozu:      Im Bestand liegen Datensätze doppelt, weil sich die Regel für die ID geändert hat oder weil
 *            dieselbe Sache zweimal eingesammelt wurde. Dieses Muster findet die Gruppen, entscheidet
 *            nachvollziehbar, welcher Datensatz bleibt, und räumt erst dann auf. Finden und Planen ändern nichts.
 * Ablauf:    1. findDuplicates: Schlüssel für jeden Datensatz NEU berechnen (nicht die gespeicherte ID nehmen),
 *               danach gruppieren. Datensätze mit zu wenig Angaben überspringen.
 *            2. planMerge (reine Funktion): der neueste bleibt, übernimmt aber das älteste Erstdatum; alle anderen gehen.
 *            3. mergeGroups: Plan ausführen. Abhängige Dateien (hier: ein Anhang je Datensatz) über übergebene
 *               Operationen retten, dann den zusammengeführten Datensatz unter dem alten Datum SPEICHERN, erst danach
 *               die alten Stände löschen. Schlägt das Speichern fehl, ist noch nichts gelöscht.
 * Herkunft:  eigenes Projekt (privat): lib/duplicates.ts, test/duplicates.test.ts (TypeScript, hier nach Java übertragen)
 * Braucht:   Java 17+ (records; geprüft mit OpenJDK 21)
 * Starten:   java DuplicateMerge.java
 * Geprüft:   ja, am 2026-11-15 mit java DuplicateMerge.java; Reihenfolge speichern-dann-löschen und Fehlerfall am 2026-11-25
 */
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.function.Supplier;

public class DuplicateMerge {
    /** id = gespeicherte ID; kann aus einer älteren Fassung der Schlüsselregel stammen. */
    record Item(String id, String title, String company, Instant firstSeen, Instant updatedAt) {}

    record DuplicateGroup(String key, List<Item> items) {}   // items aufsteigend nach firstSeen

    record MergePlan(Item keep, Instant firstSeen, List<Item> remove) {}

    interface Storage {
        void save(Item item);
        /** Löscht genau diesen gespeicherten Stand (die Datei, deren Name aus firstSeen + id entsteht). */
        void delete(Item item);
    }

    /** Der Anhang liegt nicht im Datensatz, sondern als eigene Datei. Wie man ihn findet und umhängt, weiß der
     *  Aufrufer. Damit läuft der Ablauf im Test gegen Attrappen. */
    interface AttachmentOps {
        Optional<String> find(Item item);
        void carry(String from, Item to);
    }

    /** Aktuelle Schlüsselregel (hier bewusst simpel; ausführlich im Eintrag stabile-id-per-hash). */
    static String keyOf(Item item) {
        return norm(item.title()) + "\u0000" + norm(item.company());   // NUL kann in norm() nicht vorkommen
    }

    private static String norm(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]+", " ").strip();
    }

    /** Reine Leseoperation. Gruppiert nach keyOf(item) statt item.id(): Datensätze, die VOR einer Änderung der
     *  Schlüsselregel gespeichert wurden, tragen noch die alte ID und würden über die ID nie zusammenfinden. */
    static List<DuplicateGroup> findDuplicates(List<Item> items) {
        Map<String, List<Item>> byKey = new LinkedHashMap<>();   // Linked: Gruppen in der Reihenfolge des ersten Auftretens
        for (Item item : items) {
            // Fehlt ein Schlüsselfeld, trägt der Schlüssel zu wenig: zwei verschiedene "Entwickler" ohne Firma
            // würden verschmolzen. Ein Merge löscht Daten, ein übersehenes Duplikat nicht. Im Zweifel nicht mergen.
            if (item.company().isBlank() || item.title().isBlank()) continue;
            byKey.computeIfAbsent(keyOf(item), k -> new ArrayList<>()).add(item);
        }
        List<DuplicateGroup> groups = new ArrayList<>();
        byKey.forEach((key, group) -> {
            if (group.size() < 2) return;
            group.sort(Comparator.comparing(Item::firstSeen));
            groups.add(new DuplicateGroup(key, group));
        });
        return groups;
    }

    /** Rein funktional: entscheidet nur. So lässt sich der Plan anzeigen ("Probelauf") und ohne Dateisystem testen.
     *  Der neueste Datensatz bleibt (frischester Inhalt), das Erstdatum kommt vom ältesten. */
    static MergePlan planMerge(DuplicateGroup group) {
        Item oldest = group.items().get(0);
        Item newest = group.items().get(group.items().size() - 1);
        // Objektidentität (!=) mit Absicht, weder equals() noch Vergleich der id: wurde dieselbe Sache zweimal
        // eingesammelt, tragen beide Datensätze dieselbe id, und zwei records mit gleichem Inhalt sind equals().
        // In beiden Fällen bliebe ein Duplikat stehen.
        List<Item> remove = group.items().stream().filter(item -> item != newest).toList();
        return new MergePlan(newest, oldest.firstSeen(), remove);
    }

    static int mergeGroups(List<DuplicateGroup> groups, Storage storage, AttachmentOps attachments, Supplier<Instant> now) {
        for (DuplicateGroup group : groups) {
            MergePlan plan = planMerge(group);
            // Hat der behaltene Datensatz keinen Anhang, den des JÜNGSTEN entfernten übernehmen (remove ist
            // aufsteigend sortiert, darum rückwärts). Das muss VOR dem Löschen passieren.
            if (attachments.find(plan.keep()).isEmpty()) {
                for (int i = plan.remove().size() - 1; i >= 0; i--) {
                    Optional<String> found = attachments.find(plan.remove().get(i));
                    if (found.isEmpty()) continue;
                    attachments.carry(found.get(), plan.keep());
                    break;
                }
            }
            // ERST speichern, DANN löschen: wirft save (Platte voll, Absturz), sind alle alten Stände noch da.
            // In der umgekehrten Reihenfolge wäre bei einem Fehler der ganze Gruppenbestand weg.
            Item keep = plan.keep();
            Item merged = new Item(keep.id(), keep.title(), keep.company(), plan.firstSeen(), now.get());
            storage.save(merged);
            // Alte Stände exakt löschen, NICHT "update": der Dateiname hängt vom Datum ab, ein geändertes firstSeen
            // schriebe eine neue Datei und ließe die alte liegen. Ausnahme: gleiche id UND gleiches firstSeen wie der
            // neue Stand = dieselbe Datei, die save schon überschrieben hat; löschen würde den neuen Datensatz entfernen.
            List<Item> old = new ArrayList<>(plan.remove());
            old.add(keep);
            for (Item item : old) {
                if (item.id().equals(merged.id()) && item.firstSeen().equals(merged.firstSeen())) continue;
                storage.delete(item);
            }
        }
        return groups.size();
    }

    // ---- Demo ----
    /** Attrappe: "Dateien" in einer Map, Dateiname aus Datum + id wie im echten Speicher. */
    static class MemoryStorage implements Storage {
        final Map<String, Item> files = new TreeMap<>();
        static String fileName(Item item) { return item.firstSeen().toString().substring(0, 10) + "_" + item.id() + ".json"; }
        @Override public void save(Item item) { files.put(fileName(item), item); }
        @Override public void delete(Item item) { files.remove(fileName(item)); }
    }

    private static Item item(String id, String title, String company, String day) {
        Instant t = Instant.parse("2026-07-" + day + "T08:00:00Z");
        return new Item(id, title, company, t, t);
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        Item a = item("old-rule-1", "Junior Developer (m/w/d)", "Test GmbH", "01");   // ID nach alter Regel
        Item b = item("new-rule-9", "JUNIOR DEVELOPER – m/w/d", "Test GmbH", "05");   // gleiche Stelle, andere ID
        Item c = item("new-rule-9", "Junior Developer (m/w/d)", "Test GmbH", "03");   // erneut eingesammelt: gleiche ID wie b
        Item other = item("x", "Senior Developer", "Test GmbH", "02");
        Item noCompany1 = item("y", "Developer", "", "01");
        Item noCompany2 = item("z", "Developer", " ", "02");

        List<DuplicateGroup> groups = findDuplicates(List.of(b, other, a, noCompany1, c, noCompany2));
        check(groups.size() == 1, "die beiden ohne Firma bilden keine Gruppe");
        check(groups.get(0).items().equals(List.of(a, c, b)), "aufsteigend nach firstSeen");

        MergePlan plan = planMerge(groups.get(0));
        check(plan.keep() == b && plan.firstSeen().equals(a.firstSeen()), "neuester bleibt, ältestes Datum");
        check(plan.remove().equals(List.of(a, c)), "c hat dieselbe id wie b und wird trotzdem entfernt");

        MemoryStorage storage = new MemoryStorage();
        List.of(a, b, c, other).forEach(storage::save);
        // IdentityHashMap, weil records nach Inhalt verglichen werden und die Attrappe genau EIN Objekt meint.
        Map<Item, String> notes = new IdentityHashMap<>(Map.of(a, "note-a.md", c, "note-c.md"));   // b hat keinen Anhang
        List<String> carried = new ArrayList<>();
        AttachmentOps ops = new AttachmentOps() {
            @Override public Optional<String> find(Item item) { return Optional.ofNullable(notes.get(item)); }
            @Override public void carry(String from, Item to) { carried.add(from + " -> " + to.id()); }
        };

        int merged = mergeGroups(groups, storage, ops, () -> Instant.parse("2026-08-01T00:00:00Z"));
        check(merged == 1, "eine Gruppe");
        check(carried.equals(List.of("note-c.md -> new-rule-9")), "Anhang vom jüngsten Zwilling: " + carried);
        check(storage.files.keySet().equals(java.util.Set.of("2026-07-01_new-rule-9.json", "2026-07-02_x.json")),
              "keine Leiche vom 05.: " + storage.files.keySet());
        Item kept = storage.files.get("2026-07-01_new-rule-9.json");
        check(kept.title().equals(b.title()) && kept.firstSeen().equals(a.firstSeen()), "Inhalt neu, Erstdatum alt");
        check(kept.updatedAt().equals(Instant.parse("2026-08-01T00:00:00Z")), "updatedAt aus der injizierten Uhr");

        // Fehlerfall: save wirft (Platte voll). Nichts darf gelöscht sein, alle Datensätze bleiben da.
        MemoryStorage broken = new MemoryStorage() {
            @Override public void save(Item item) { throw new IllegalStateException("Platte voll"); }
        };
        List.of(a, b, c, other).forEach(it -> broken.files.put(MemoryStorage.fileName(it), it));
        java.util.Set<String> before = new java.util.TreeSet<>(broken.files.keySet());
        try {
            mergeGroups(groups, broken, ops, () -> Instant.parse("2026-08-01T00:00:00Z"));
            throw new AssertionError("save hätte werfen müssen");
        } catch (IllegalStateException expected) { /* erwartet */ }
        check(broken.files.keySet().equals(before), "nach Fehler bleiben alle Dateien: " + broken.files.keySet());

        // Gleicher Dateiname: der behaltene Stand hat schon das älteste Datum. Nichts darf versehentlich gelöscht werden.
        Item d = item("same", "Dev", "Co", "01");
        Item e = item("same", "DEV", "Co", "01");
        MemoryStorage same = new MemoryStorage();
        same.save(d);
        mergeGroups(findDuplicates(List.of(d, e)), same, new AttachmentOps() {
            @Override public Optional<String> find(Item item) { return Optional.empty(); }
            @Override public void carry(String from, Item to) { }
        }, () -> Instant.parse("2026-08-01T00:00:00Z"));
        check(same.files.keySet().equals(java.util.Set.of("2026-07-01_same.json")), "gleicher Name bleibt: " + same.files.keySet());
        System.out.println("ok");
    }
}

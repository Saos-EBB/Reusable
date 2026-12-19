/*
 * Plugin-Module per ServiceLoader finden und in deterministischer Reihenfolge starten (Kahn mit Tie-Break)
 * Wozu:      Ein modularer Monolith: jedes Modul liegt in einem eigenen JAR/Maven-Modul, der Kern findet sie per
 *            java.util.ServiceLoader und startet nur die, die der Mandant aktiviert hat. Abhängigkeiten
 *            (requires = Pflicht, uses = optional) bestimmen die Startreihenfolge. Die Reihenfolge muss bei
 *            jedem Start gleich sein, sonst unterscheiden sich Migrationen und Logs zwischen zwei Instanzen.
 * Ablauf:    1. Alle gefundenen Module prüfen: Name passt auf einen unquotierten Postgres-Bezeichner (wird
 *               Schema, Rolle, Migrations-Ordner), nicht reserviert, nicht doppelt.
 *            2. Ein unbekannter Name in requires/uses ist ein Fehler (Tippfehler), auch bei inaktiven Modulen.
 *            3. Für die aktiven: requires muss aktiv sein; uses zählt nur, wenn das Modul aktiv ist.
 *            4. Kahn-Algorithmus: von allen startbereiten Modulen das alphabetisch erste zuerst.
 *            5. Bleibt etwas hängen, ist ein Zyklus da. Die Meldung nennt nur die Module IM Zyklus, nicht die,
 *               die bloß dahinter warten (sonst sucht man an der falschen Stelle).
 *            Produktiv: resolve(aktiveListe, ServiceLoader.load(Module.class)); jedes Modul-JAR nennt seine Klasse
 *            in META-INF/services/<paket>.Module (oder provides … with … in module-info.java).
 *            Dazu die Gegenseite zur Build-Zeit: ModuleBoundariesCheck.java prüft an den POMs, dass kein mod-*
 *            von einem anderen mod-* abhängt (Module reden nur über Ports/Events des Kerns).
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/module/ModuleLoader.java, Module.java,
 *            kernel/src/test/java/yb/kernel/module/ModuleLoaderTest.java, kernel/src/main/java/yb/kernel/Kernel.java
 *            (ServiceLoader.load). Reservierte Namen hier gekürzt.
 * Nachbarn:  architektur/stile/modularer-monolith-mit-broker (TS, Broker statt Startreihenfolge),
 *            architektur/entwurfsmuster/handler-interface-mit-registry (Registry ohne Abhängigkeiten).
 * Braucht:   JDK 21+, sonst nichts
 * Starten:   java -ea ModuleLoader.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea ModuleLoader.java (JDK 25)
 */
import java.util.*;
import java.util.regex.Pattern;

public final class ModuleLoader {

    public interface Module {
        String name();
        default Set<String> requires() { return Set.of(); }   // Pflicht, startet vorher
        default Set<String> uses() { return Set.of(); }       // optional, startet vorher, wenn aktiv
    }

    static final class ModuleException extends RuntimeException {
        ModuleException(String msg) { super(msg); }
    }

    static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9_]{1,30}$");
    static final Set<String> RESERVED = Set.of("kernel", "public", "information_schema", "postgres");

    public static List<Module> resolve(List<String> active, Iterable<Module> found) {
        Map<String, Module> byName = new HashMap<>();
        for (Module m : found) {
            String n = m.name();
            if (n == null || !NAME.matcher(n).matches()) {
                throw new ModuleException("Modulname '" + n + "' (" + m.getClass().getName() + ") muss auf " + NAME + " passen");
            }
            if (RESERVED.contains(n) || n.startsWith("pg_")) {
                throw new ModuleException("Modulname '" + n + "' ist reserviert");
            }
            Module other = byName.putIfAbsent(n, m);
            if (other != null) {
                throw new ModuleException("Modulname '" + n + "' ist doppelt: " + other.getClass().getName()
                        + " und " + m.getClass().getName());
            }
        }
        for (Module m : byName.values()) {
            checkKnown(m, "requires", m.requires(), byName);
            checkKnown(m, "uses", m.uses(), byName);
        }
        Set<String> activeSet = new HashSet<>(active);
        Map<String, Set<String>> deps = new HashMap<>();
        for (String n : active) {
            Module m = byName.get(n);
            if (m == null) throw new ModuleException("Modul " + n + " ist aktiv, aber nicht gefunden");
            for (String r : new TreeSet<>(m.requires())) {
                if (!activeSet.contains(r)) throw new ModuleException(n + " braucht " + r + ", " + r + " ist nicht aktiv");
            }
            Set<String> d = new HashSet<>(m.requires());
            m.uses().stream().filter(activeSet::contains).forEach(d::add);
            deps.put(n, d);
        }
        return sort(deps).stream().map(byName::get).toList();
    }

    private static void checkKnown(Module m, String field, Set<String> names, Map<String, Module> byName) {
        for (String n : new TreeSet<>(names)) {   // sortiert: bei mehreren Fehlern immer dieselbe Meldung
            if (!byName.containsKey(n)) throw new ModuleException(m.name() + " nennt " + n + " in " + field + ", " + n + " existiert nicht");
        }
    }

    /** Kahn: von allen startbereiten Modulen kommt das alphabetisch erste zuerst. */
    private static List<String> sort(Map<String, Set<String>> deps) {
        List<String> order = new ArrayList<>();
        Set<String> started = new HashSet<>();
        TreeSet<String> waiting = new TreeSet<>(deps.keySet());
        while (!waiting.isEmpty()) {
            String next = waiting.stream().filter(n -> started.containsAll(deps.get(n))).findFirst()
                    .orElseThrow(() -> new ModuleException(
                            "Zyklus in den Modul-Abhängigkeiten: " + String.join(", ", inCycle(waiting, deps))));
            waiting.remove(next);
            started.add(next);
            order.add(next);
        }
        return order;
    }

    /** Streicht wiederholt jedes blockierte Modul, von dem kein anderes blockiertes abhängt: übrig bleibt der Zyklus. */
    private static Set<String> inCycle(Set<String> blocked, Map<String, Set<String>> deps) {
        Set<String> cycle = new TreeSet<>(blocked);
        boolean changed = true;
        while (changed) {
            changed = cycle.removeIf(n -> cycle.stream().noneMatch(o -> deps.get(o).contains(n)));
        }
        return cycle;
    }

    // ---- Demo ---------------------------------------------------------------------------------------------

    record M(String name, Set<String> requires, Set<String> uses) implements Module {
        M(String name) { this(name, Set.of(), Set.of()); }
    }

    static List<String> order(List<String> active, Module... found) {
        return resolve(active, List.of(found)).stream().map(Module::name).toList();
    }

    static String error(List<String> active, Module... found) {
        try { resolve(active, List.of(found)); } catch (ModuleException e) { return e.getMessage(); }
        throw new AssertionError("hätte scheitern müssen");
    }

    public static void main(String[] args) {
        // Produktiv stünde hier ServiceLoader.load(Module.class) statt der Liste.
        assert order(List.of("shop", "auth"), new M("shop", Set.of("auth"), Set.of()), new M("auth"))
                .equals(List.of("auth", "shop"));
        assert order(List.of("audit", "mail"), new M("audit", Set.of(), Set.of("mail")), new M("mail"))
                .equals(List.of("mail", "audit")) : "uses ordnet, wenn aktiv";
        assert order(List.of("audit"), new M("audit", Set.of(), Set.of("mail")), new M("mail"))
                .equals(List.of("audit")) : "uses auf inaktives Modul ist ok";
        assert order(List.of("zeta", "shop", "mail", "auth"), new M("zeta"), new M("shop", Set.of("auth"), Set.of()),
                new M("mail"), new M("auth")).equals(List.of("auth", "mail", "shop", "zeta")) : "Tie-Break alphabetisch";

        assert error(List.of("shop"), new M("shop", Set.of("auth"), Set.of()), new M("auth"))
                .equals("shop braucht auth, auth ist nicht aktiv");
        assert error(List.of("audit"), new M("audit", Set.of(), Set.of("mial")), new M("mail"))
                .equals("audit nennt mial in uses, mial existiert nicht");
        assert error(List.of("shop"), new M("auth")).equals("Modul shop ist aktiv, aber nicht gefunden");
        assert error(List.of(), new M("Shop-1")).startsWith("Modulname 'Shop-1'");
        assert error(List.of(), new M("kernel")).equals("Modulname 'kernel' ist reserviert");
        assert error(List.of(), new M("pg_x")).equals("Modulname 'pg_x' ist reserviert");
        assert error(List.of("shop"), new M("shop"), new M("shop")).startsWith("Modulname 'shop' ist doppelt");

        // Zyklus aa <-> bb; cc und dd warten nur dahinter und werden nicht genannt
        assert error(List.of("aa", "bb", "cc", "dd"),
                new M("aa", Set.of("bb"), Set.of()), new M("bb", Set.of(), Set.of("aa")),
                new M("cc", Set.of("aa"), Set.of()), new M("dd", Set.of("cc"), Set.of()))
                .equals("Zyklus in den Modul-Abhängigkeiten: aa, bb");
        System.out.println("ModuleLoader: alle Prüfungen bestanden");
    }
}

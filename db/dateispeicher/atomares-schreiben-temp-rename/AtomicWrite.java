/*
 * Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)
 * Wozu:      Ein Abbruch mitten im Schreiben darf keine halbe Datei hinterlassen. Leser sehen immer die
 *            alte oder die neue Fassung.
 * Ablauf:    1. (optional) bisherige Fassung nach <datei>.bak kopieren.
 *            2. Inhalt in eine Temp-Datei im selben Verzeichnis schreiben.
 *            3. Files.move(temp, ziel, ATOMIC_MOVE, REPLACE_EXISTING) ersetzt das Ziel in einem Schritt.
 *            4. restoreBackup() kopiert .bak zurück und löscht es.
 * Herkunft:  eigenes Projekt (privat): storage/json-store.ts, lib/config-store.ts; eigenes Projekt (privat): profile/store.ts
 *            (dort TypeScript, hier nach Java übertragen)
 * Braucht:   nichts (java.nio.file), geprüft mit dem vorhandenen JDK
 * Starten:   java -ea AtomicWrite.java
 * Geprüft:   ja, am 2026-11-15 mit java -ea AtomicWrite.java
 */
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.stream.Stream;

public class AtomicWrite {

    static void writeAtomic(Path target, String content, boolean backup) throws IOException {
        Path dir = target.toAbsolutePath().getParent();
        Files.createDirectories(dir);
        if (backup && Files.exists(target)) {
            Files.copy(target, backupOf(target), StandardCopyOption.REPLACE_EXISTING);
        }
        // createTempFile im ZIELORDNER (nicht im System-Temp): ATOMIC_MOVE geht nur innerhalb eines
        // Dateisystems, sonst fliegt AtomicMoveNotSupportedException. Der Punkt im Präfix lässt
        // Listings die Datei überspringen.
        Path tmp = Files.createTempFile(dir, ".tmp-", "-" + target.getFileName());
        try {
            Files.writeString(tmp, content, StandardCharsets.UTF_8);
            // Ohne ATOMIC_MOVE dürfte die JVM auf Kopieren + Löschen ausweichen, also genau das,
            // was hier vermieden werden soll.
            Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp); // nach erfolgreichem move gibt es tmp nicht mehr
        }
    }

    static boolean restoreBackup(Path target) throws IOException {
        Path bak = backupOf(target);
        if (!Files.exists(bak)) return false;
        Files.copy(bak, target, StandardCopyOption.REPLACE_EXISTING);
        Files.delete(bak); // einstufig: nach dem Zurückholen gibt es nichts mehr zurückzuholen
        return true;
    }

    /** Datendateien ohne liegengebliebene Temp-Dateien (führender Punkt). */
    static List<String> listFiles(Path dir, String suffix) throws IOException {
        try (Stream<Path> files = Files.list(dir)) {
            return files.map(p -> p.getFileName().toString())
                    .filter(n -> n.endsWith(suffix) && !n.startsWith("."))
                    .sorted().toList();
        }
    }

    private static Path backupOf(Path target) {
        return target.resolveSibling(target.getFileName() + ".bak");
    }

    public static void main(String[] args) throws IOException {
        Path dir = Files.createTempDirectory("atomic-");
        try {
            Path file = dir.resolve("settings.json");
            writeAtomic(file, "{\"v\":1}\n", true);
            writeAtomic(file, "{\"v\":2}\n", true);
            assert Files.readString(file).equals("{\"v\":2}\n");
            assert Files.readString(backupOf(file)).equals("{\"v\":1}\n");

            Files.writeString(dir.resolve(".tmp-abc-settings.json"), "{\"v\":"); // Rest eines Abbruchs
            assert listFiles(dir, ".json").equals(List.of("settings.json"));

            assert restoreBackup(file);
            assert Files.readString(file).equals("{\"v\":1}\n");
            assert !restoreBackup(file);
            System.out.println("ok");
        } finally {
            try (Stream<Path> files = Files.list(dir)) {
                for (Path p : files.toList()) Files.delete(p);
            }
            Files.delete(dir);
        }
    }
}

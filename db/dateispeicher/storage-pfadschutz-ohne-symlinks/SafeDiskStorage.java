/*
 * Datei-Ablage mit Pfadschutz: Key-Whitelist pro Modul, keine Symlinks auf dem Weg, atomar mit fsync
 *
 * Wozu:      Mehrere Module (oder Mandanten) legen Dateien unter einem Root ab. Kein Key, auch kein bösartiger, darf
 *            aus dem eigenen Bereich herausführen, weder per "..", noch per Symlink, der irgendwo im Pfad liegt.
 *            Eine Blacklist ("..", Sonderzeichen) wäre schwächer: jede vergessene Zeichenklasse wäre ein Loch.
 * Ablauf:    1. Key gegen eine Whitelist-Regex prüfen und an das Präfix "<modul>/" binden; "..", "//", "." und
 *               ".tmp-…"-Segmente ablehnen. Danach normalisieren und mit startsWith(root) gegenprüfen.
 *            2. Jede Pfadkomponente von Root bis Ziel einzeln mit NOFOLLOW_LINKS ansehen. NOFOLLOW_LINKS gilt nur
 *               für die LETZTE Komponente eines Pfads; ein Link in der Mitte würde sonst still verfolgt.
 *            3. Verzeichnisse selbst anlegen, Komponente für Komponente mit 0700. Files.createDirectories folgt
 *               Links und wird deshalb nicht benutzt.
 *            4. Schreiben: Temp-Datei im Zielordner, Bytes beim Kopieren mitzählen (überlaufsicher, ohne size + 1),
 *               fsync, dann ATOMIC_MOVE. rename(2) ersetzt einen Link am Ziel, statt ihm zu folgen.
 *               Passt die Größe nicht, bleibt das Ziel unberührt.
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/storage/LocalDiskStorage.java, Storage.java,
 *            kernel/src/test/java/yb/kernel/storage/LocalDiskStorageTest.java, LocalDiskStorageReviewTest.java,
 *            docs/decisions.md („Storage: Pfad-Schutz in LocalDiskStorage“)
 * Braucht:   nichts (java.nio.file), POSIX-Dateisystem für 0700 und Symlinks (Linux, macOS)
 * Starten:   java -ea SafeDiskStorage.java
 * Geprüft:   ja, am 2026-12-07 mit java -ea SafeDiskStorage.java (OpenJDK 25, Linux)
 *
 * Grenzen:
 * - TOCTOU bleibt: Zwischen Prüfung und Öffnen kann ein anderer Prozess einen Pfad umbiegen. In reinem Java ist das
 *   nicht ganz zu schließen (kein openat/O_NOFOLLOW je Komponente). Darum darf der Root nur für den App-User
 *   schreibbar sein. Das ist eine Betriebsvorgabe, kein Code.
 * - Nach einem Absturz können ".tmp-*.part"-Dateien liegen bleiben; sie sind als Key nie erreichbar.
 * - Keine Obergrenze für size: das aufrufende Modul begrenzt selbst.
 * - Der Kern "Temp-Datei, dann rename" allein steht in ../atomares-schreiben-temp-rename/.
 */
import java.io.*;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.*;
import java.util.Comparator;
import java.util.regex.Pattern;
import java.util.stream.Stream;

public final class SafeDiskStorage {

    private static final Pattern KEY = Pattern.compile("^[a-z][a-z0-9_]*/[A-Za-z0-9._/-]{1,200}$");
    private static final String TMP = ".tmp-";
    private static final FileAttribute<?>[] DIR_0700 =
            FileSystems.getDefault().supportedFileAttributeViews().contains("posix")
                    ? new FileAttribute<?>[]{PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------"))}
                    : new FileAttribute<?>[0];

    private final Path root;
    private final String module;

    SafeDiskStorage(Path root, String module) throws IOException {
        if (!module.matches("^[a-z][a-z0-9_]*$")) throw new IllegalArgumentException("ungültiger Modulname");
        Files.createDirectories(root, DIR_0700); // nur der Root selbst; ist er ein Link, wird er hier einmal aufgelöst
        this.root = root.toRealPath();
        this.module = module;
    }

    void put(String key, InputStream in, long size) throws IOException {
        Path target = resolve(key);
        if (size < 0) throw new IllegalArgumentException("size < 0");
        Path parent = target.getParent();
        makeDirs(parent);
        BasicFileAttributes old = attrs(target);
        if (old != null && !old.isRegularFile()) throw new IllegalArgumentException("Ziel ist Link oder Verzeichnis");
        Path tmp = Files.createTempFile(parent, TMP, ".part"); // selbes Verzeichnis → ATOMIC_MOVE möglich
        try {
            copy(in, tmp, size);
            Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(tmp); // nach erfolgreichem move schon weg
        }
    }

    /** Liest höchstens remaining + 1 Bytes pro Runde: ein Byte zu viel heißt "zu groß". */
    private static void copy(InputStream in, Path tmp, long size) throws IOException {
        try (FileChannel ch = FileChannel.open(tmp, StandardOpenOption.WRITE);
             OutputStream out = Channels.newOutputStream(ch)) {
            byte[] buf = new byte[8192];
            long written = 0;
            while (true) {
                long remaining = size - written;                 // >= 0, kein Überlauf
                int want = remaining >= buf.length ? buf.length : (int) remaining + 1; // nie size + 1 bilden
                int n = in.read(buf, 0, want);
                if (n < 0) break;
                if (n == 0) throw new IOException("Stream lieferte 0 Bytes");       // sonst Endlosschleife
                if (n > remaining) throw new IOException("zu groß");
                written += n;
                out.write(buf, 0, n);
            }
            if (written < size) throw new IOException("zu klein");
            out.flush();
            ch.force(true); // erst auf der Platte, dann umbenennen
        }
    }

    InputStream get(String key) throws IOException {
        Path p = resolve(key);
        BasicFileAttributes a = walk(p);
        if (a == null || !a.isRegularFile()) throw new FileNotFoundException(key);
        return Files.newInputStream(p, LinkOption.NOFOLLOW_LINKS); // O_NOFOLLOW für die letzte Komponente
    }

    void delete(String key) throws IOException {
        Path p = resolve(key);
        BasicFileAttributes a = walk(p);
        if (a == null) return;                                    // idempotent
        if (!a.isRegularFile()) throw new IllegalArgumentException("keine normale Datei");
        Files.deleteIfExists(p);                                  // löscht einen Link selbst, nie sein Ziel
    }

    private Path resolve(String key) {
        if (key == null || !KEY.matcher(key).matches() || key.contains("..") || key.contains("//") || key.endsWith("/"))
            throw new IllegalArgumentException("ungültiger Key");
        if (!key.startsWith(module + "/")) throw new IllegalArgumentException("Key muss mit '" + module + "/' beginnen");
        for (String seg : key.split("/"))
            if (seg.equals(".") || seg.startsWith(TMP)) throw new IllegalArgumentException("Segment nicht erlaubt");
        Path p = root.resolve(key).normalize();
        if (!p.startsWith(root) || p.equals(root)) throw new IllegalArgumentException("Pfad verlässt den Root");
        return p;
    }

    /** Root → Ziel, jede Komponente ohne Links zu folgen. null = fehlt. Link auf dem Weg = Fehler. */
    private BasicFileAttributes walk(Path target) throws IOException {
        Path rel = root.relativize(target), cur = root;
        BasicFileAttributes a = null;
        for (int i = 0; i < rel.getNameCount(); i++) {
            cur = cur.resolve(rel.getName(i));
            a = attrs(cur);
            if (a == null) return null;
            if (a.isSymbolicLink()) throw new IllegalArgumentException("Symlink auf dem Pfad");
            if (i < rel.getNameCount() - 1 && !a.isDirectory()) return null;
        }
        return a;
    }

    /** Legt fehlende Verzeichnisse einzeln mit 0700 an; Vorhandenes muss ein echtes Verzeichnis sein. */
    private void makeDirs(Path dir) throws IOException {
        Path rel = root.relativize(dir), cur = root;
        for (int i = 0; i < rel.getNameCount(); i++) {
            cur = cur.resolve(rel.getName(i));
            try {
                Files.createDirectory(cur, DIR_0700); // folgt keinem Link: existiert cur als Link → Exception
            } catch (FileAlreadyExistsException e) {
                BasicFileAttributes a = attrs(cur);
                if (a == null || a.isSymbolicLink() || !a.isDirectory())
                    throw new IllegalArgumentException("Symlink oder Datei auf dem Pfad");
            }
        }
    }

    private static BasicFileAttributes attrs(Path p) throws IOException {
        try { return Files.readAttributes(p, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS); }
        catch (NoSuchFileException e) { return null; }
    }

    // ---------------------------------------------------------------- Demo

    static InputStream bytes(String s) { return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8)); }

    static void rejects(Class<? extends Exception> type, IoRun r) {
        try { r.run(); } catch (Exception e) { assert type.isInstance(e) : e; return; }
        throw new AssertionError("nicht abgelehnt");
    }
    interface IoRun { void run() throws Exception; }

    public static void main(String[] args) throws Exception {
        Path base = Files.createTempDirectory("safe-storage-");
        try {
            Path root = base.resolve("root"), outside = Files.createDirectory(base.resolve("draussen"));
            SafeDiskStorage media = new SafeDiskStorage(root, "media");

            media.put("media/u1/a.txt", bytes("hallo"), 5);
            try (InputStream in = media.get("media/u1/a.txt")) { assert new String(in.readAllBytes()).equals("hallo"); }
            assert Files.getPosixFilePermissions(root.resolve("media/u1")).equals(PosixFilePermissions.fromString("rwx------"));

            // Fremdes Präfix, "..", Temp-Segment, Schrägstrich am Ende.
            rejects(IllegalArgumentException.class, () -> media.put("chat/x.txt", bytes("x"), 1));
            rejects(IllegalArgumentException.class, () -> media.put("media/../chat/x.txt", bytes("x"), 1));
            rejects(IllegalArgumentException.class, () -> media.get("media/u1/.tmp-abc.part"));
            rejects(IllegalArgumentException.class, () -> media.put("media/u1/", bytes("x"), 1));

            // Symlink in einem ZWISCHENverzeichnis: media/evil -> draussen. Weder lesen noch schreiben noch löschen.
            Files.writeString(outside.resolve("geheim.txt"), "geheim");
            Files.createSymbolicLink(root.resolve("media/evil"), outside);
            rejects(IllegalArgumentException.class, () -> media.get("media/evil/geheim.txt"));
            rejects(IllegalArgumentException.class, () -> media.put("media/evil/neu.txt", bytes("x"), 1));
            rejects(IllegalArgumentException.class, () -> media.delete("media/evil/geheim.txt"));
            assert Files.exists(outside.resolve("geheim.txt")) && !Files.exists(outside.resolve("neu.txt"));

            // Symlink als letzte Komponente: put schreibt nicht durch.
            Files.createSymbolicLink(root.resolve("media/u1/link.txt"), outside.resolve("geheim.txt"));
            rejects(IllegalArgumentException.class, () -> media.put("media/u1/link.txt", bytes("x"), 1));
            assert Files.readString(outside.resolve("geheim.txt")).equals("geheim");

            // Größe passt nicht → altes Ziel bleibt, keine Temp-Reste. Long.MAX_VALUE läuft nicht über.
            rejects(IOException.class, () -> media.put("media/u1/a.txt", bytes("zu lang"), 3));
            rejects(IOException.class, () -> media.put("media/u1/a.txt", bytes("kurz"), Long.MAX_VALUE));
            assert Files.readString(root.resolve("media/u1/a.txt")).equals("hallo");
            try (Stream<Path> s = Files.list(root.resolve("media/u1"))) {
                assert s.noneMatch(p -> p.getFileName().toString().startsWith(TMP));
            }

            media.delete("media/u1/a.txt");
            media.delete("media/u1/a.txt"); // zweimal ok
            rejects(FileNotFoundException.class, () -> media.get("media/u1/a.txt"));
            System.out.println("ok");
        } finally {
            try (Stream<Path> s = Files.walk(base)) {
                for (Path p : s.sorted(Comparator.reverseOrder()).toList()) Files.delete(p); // walk folgt keinen Links
            }
        }
    }
}

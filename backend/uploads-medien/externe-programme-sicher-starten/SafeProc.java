/*
 * Externe Programme (ffmpeg, vips) sicher auf fremden Dateien starten
 * Wozu:      Hochgeladene Medien werden mit vips oder ffmpeg umgewandelt. Eine präparierte Datei darf dabei
 *            weder eine Shell erreichen noch Secrets aus der Umgebung lesen, ewig laufen oder Kindprozesse
 *            zurücklassen. Außerdem muss der Aufrufer wissen, wer schuld ist: die Datei (ablehnen) oder die
 *            Umgebung (Job wiederholen). Sonst läuft eine kaputte Datei als Retry-Schleife ewig weiter.
 * Ablauf:    1. acquire(): faire Semaphore, höchstens N Umwandlungen gleichzeitig (ein Platz pro Job).
 *            2. run(): ProcessBuilder nur mit Argumentliste (keine Shell), stdin = /dev/null, stdout und
 *               stderr in Temp-Dateien im Arbeitsordner (gelesen werden höchstens 64 KiB).
 *            3. Umgebung leeren, nur PATH, LANG=C und HOME=Arbeitsordner setzen (dazu
 *               VIPS_BLOCK_UNTRUSTED=1). Datenbank-Passwort, API-Keys usw. landen nie im Kindprozess.
 *            4. Zeitlimit: erst alle descendants() töten, dann den Prozess selbst. Umgekehrt würden die
 *               Enkel zu Waisen (Elternprozess init) und wären über descendants() nicht mehr zu finden.
 *            5. Ergebnis: Exit 0 -> stdout. Exit ungleich 0 oder Zeitlimit -> FileFailed (Datei ablehnen).
 *               Exit 129..159 (= 128 + Signal, z. B. 137 = SIGKILL durch den OOM-Killer) oder Programm
 *               nicht startbar -> EnvFailure (RuntimeException, Job wiederholen).
 * Rezeptur:  (die Argumente sind nur Konstanten, Zahlen aus der Config und Pfade im Arbeitsordner)
 *            Foto:  vipsheader -f vips-loader in  -> nur jpegload, pngload, webpload zulassen (kein SVG, PDF,
 *                   TIFF, Magick); vipsheader -f width/height gegen eine Pixel-Grenze (Dekompressionsbombe);
 *                   vipsthumbnail -s 1600x1600> --path=out.webp[Q=80,keep=none] in
 *                   ('>' = nur verkleinern, keep=none entfernt EXIF/GPS, die EXIF-Drehung wird vorher angewendet).
 *            Video: ffmpeg -nostdin -protocol_whitelist file -format_whitelist mov,mp4,m4a,3gp,3g2,mj2,matroska,webm
 *                   -fflags +bitexact -i in ... -map 0:<idx> -map_metadata -1 -map_metadata:s:v -1
 *                   -map_metadata:s:a -1 -map_chapters -1 -flags:v +bitexact -flags:a +bitexact out.webm
 *                   Ohne -format_whitelist liest ffmpeg hinter gültigen Magic Bytes auch concat/hls und damit
 *                   beliebige lokale Dateien. Dasselbe gilt für ffprobe. Ein Eintrag trifft alle Aliase.
 *                   -map_metadata -1 allein lässt Stream-Tags (Titel, Sprache, Handler) stehen.
 *            Fallen: -fs (Größengrenze) schneidet bei Matroska/WebM nicht zuverlässig ab -> Ausgabegröße danach
 *                   selbst prüfen. Ein Exit 129..159 von ffmpeg selbst gilt hier auch als Signal.
 *                   Kein Speicherlimit: dafür prlimit (RLIMIT_AS) oder cgroups (systemd MemoryMax) im Betrieb.
 *                   Eine Datei, die ffmpeg jedes Mal abstürzen lässt, ist ein ewiger Retry: Versuche zählen und
 *                   ab dem vierten ablehnen. Arbeitsordner pro Job anlegen und danach rekursiv löschen.
 * Herkunft:  YourBrand.Java: mod-media/src/main/java/yb/mod/media/Proc.java, MediaTranscoder.java (photo, video,
 *            ffmpegBase, outputOptions), docs/decisions.md (2026-12-06 media Transkodierung)
 * Braucht:   JDK 25, ein Unix mit sh, sleep, env, head. Für "medien" zusätzlich vips und ffmpeg/ffprobe.
 * Starten:   java -ea SafeProc.java          (Prozess-Demo)
 *            java -ea SafeProc.java medien   (zusätzlich die Rezeptur mit vips und ffmpeg)
 * Geprüft:   ja, am 2026-12-07 mit java -ea SafeProc.java medien (OpenJDK 25.0.5, vips 8.18.3, ffmpeg 8.1.3)
 */
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

public class SafeProc {

    static final int MAX_OUTPUT = 64 * 1024;

    /** Die Datei ist schuld (Exit ungleich 0, Zeitlimit): ablehnen. code enthält nie Dateiinhalt. */
    static final class FileFailed extends Exception {
        final String code;
        FileFailed(String code) { super(code); this.code = code; }
    }

    /** Die Umgebung ist schuld (nicht startbar, Signal): nicht ablehnen, Job wiederholen. */
    static final class EnvFailure extends RuntimeException {
        EnvFailure(String msg) { super(msg); }
    }

    private final long timeoutMillis;
    private final Semaphore permits;

    SafeProc(long timeoutMillis, int maxParallel) {
        this.timeoutMillis = timeoutMillis;
        this.permits = new Semaphore(maxParallel, true); // fair: wer zuerst wartet, kommt zuerst dran
    }

    interface Permit extends AutoCloseable { @Override void close(); }

    Permit acquire() throws InterruptedException {
        permits.acquire();
        return permits::release;
    }

    String run(Path workDir, List<String> argv) throws FileFailed {
        Path out, err;
        try {
            out = Files.createTempFile(workDir, "stdout-", ".txt");
            err = Files.createTempFile(workDir, "stderr-", ".txt");
        } catch (IOException e) {
            throw new EnvFailure("Arbeitsordner nicht beschreibbar");
        }
        ProcessBuilder pb = new ProcessBuilder(argv); // Liste: kein Shell-Quoting, keine Injektion
        pb.directory(workDir.toFile());
        pb.redirectInput(ProcessBuilder.Redirect.from(new File("/dev/null")));
        pb.redirectOutput(out.toFile()); // Dateien statt Pipes: eine volle Pipe ließe den Prozess hängen
        pb.redirectError(err.toFile());
        Map<String, String> env = pb.environment();
        String path = env.get("PATH");
        env.clear();
        env.put("PATH", path == null ? "/usr/local/bin:/usr/bin:/bin" : path);
        env.put("LANG", "C");
        env.put("HOME", workDir.toString());
        env.put("VIPS_BLOCK_UNTRUSTED", "1"); // libvips: unsichere Lader (z. B. Magick) sperren
        Process p;
        try {
            p = pb.start();
        } catch (IOException e) {
            throw new EnvFailure(argv.get(0) + " nicht startbar"); // fehlt oder nicht ausführbar
        }
        try {
            if (!p.waitFor(timeoutMillis, TimeUnit.MILLISECONDS)) {
                kill(p);
                throw new FileFailed("timeout");
            }
        } catch (InterruptedException e) {
            kill(p);
            Thread.currentThread().interrupt();
            throw new EnvFailure("unterbrochen");
        }
        int exit = p.exitValue();
        if (exit >= 129 && exit <= 159) throw new EnvFailure(argv.get(0) + " durch Signal beendet (Exit " + exit + ")");
        if (exit != 0) throw new FileFailed("exit");
        try (InputStream in = Files.newInputStream(out)) {
            return new String(in.readNBytes(MAX_OUTPUT), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new EnvFailure("Ausgabe nicht lesbar");
        }
    }

    private static void kill(Process p) {
        p.descendants().forEach(ProcessHandle::destroyForcibly); // erst die Kinder
        p.destroyForcibly();
        try { p.waitFor(5, TimeUnit.SECONDS); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    // ---- Demo -------------------------------------------------------------------------------------
    public static void main(String[] args) throws Exception {
        Path work = Files.createTempDirectory("safeproc-");
        SafeProc proc = new SafeProc(1000, 2);
        try (Permit ignored = proc.acquire()) {
            assert proc.run(work, List.of("echo", "hallo")).equals("hallo\n");

            // Kind im Hintergrund: Zeitlimit muss Eltern UND Kind beenden.
            long t0 = System.nanoTime();
            String code = failCode(() -> proc.run(work, List.of("sh", "-c", "sleep 30 & echo $! > child.pid; wait")));
            assert code.equals("timeout") : code;
            assert System.nanoTime() - t0 < TimeUnit.SECONDS.toNanos(5);
            long child = Long.parseLong(Files.readString(work.resolve("child.pid")).strip());
            assert ProcessHandle.of(child).map(ProcessHandle::isAlive).orElse(false) == false : "Kind lebt noch";

            assert failCode(() -> proc.run(work, List.of("false"))).equals("exit"); // Datei schuld
            assert envFails(() -> proc.run(work, List.of("sh", "-c", "kill -9 $$"))); // Exit 137: Umgebung schuld
            assert envFails(() -> proc.run(work, List.of("/gibt/es/nicht")));

            // Nur die erlaubten Variablen kommen im Kindprozess an.
            List<String> names = new ArrayList<>();
            for (String line : proc.run(work, List.of("env")).split("\n")) names.add(line.split("=", 2)[0]);
            names.sort(null);
            assert names.equals(List.of("HOME", "LANG", "PATH", "VIPS_BLOCK_UNTRUSTED")) : names;

            // Ausgabe wird bei 64 KiB abgeschnitten.
            assert proc.run(work, List.of("head", "-c", "200000", "/dev/zero")).length() == MAX_OUTPUT;

            // Argument mit Shell-Zeichen bleibt ein Argument.
            assert proc.run(work, List.of("echo", "$(id); rm -rf /")).equals("$(id); rm -rf /\n");
        }
        if (Arrays.asList(args).contains("medien")) medien(new SafeProc(30_000, 1), work);
        try (var files = Files.walk(work)) {
            files.sorted((a, b) -> b.compareTo(a)).forEach(f -> f.toFile().delete());
        }
        System.out.println("ok");
    }

    /** Rezeptur aus dem Kopf mit echten Programmen. */
    static void medien(SafeProc proc, Path w) throws Exception {
        String in = w.resolve("in.jpg").toString();
        proc.run(w, List.of("vips", "black", in, "2000", "1000"));
        assert proc.run(w, List.of("vipsheader", "-f", "vips-loader", in)).strip().equals("jpegload");
        String svg = w.resolve("x.svg").toString();
        Files.writeString(Path.of(svg), "<svg xmlns='http://www.w3.org/2000/svg' width='9' height='9'/>");
        // Ohne VIPS_BLOCK_UNTRUSTED meldet vipsheader "svgload" (nicht in der Liste), mit ist es kein Format.
        assert failCode(() -> proc.run(w, List.of("vipsheader", "-f", "vips-loader", svg))).equals("exit");
        String out = w.resolve("out.webp").toString();
        proc.run(w, List.of("vipsthumbnail", "-s", "1600x1600>", "--path=" + out + "[Q=80,keep=none]", in));
        assert proc.run(w, List.of("vipsheader", "-f", "width", out)).strip().equals("1600");

        String src = w.resolve("src.mp4").toString();
        proc.run(w, List.of("ffmpeg", "-nostdin", "-y", "-loglevel", "error", "-f", "lavfi", "-i",
                "testsrc=size=160x120:duration=1", "-metadata", "title=Geheim", "-metadata:s:v", "handler_name=Geheim",
                src));
        String meta = "-show_entries";
        assert proc.run(w, List.of("ffprobe", "-v", "error", meta, "format_tags:stream_tags", src)).contains("Geheim");
        String webm = w.resolve("out.webm").toString();
        proc.run(w, List.of("ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error",
                "-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
                "-fflags", "+bitexact", "-i", src, "-t", "1.000", "-c:v", "libvpx-vp9", "-b:v", "200k", "-map", "0:0",
                "-map_metadata", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1", "-map_chapters", "-1",
                "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", webm));
        String probe = proc.run(w, List.of("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                "-format_whitelist", "matroska,webm", "-show_entries", "format=format_name:format_tags:stream_tags",
                "-of", "default", webm));
        assert probe.contains("matroska,webm") && !probe.contains("Geheim") : probe;
        // Eine concat-Liste namens .mp4: ohne -format_whitelist liest ffprobe die verlinkte Datei (concat
        // erlaubt im Standard nur relative Namen, das reicht für Dateien im selben Ordner), mit Whitelist nicht.
        Path list = w.resolve("list.mp4");
        Files.writeString(list, "ffconcat version 1.0\nfile src.mp4\n");
        assert proc.run(w, List.of("ffprobe", "-v", "error", "-protocol_whitelist", "file", meta, "format=format_name",
                list.toString())).contains("format_name=concat");
        assert failCode(() -> proc.run(w, List.of("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm", list.toString()))).equals("exit");
        System.out.println("medien ok");
    }

    static final Set<String> PHOTO_LOADERS = Set.of("jpegload", "pngload", "webpload");

    interface Call { String call() throws FileFailed; }

    static String failCode(Call c) {
        try { c.call(); return "kein Fehler"; } catch (FileFailed e) { return e.code; }
    }

    static boolean envFails(Call c) {
        try { c.call(); return false; } catch (EnvFailure e) { return true; } catch (FileFailed e) { return false; }
    }
}

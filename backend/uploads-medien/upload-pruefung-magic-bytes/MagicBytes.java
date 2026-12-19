/*
 * Upload-Typ aus den ersten 64 Bytes: Foto, Audio, Video (Variante 4: Java, ohne Abhängigkeiten)
 * Wozu:      Dateiname und Content-Type kommen vom Client. Hier entscheidet der Server aus der gewünschten Art
 *            (photo, audio, video) und den ersten Bytes, ob er die Datei annimmt und welchen MIME-Typ sie
 *            später bei der Auslieferung bekommt. Passt der Inhalt nicht zur Art, gibt es 415.
 * Ablauf:    1. head = body.readNBytes(64). Eine "zu groß"-Exception des Streams nicht fangen (-> 413).
 *            2. detect(kind, head): Container erkennen und gegen die Art prüfen.
 *               photo: JPEG (FF D8 FF), PNG (89 PNG \r\n 1A \n), WebP (RIFF....WEBP; RIFF/WAVE nicht).
 *               audio: MP3 (ID3 oder Frame-Sync FF Ex), Ogg (OggS), M4A (ftyp mit Brand "M4A "), WebM (EBML).
 *               video: ftyp mit Brand isom/iso2/mp41/mp42/avc1/"M4V " -> mp4, "qt  " -> quicktime, WebM (EBML).
 *               HEIC/HEIF (ftyp heic, heix, hevc, heim, heis, mif1, msf1) wird bewusst abgelehnt: braucht
 *               einen eigenen Decoder mit Patentfragen und viel Angriffsfläche. Clients wandeln vorher in JPEG.
 *               AVIF (ftyp avif) fällt ebenso durch, weil nur bekannte Brands zählen.
 *            3. withHead(head, body): SequenceInputStream setzt den Kopf wieder vor den Rest, gespeichert wird
 *               die ganze Datei ohne Puffern im Speicher.
 * Grenzen:   Magic Bytes sagen nur, welcher Container vorne steht. Hinter einem gültigen Kopf kann alles
 *            folgen (Polyglot-Dateien, ffmpeg-concat). Deshalb danach immer neu kodieren, mit Loader- bzw.
 *            Demuxer-Whitelist (siehe backend/uploads-medien/externe-programme-sicher-starten/). Der
 *            MP3-Frame-Sync ist schwach (11 Bits); er trifft auch Zufallsdaten, ffprobe muss es bestätigen.
 *            EBML trifft auch Matroska (.mkv); der Unterschied steht erst im DocType weiter hinten.
 * Herkunft:  YourBrand.Java: mod-media/src/main/java/yb/mod/media/MagicBytes.java, MagicBytesTest.java,
 *            MediaUploads.java (store: readNBytes, 415, SequenceInputStream)
 * Braucht:   JDK 25, sonst nichts
 * Starten:   java -ea MagicBytes.java                     (Demo mit Prüfungen)
 *            java -ea MagicBytes.java photo bild.jpg ...  (echte Dateien prüfen, Paare aus Art und Pfad)
 * Geprüft:   ja, am 2026-12-07 mit java -ea MagicBytes.java (OpenJDK 25.0.5) und mit echten Dateien aus
 *            ffmpeg 8.1.3 (jpg, png, webp, mp3, ogg, m4a, webm, mp4, mov erkannt; wav als Foto, mp4 als Audio,
 *            m4a als Video abgelehnt) und vips 8.18.3 (AVIF abgelehnt; echtes HEIC ließ sich lokal nicht
 *            erzeugen, kein HEVC-Encoder, nur die Brands aus dem Test)
 */
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;
import java.util.Set;

public class MagicBytes {

    static final int HEAD = 64;
    private static final Set<String> VIDEO_BRANDS = Set.of("isom", "iso2", "mp41", "mp42", "avc1", "M4V ", "qt  ");

    /** MIME-Typ für die Auslieferung, leer bei unbekanntem Container oder falscher Art. */
    static Optional<String> detect(String kind, byte[] h) {
        return switch (kind) {
            case "photo" -> photo(h);
            case "audio" -> audio(h);
            case "video" -> video(h);
            default -> Optional.empty();
        };
    }

    private static Optional<String> photo(byte[] h) {
        if (starts(h, 0xFF, 0xD8, 0xFF)) return Optional.of("image/jpeg");
        if (starts(h, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)) return Optional.of("image/png");
        if (ascii(h, 0, "RIFF") && ascii(h, 8, "WEBP")) return Optional.of("image/webp");
        return Optional.empty(); // HEIC/HEIF absichtlich nicht
    }

    private static Optional<String> audio(byte[] h) {
        if (ascii(h, 0, "ID3") || (h.length >= 2 && (h[0] & 0xFF) == 0xFF && (h[1] & 0xE0) == 0xE0)) {
            return Optional.of("audio/mpeg");
        }
        if (ascii(h, 0, "OggS")) return Optional.of("audio/ogg");
        if (isFtyp(h) && "M4A ".equals(brand(h))) return Optional.of("audio/mp4");
        if (starts(h, 0x1A, 0x45, 0xDF, 0xA3)) return Optional.of("audio/webm");
        return Optional.empty();
    }

    private static Optional<String> video(byte[] h) {
        if (isFtyp(h)) {
            String b = brand(h);
            if ("qt  ".equals(b)) return Optional.of("video/quicktime");
            return VIDEO_BRANDS.contains(b) ? Optional.of("video/mp4") : Optional.empty();
        }
        if (starts(h, 0x1A, 0x45, 0xDF, 0xA3)) return Optional.of("video/webm");
        return Optional.empty();
    }

    private static boolean isFtyp(byte[] h) { return ascii(h, 4, "ftyp") && h.length >= 12; }

    private static String brand(byte[] h) { return new String(h, 8, 4, StandardCharsets.ISO_8859_1); }

    private static boolean starts(byte[] h, int... p) {
        if (h.length < p.length) return false;
        for (int i = 0; i < p.length; i++) if ((h[i] & 0xFF) != p[i]) return false;
        return true;
    }

    private static boolean ascii(byte[] h, int off, String s) {
        if (h.length < off + s.length()) return false;
        for (int i = 0; i < s.length(); i++) if (h[off + i] != (byte) s.charAt(i)) return false;
        return true;
    }

    /** Den gelesenen Kopf wieder vor den restlichen Stream setzen. */
    static InputStream withHead(byte[] head, InputStream rest) {
        return new SequenceInputStream(new ByteArrayInputStream(head), rest);
    }

    // ---- Demo -------------------------------------------------------------------------------------
    public static void main(String[] args) throws IOException {
        if (args.length > 0) {
            for (int i = 0; i + 1 < args.length; i += 2) {
                byte[] h;
                try (InputStream in = Files.newInputStream(Path.of(args[i + 1]))) { h = in.readNBytes(HEAD); }
                System.out.println(args[i] + " " + args[i + 1] + " -> " + detect(args[i], h).orElse("abgelehnt"));
            }
            return;
        }
        byte[] jpeg = bytes(0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10);
        byte[] png = bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0);
        byte[] webm = bytes(0x1A, 0x45, 0xDF, 0xA3, 0x9F);
        byte[] ogg = latin("OggS\0\2");
        assert is("photo", jpeg, "image/jpeg") && is("photo", png, "image/png");
        assert is("photo", latin("RIFF\0\0\0\0WEBPVP8 "), "image/webp");
        assert is("photo", latin("RIFF\0\0\0\0WAVEfmt "), null) : "RIFF ohne WEBP";
        for (String b : new String[]{"heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"}) {
            assert is("photo", ftyp(b), null) && is("video", ftyp(b), null) && is("audio", ftyp(b), null) : b;
        }
        assert is("audio", latin("ID3\4\0"), "audio/mpeg") && is("audio", bytes(0xFF, 0xFB, 0x90), "audio/mpeg");
        assert is("audio", ogg, "audio/ogg") && is("audio", ftyp("M4A "), "audio/mp4");
        assert is("audio", webm, "audio/webm") && is("audio", ftyp("isom"), null);
        for (String b : new String[]{"isom", "iso2", "mp41", "mp42", "avc1", "M4V "}) assert is("video", ftyp(b), "video/mp4");
        assert is("video", ftyp("qt  "), "video/quicktime") && is("video", webm, "video/webm");
        assert is("video", ftyp("M4A "), null) && is("video", ogg, null);
        assert is("audio", png, null) && is("video", jpeg, null) && is("photo", webm, null) : "Art muss passen";
        assert is("photo", new byte[0], null) && is("video", latin("\0\0\0\u0018ftyp"), null) : "zu kurz";
        assert is("dokument", jpeg, null);
        assert is("photo", latin("<svg xmlns=\"http://www.w3.org/2000/svg\">"), null);

        // Kopf lesen, prüfen, wieder voranstellen: gespeichert wird die vollständige Datei.
        byte[] file = new byte[1000];
        System.arraycopy(png, 0, file, 0, png.length);
        for (int i = png.length; i < file.length; i++) file[i] = (byte) i;
        InputStream body = new ByteArrayInputStream(file);
        byte[] head = body.readNBytes(HEAD);
        assert detect("photo", head).orElseThrow().equals("image/png");
        assert java.util.Arrays.equals(withHead(head, body).readAllBytes(), file);
        System.out.println("ok");
    }

    static boolean is(String kind, byte[] h, String mime) { return detect(kind, h).equals(Optional.ofNullable(mime)); }

    static byte[] bytes(int... b) {
        byte[] out = new byte[b.length];
        for (int i = 0; i < b.length; i++) out[i] = (byte) b[i];
        return out;
    }

    static byte[] latin(String s) { return s.getBytes(StandardCharsets.ISO_8859_1); }

    static byte[] ftyp(String brand) {
        byte[] out = new byte[32];
        byte[] f = latin("\0\0\0\u0018ftyp" + brand);
        System.arraycopy(f, 0, out, 0, f.length);
        return out;
    }
}

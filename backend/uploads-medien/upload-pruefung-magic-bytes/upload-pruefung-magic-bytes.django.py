"""
Upload nach Inhalt prüfen: Bild neu kodieren, Audio per ffprobe, Bildhash-Sperrliste
(Variante 3 von 3, Herkunft Django; siehe auch .nestjs.ts und .nestjs-worker.ts)

Wozu:      Strenger als reine Magic Bytes: ein Bild gilt erst als Bild, wenn Pillow es öffnen kann, und
           gespeichert wird nie die hochgeladene Datei, sondern eine neu kodierte. Damit verschwinden EXIF/GPS
           und alles, was an die Datei angehängt war. Audio beurteilt ffprobe nach Container, Codec und Dauer.
           Jedes Bild bekommt einen 64-Bit-Differenzhash (dHash), über den gesperrte Bilder wiedererkannt werden.
Ablauf:    1. Middleware: zu großes `Content-Length` ablehnen, bevor das Framework den Body liest.
           2. Größe der Datei prüfen, dann Bytes lesen. Dateiname und Endung des Clients werden nie angesehen.
           3. Bild? Pillow öffnet (Dekompressionsbombe = Fehler), Format muss JPEG/PNG/WebP sein, EXIF-Drehung
              einrechnen, verkleinern, als WebP neu speichern, dHash bilden.
           4. Sonst Audio? ffprobe auf eine lokale Temp-Datei: genau ein Audio-Stream, erlaubtes Paar
              (Container, Codec), Dauer unter dem Limit. Fehlt die Dauer, aus dem letzten Paket rechnen.
           5. Weder noch -> ablehnen. Bildhash auf der Sperrliste -> ablehnen.
           6. Unter zufälligem Namen speichern: erst `.part` schreiben, dann umbenennen.
Herkunft:  eigenes Projekt (privat): backend/media/services.py, backend/media/middleware.py,
           backend/tests/test_media_upload.py, backend/tests/media_files.py
Braucht:   Pillow (geprüft mit 12.3.0), ffprobe und für die Demo ffmpeg im PATH, Python 3.13.
           Django selbst wird nicht gebraucht: die Middleware hat nur die Django-Form (get_response -> middleware).
Starten:   python3 upload-pruefung-magic-bytes.django.py
Geprüft:   ja, am 2026-11-15 mit python3 upload-pruefung-magic-bytes.django.py (ohne Django; Middleware mit
           nachgebautem Request-Objekt)
"""

import io
import json
import secrets
import subprocess
import tempfile
import warnings
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

MB = 1024 * 1024
MAX_UPLOAD_BYTES = 8 * MB
MAX_IMAGE_EDGE = 1600
MAX_AUDIO_SECONDS = 60
IMAGE_FORMATS = {"JPEG", "PNG", "WEBP"}  # was Pillow erkannt hat, nicht was der Client behauptet
# (Container laut ffprobe, Codec) -> Endung. Genau die Paare, die Browser aufnehmen (MediaRecorder).
AUDIO_TYPES = {("webm", "opus"): "webm", ("ogg", "opus"): "ogg", ("mp4", "aac"): "m4a"}


class UploadError(Exception):
    """code: media_too_large | media_invalid | media_too_long | media_blocked"""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass
class Stored:
    path: str
    kind: str  # image | audio
    size_bytes: int
    fields: dict = field(default_factory=dict)  # width/height/image_hash bzw. duration_ms


# ---------------------------------------------------------------- 1. Middleware
def upload_size_limit(get_response, upload_path="/api/v1/media"):
    """Django-Middleware. Django liest einen Multipart-Body erst beim Zugriff auf request.FILES; wer vorher
    antwortet, hat ihn nie im Speicher oder auf der Platte. Content-Length kann fehlen oder falsch sein,
    deshalb ersetzt das die Prüfung in upload() nicht (und der Reverse Proxy sollte zusätzlich begrenzen)."""

    def middleware(request):
        if request.method == "POST" and request.path.rstrip("/") == upload_path:
            try:
                length = int(request.META.get("CONTENT_LENGTH") or 0)
            except ValueError:
                length = 0
            # Etwas Luft: Content-Length zählt den ganzen Multipart-Rahmen mit, nicht nur die Datei.
            if length > MAX_UPLOAD_BYTES + 64 * 1024:
                return {"status": 413, "error": "media_too_large"}  # in Django: JsonResponse(..., status=413)
        return get_response(request)

    return middleware


# ---------------------------------------------------------------- 3. Bild
def dhash(image: Image.Image) -> int:
    """64-Bit-Differenzhash als SIGNED Zahl (passt in eine bigint-Spalte).

    Auf 9x8 Graustufen verkleinern, in jeder Zeile jeden Pixel mit dem rechten Nachbarn vergleichen:
    8 Zeilen x 8 Vergleiche = 64 Bit. Der Hash hängt nur vom Helligkeitsverlauf ab und übersteht deshalb
    Skalieren und Neukodieren, an dem ein SHA-256 der Datei sofort scheitert."""
    gray = image.convert("L").resize((9, 8), Image.Resampling.LANCZOS)
    px = gray.tobytes()
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (px[row * 9 + col] > px[row * 9 + col + 1])
    # PostgreSQL kennt kein unsigned bigint: obere Hälfte ins Negative klappen (Zweierkomplement).
    return bits - (1 << 64) if bits >= 1 << 63 else bits


def hash_bytes(image_hash: int) -> bytes:
    """Rückweg: signed -> 8 Bytes, die Form, in der die Sperrliste Hashes hält."""
    return (image_hash % (1 << 64)).to_bytes(8, "big")


def hamming(a: int, b: int) -> int:
    """Anzahl unterschiedlicher Bits. Das Original vergleicht exakt; wer auch leicht veränderte Kopien
    fangen will, sperrt ab einem Abstand von etwa <= 5 (kostet dann eine Suche statt eines Index-Treffers)."""
    return ((a ^ b) % (1 << 64)).bit_count()


def check_image(raw: bytes):
    """(bytes, 'webp', fields) für JPEG/PNG/WebP, None wenn es gar kein Bild ist."""
    try:
        with warnings.catch_warnings():
            # Pillow WARNT nur, wenn ein Bild mehr als ~89 Mio. Pixel hätte (ein paar KB PNG können beim
            # Dekodieren Gigabytes belegen) und wirft erst beim Doppelten. Die Warnung zum Fehler machen.
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            image = Image.open(io.BytesIO(raw))
            if image.format not in IMAGE_FORMATS:
                raise UploadError("media_invalid")  # echtes Bild, aber z. B. BMP, TIFF, ICO, GIF
            # Handyfotos liegen oft quer und tragen die Drehung nur im EXIF. Das EXIF fällt gleich weg,
            # also vorher in die Pixel einrechnen, sonst liegt das Bild danach auf der Seite.
            image = ImageOps.exif_transpose(image)
            image.thumbnail((MAX_IMAGE_EDGE, MAX_IMAGE_EDGE))  # verkleinert nur, behält das Seitenverhältnis
            if image.mode not in ("RGB", "RGBA"):
                image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            out = io.BytesIO()
            # Neue Datei aus den Pixeln: keine Metadaten, keine angehängten Fremddaten überleben.
            image.save(out, "WEBP", quality=85)
    except (UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        return None  # kein (zulässiges) Bild; der Aufrufer versucht es als Audio
    except OSError as exc:  # als Bild erkannt, aber abgeschnitten oder kaputt
        raise UploadError("media_invalid") from exc
    width, height = image.size
    return out.getvalue(), "webp", {"width": width, "height": height, "image_hash": dhash(image)}


# ---------------------------------------------------------------- 4. Audio
def _ffprobe(raw: bytes, *args: str) -> dict | None:
    """ffprobe auf eine lokale Temp-Datei. None bei jedem Fehler."""
    with tempfile.NamedTemporaryFile(suffix=".bin") as f:
        f.write(raw)
        f.flush()
        try:
            result = subprocess.run(
                # -protocol_whitelist file + "file:"-Präfix: Playlists (HLS, concat) in der hochgeladenen
                # Datei könnten ffprobe sonst dazu bringen, URLs abzurufen oder andere lokale Dateien zu lesen.
                ["ffprobe", "-v", "error", "-protocol_whitelist", "file"]
                + list(args or ("-show_entries", "format=format_name,duration:stream=codec_type,codec_name"))
                + ["-of", "json", f"file:{f.name}"],
                capture_output=True,
                timeout=10,  # präparierte Dateien können den Parser sehr lange beschäftigen
                check=False,
            )
        except subprocess.TimeoutExpired:
            return None
    if result.returncode != 0:
        return None
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError:
        return None


def _packet_duration_ms(raw: bytes) -> int | None:
    """Ende des letzten Audiopakets (pts + Dauer), wenn der Container keine Dauer nennt."""
    probe = _ffprobe(raw, "-select_streams", "a:0", "-show_entries", "packet=pts_time,duration_time")
    ends = [
        float(p["pts_time"]) + float(p.get("duration_time") or 0)
        for p in (probe or {}).get("packets", [])
        if p.get("pts_time") not in (None, "N/A")
    ]
    return round(max(ends) * 1000) if ends else None


def check_audio(raw: bytes):
    """(bytes, ext, fields) für erlaubte Audio-Dateien, None wenn es keine ist."""
    probe = _ffprobe(raw)
    if probe is None:
        return None
    streams = probe.get("streams", [])
    # Genau ein Stream und der ist Audio: ein Video mit Tonspur ist kein Sprachmemo.
    if len(streams) != 1 or streams[0].get("codec_type") != "audio":
        return None
    # format_name ist eine Liste ("matroska,webm" oder "mov,mp4,m4a,3gp,3g2,mj2").
    containers = probe.get("format", {}).get("format_name", "").split(",")
    codec = streams[0].get("codec_name")
    ext = next((e for (c, k), e in AUDIO_TYPES.items() if c in containers and k == codec), None)
    if ext is None:
        return None
    try:
        duration_ms = round(float(probe["format"]["duration"]) * 1000)
    except (KeyError, ValueError):
        # Aufnahmen aus dem Browser (gestreamtes WebM) haben keine Dauer im Kopf. Ohne diesen Umweg würde
        # jede Sprachnachricht abgelehnt oder das Limit wäre wirkungslos.
        duration_ms = _packet_duration_ms(raw)
        if duration_ms is None:
            return None
    if duration_ms > MAX_AUDIO_SECONDS * 1000:
        raise UploadError("media_too_long")
    return raw, ext, {"duration_ms": duration_ms}  # Audio bleibt wie hochgeladen, nur geprüft


# ---------------------------------------------------------------- 2./5./6. Upload
def upload(raw_file, media_root: Path, banned_hashes: set[bytes], context: str = "profile") -> Stored:
    """raw_file: Objekt mit .size und .read() (Djangos UploadedFile). `context` kommt aus einer festen Auswahl
    des Servers (vorher gegen die erlaubten Werte prüfen), nie frei vom Client: er wird Teil des Pfads."""
    if raw_file.size > MAX_UPLOAD_BYTES:
        raise UploadError("media_too_large")
    raw = raw_file.read()
    image = check_image(raw)
    data, ext, fields = image or check_audio(raw) or (None, None, None)
    if data is None:
        raise UploadError("media_invalid")
    if image and hash_bytes(fields["image_hash"]) in banned_hashes:
        raise UploadError("media_blocked")

    path = f"{context}/{secrets.token_hex(16)}.{ext}"  # Endung aus der Prüfung, Name zufällig
    target = media_root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    # Erst .part, dann umbenennen: rename ist atomar, niemand liest je eine halb geschriebene Datei.
    tmp = target.with_suffix(".part")
    tmp.write_bytes(data)
    tmp.replace(target)
    return Stored(path=path, kind="image" if image else "audio", size_bytes=len(data), fields=fields)


# ---------------------------------------------------------------- Demo
if __name__ == "__main__":

    class FakeUpload:  # steht für Djangos UploadedFile
        def __init__(self, data: bytes):
            self.size = len(data)
            self._data = data

        def read(self) -> bytes:
            return self._data

    def picture(fmt: str, size=(400, 300), exif_orientation: int | None = None) -> bytes:
        # Weicher Verlauf statt einfarbig, damit der dHash etwas zu vergleichen hat.
        img = Image.radial_gradient("L").resize(size).convert("RGB")
        out = io.BytesIO()
        exif = Image.Exif()
        if exif_orientation:
            exif[0x0112] = exif_orientation
            exif[0x010F] = "SecretCameraMaker"
        img.save(out, fmt, exif=exif)
        return out.getvalue()

    def sine(seconds: float, *codec_args: str) -> bytes:
        return subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", *codec_args, "-"],
            capture_output=True, check=True,
        ).stdout

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        banned: set[bytes] = set()

        # Bild: der Dateiname spielt keine Rolle, gespeichert wird immer neu kodiertes WebP.
        jpeg = picture("JPEG", exif_orientation=6)  # 6 = um 90 Grad gedreht aufgenommen
        stored = upload(FakeUpload(jpeg), root, banned)
        assert stored.kind == "image" and stored.path.endswith(".webp")
        saved = Image.open(root / stored.path)
        assert saved.format == "WEBP"
        assert saved.size == (300, 400), "EXIF-Drehung eingerechnet"
        assert not saved.getexif() and b"SecretCameraMaker" not in (root / stored.path).read_bytes()
        assert not list(root.rglob("*.part"))

        # Zu großes Bild wird verkleinert.
        big = upload(FakeUpload(picture("PNG", size=(4000, 1000))), root, banned)
        assert (big.fields["width"], big.fields["height"]) == (1600, 400)

        # dHash: signed, übersteht Skalieren + Neukodieren, unterscheidet ein anderes Bild.
        h1 = dhash(Image.open(io.BytesIO(picture("PNG"))))
        h2 = dhash(Image.open(io.BytesIO(picture("JPEG", size=(200, 150)))))
        other = dhash(Image.new("RGB", (64, 64)).resize((9, 8)))
        assert -(1 << 63) <= h1 < 1 << 63 and len(hash_bytes(h1)) == 8
        assert int.from_bytes(hash_bytes(-1), "big") == (1 << 64) - 1
        assert hamming(h1, h2) <= 6, hamming(h1, h2)
        assert hamming(h1, other) > 6

        # Sperrliste: dasselbe Bild noch einmal hochgeladen wird abgelehnt.
        banned.add(hash_bytes(stored.fields["image_hash"]))
        try:
            upload(FakeUpload(jpeg), root, banned)
            raise AssertionError("gesperrtes Bild angenommen")
        except UploadError as e:
            assert e.code == "media_blocked"

        def rejected(data: bytes, code: str) -> None:
            try:
                upload(FakeUpload(data), root, banned)
            except UploadError as e:
                assert e.code == code, e.code
            else:
                raise AssertionError(f"angenommen statt {code}")

        rejected(b"<html><script>alert(1)</script></html>", "media_invalid")  # heißt beim Client "foto.png"
        rejected(picture("BMP"), "media_invalid")  # Bild, aber nicht erlaubt
        rejected(picture("PNG")[:200], "media_invalid")  # abgeschnitten
        rejected(b"\0" * (MAX_UPLOAD_BYTES + 1), "media_too_large")

        # Dekompressionsbombe: 12000x12000 Pixel sind als PNG winzig, dekodiert rund 430 MB.
        bomb = io.BytesIO()
        Image.new("L", (12000, 12000)).save(bomb, "PNG")
        assert len(bomb.getvalue()) < MB
        rejected(bomb.getvalue(), "media_invalid")

        # Audio: Ogg/Opus mit Dauer im Container.
        audio = upload(FakeUpload(sine(1, "-c:a", "libopus", "-f", "ogg")), root, banned, context="voice")
        assert audio.kind == "audio" and audio.path.endswith(".ogg")
        assert 900 <= audio.fields["duration_ms"] <= 1200, audio.fields
        # Gestreamtes WebM (wie aus dem Browser): keine Dauer im Kopf, wird aus den Paketen gerechnet.
        webm = sine(2, "-c:a", "libopus", "-f", "webm")
        assert "duration" not in (_ffprobe(webm) or {}).get("format", {})
        streamed = upload(FakeUpload(webm), root, banned, context="voice")
        assert streamed.path.endswith(".webm") and 1900 <= streamed.fields["duration_ms"] <= 2200
        rejected(sine(MAX_AUDIO_SECONDS + 2, "-c:a", "libopus", "-f", "ogg"), "media_too_long")
        rejected(sine(1, "-f", "wav"), "media_invalid")  # echtes Audio, aber nicht auf der Liste

        # Middleware
        class Request:
            def __init__(self, length, path="/api/v1/media/", method="POST"):
                self.method, self.path, self.META = method, path, {"CONTENT_LENGTH": length}

        mw = upload_size_limit(lambda request: {"status": 200})
        assert mw(Request(str(MAX_UPLOAD_BYTES)))["status"] == 200
        assert mw(Request(str(MAX_UPLOAD_BYTES * 3)))["status"] == 413
        assert mw(Request("abc"))["status"] == 200  # kaputter Header: weiterreichen, upload() prüft erneut
        assert mw(Request(str(MAX_UPLOAD_BYTES * 3), path="/api/v1/other"))["status"] == 200

    print("ok: Bild neu kodiert ohne EXIF, dHash + Sperrliste, Bombe abgelehnt, Audio per ffprobe, Middleware")

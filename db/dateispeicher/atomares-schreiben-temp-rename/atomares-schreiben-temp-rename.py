"""
Atomar schreiben: Temp-Datei im Zielordner, dann rename (optional mit .bak davor)

Wozu:      Ein Abbruch mitten im Schreiben darf keine halbe Datei hinterlassen. Leser sehen immer die
           alte oder die neue Fassung.
Ablauf:    1. (optional) bisherige Fassung nach <datei>.bak kopieren.
           2. Inhalt in eine Temp-Datei im selben Verzeichnis schreiben (tempfile vergibt den Zufallsnamen).
           3. Modus des Ziels auf die Temp-Datei übertragen (mkstemp gäbe sonst 0600), dann
              os.replace(temp, ziel) ersetzt das Ziel in einem Schritt.
           4. restore_backup() kopiert .bak zurück und löscht es.
Herkunft:  eigenes Projekt (privat)/tools/eigenes Projekt (privat): oskalizer.py (Config.save, temp.replace); eigenes Projekt (privat): storage/json-store.ts,
           lib/config-store.ts
Braucht:   nichts (Standardbibliothek), geprüft mit Python 3.13
Starten:   python atomares-schreiben-temp-rename.py
Geprüft:   ja, am 2026-11-15 mit python atomares-schreiben-temp-rename.py
"""
import os
import shutil
import tempfile
from pathlib import Path


def write_atomic(target: Path, content: str, *, backup: bool = False) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if backup and target.exists():
        shutil.copy2(target, target.with_name(target.name + ".bak"))

    # dir=target.parent: die Temp-Datei muss auf demselben Dateisystem liegen, sonst ist das
    # Umbenennen nicht atomar. Das Original nahm den festen Namen "<datei>.tmp"; zwei gleichzeitige
    # Schreiber teilen sich dann die Temp-Datei. mkstemp vergibt einen eindeutigen Namen.
    # Präfix mit Punkt: Listings können Temp-Reste so leicht überspringen.
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=".tmp-", suffix="-" + target.name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())  # Daten wirklich auf der Platte, bevor der Name umgehängt wird
        # mkstemp legt mit 0600 an. Modus des bisherigen Ziels übernehmen (sonst wird z. B. eine
        # 0644-Konfig still unlesbar für andere Benutzer); neue Datei: Standardrechte wie open().
        if target.exists():
            shutil.copymode(target, tmp_name)
        else:
            umask = os.umask(0)
            os.umask(umask)
            os.chmod(tmp_name, 0o666 & ~umask)
        # os.replace überschreibt auch unter Windows ein bestehendes Ziel; os.rename täte das dort nicht.
        os.replace(tmp_name, target)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def restore_backup(target: Path) -> bool:
    bak = target.with_name(target.name + ".bak")
    if not bak.exists():
        return False
    shutil.copy2(bak, target)
    bak.unlink()  # einstufig: ein Backup, das gleich der Datei ist, nützt nichts
    return True


def list_files(directory: Path, suffix: str) -> list[str]:
    """Datendateien ohne liegengebliebene Temp-Dateien (führender Punkt)."""
    return sorted(p.name for p in directory.iterdir() if p.name.endswith(suffix) and not p.name.startswith("."))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as d:
        file = Path(d) / "settings.json"
        write_atomic(file, '{"v":1}\n', backup=True)
        write_atomic(file, '{"v":2}\n', backup=True)
        assert file.read_text() == '{"v":2}\n'
        assert (Path(d) / "settings.json.bak").read_text() == '{"v":1}\n'

        (Path(d) / ".tmp-abc-settings.json").write_text('{"v":')  # Rest eines abgebrochenen Laufs
        assert list_files(Path(d), ".json") == ["settings.json"]

        file.chmod(0o644)
        write_atomic(file, '{"v":3}\n')
        assert (file.stat().st_mode & 0o777) == 0o644, oct(file.stat().st_mode)  # vorher 0o600
        write_atomic(file, '{"v":2}\n', backup=True)  # .bak wieder auf v3, Datei v2 wie zuvor
        assert (Path(d) / "settings.json.bak").read_text() == '{"v":3}\n'
        (Path(d) / "settings.json.bak").write_text('{"v":1}\n')

        assert restore_backup(file) is True
        assert file.read_text() == '{"v":1}\n'
        assert restore_backup(file) is False
        print("ok")

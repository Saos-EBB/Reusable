#!/usr/bin/env python3
"""
Spielserver per Skript in tmux starten, Konfig vorher anpassen (Python-Fassung)

Wozu:      Ein Java-Spielserver (hier Minecraft) soll mit einem Aufruf starten, ohne dass ein Terminal offen
           bleiben muss, und trotzdem eine erreichbare Konsole haben. Vor dem Start müssen Werte in
           server.properties stimmen, die sich ändern: die eigene IP im WLAN und die Prüfsumme des
           Resource-Packs. Gleiche Aufgabe wie die Bash-Fassung daneben; hier ohne sed, grep und sha1sum.
Ablauf:    1. Serverordner = Ordner des Skripts (Symlinks aufgelöst).
           2. Läuft der Server schon (pgrep)? Dann nichts tun.
           3. Resource-Pack aus mehreren Zips zusammenführen (erster Eintrag gewinnt).
           4. URL mit aktueller IP und SHA1 in server.properties eintragen (nur diese Zeilen ändern).
           5. Java in einer abgekoppelten tmux-Sitzung starten.
           newworld: nur bei gestopptem Server und nur, wenn es den Namen noch nicht gibt.
Herkunft:  eigenes Projekt (privat): pvtMine.sh, newworld.sh (dort Bash mit eingebettetem Python)
Braucht:   Python 3.13 (nur Standardbibliothek), tmux, java, pgrep
Starten:   python3 minecraft-server-start-in-tmux.py                 (Server starten)
           python3 minecraft-server-start-in-tmux.py newworld <name> [seed]
           python3 minecraft-server-start-in-tmux.py demo            (Selbsttest im Temp-Ordner)
           Konsole: tmux attach -t mc · verlassen: Strg+B, dann D · stoppen: `stop` in der Konsole
Geprüft:   ja, am 2026-11-15 mit `python3 minecraft-server-start-in-tmux.py demo` (echte tmux-Sitzung,
           Attrappe statt java). Nicht mit einem echten Minecraft-Server geprüft.
"""
import argparse
import hashlib
import os
import re
import shlex
import socket
import subprocess
import sys
import zipfile
from pathlib import Path

SESSION = os.environ.get("SESSION", "mc")
JAR = os.environ.get("JAR", "server.jar")
PACK_PORT = 8080  # Port des Webservers, der web/ ausliefert


def server_dir() -> Path:
    # resolve() löst Symlinks auf: Ein Link auf dem Desktop führt trotzdem in den echten Serverordner.
    return Path(os.environ.get("SERVER_DIR") or Path(__file__).resolve().parent)


def is_running() -> bool:
    # Über die Kommandozeile des Prozesses, nicht über tmux: findet auch einen von Hand gestarteten
    # Server. re.escape, weil pgrep -f einen regulären Ausdruck erwartet und der Punkt in ".jar"
    # sonst jedes Zeichen träfe.
    return subprocess.run(["pgrep", "-f", f"java .*{re.escape(JAR)}"], stdout=subprocess.DEVNULL).returncode == 0


def session_exists() -> bool:
    return subprocess.run(["tmux", "has-session", "-t", SESSION], stderr=subprocess.DEVNULL).returncode == 0


def local_ip() -> str | None:
    """Adresse der Schnittstelle, über die der Rechner nach außen geht."""
    if os.environ.get("SERVER_IP"):
        return os.environ["SERVER_IP"]
    # connect() auf einem UDP-Socket sendet nichts; es lässt nur den Kernel die Route und damit die
    # eigene Absenderadresse wählen. Entspricht `ip -4 route get 1.1.1.1` in der Bash-Fassung und ist
    # zuverlässiger als gethostbyname(gethostname()), das oft 127.0.1.1 liefert.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("1.1.1.1", 9))
            return s.getsockname()[0]
        except OSError:  # kein Netz
            return None


def merge_zips(target: Path, sources: list[Path]) -> None:
    """Führt Zips zusammen. Kommt ein Dateiname mehrfach vor, gewinnt die erste Quelle."""
    seen: set[str] = set()
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as out:
        for source in sources:
            with zipfile.ZipFile(source) as src:
                for item in src.infolist():
                    if item.filename not in seen:
                        seen.add(item.filename)
                        # ZipInfo weiterreichen statt nur den Namen: Zeitstempel und Rechte bleiben.
                        out.writestr(item, src.read(item))


def set_properties(path: Path, values: dict[str, str]) -> None:
    """Ersetzt die Werte vorhandener Schlüssel. Alle anderen Zeilen bleiben, wie sie sind."""
    lines = path.read_text(encoding="utf-8").splitlines()
    for i, line in enumerate(lines):
        key = line.split("=", 1)[0]
        if "=" in line and key in values:
            # Java schreibt ":" in .properties als "\:". So eintragen, wie der Server die Datei selbst
            # speichert. (In der Bash-Fassung kommt noch das Escaping für sed dazu, hier nicht.)
            lines[i] = key + "=" + values[key].replace(":", "\\:")
    # Erst daneben schreiben, dann umbenennen: Bricht das Skript ab, bleibt keine halbe Datei zurück.
    tmp = path.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    tmp.replace(path)


def update_pack(root: Path) -> None:
    ip, main = local_ip(), root / "packs" / "main.zip"
    if not main.exists() or not ip:
        return  # kein Pack oder kein Netz: Datei nicht anfassen
    merged = root / "web" / "pack.zip"
    merged.parent.mkdir(exist_ok=True)
    # sorted(): glob liefert in zufälliger Reihenfolge, der Vorrang soll aber stabil sein.
    merge_zips(merged, [main, *sorted((root / "packs" / "extra").glob("*.zip"))])
    # Der Client lädt das Pack nur neu, wenn sich die Prüfsumme ändert.
    sha1 = hashlib.sha1(merged.read_bytes()).hexdigest()
    set_properties(root / "server.properties", {
        "resource-pack": f"http://{ip}:{PACK_PORT}/pack.zip",
        "resource-pack-sha1": sha1,
    })


def start() -> str:
    root = server_dir()
    if is_running():
        return f"Server läuft schon. Konsole: tmux attach -t {SESSION}"
    update_pack(root)
    # tmux erwartet den Befehl als EINEN String (er geht an eine Shell), daher shlex.join statt Liste.
    # -d: abgekoppelt, -c: Arbeitsverzeichnis der Sitzung. check=True: schlägt tmux fehl (Sitzungsname
    # schon vergeben), soll das Skript nicht "gestartet" melden.
    command = shlex.join(["java", "-Xms2G", "-Xmx2G", "-jar", JAR, "nogui"])
    subprocess.run(["tmux", "new-session", "-d", "-s", SESSION, "-c", str(root), command], check=True)
    return f"Server gestartet. Konsole: tmux attach -t {SESSION}"


def new_world(name: str, seed: str = "") -> str:
    root = server_dir()
    if not re.fullmatch(r"[A-Za-z0-9_-]+", name):  # wird Ordnername: keine Pfadtrenner, kein ".."
        raise SystemExit("Nur Buchstaben, Ziffern, _ und - erlaubt.")
    if not re.fullmatch(r"[A-Za-z0-9_-]*", seed):  # wie in der Bash-Fassung; ein Zeilenumbruch würde Zeilen in server.properties einschleusen
        raise SystemExit("Seed: nur Buchstaben, Ziffern, _ und - erlaubt.")
    # Ein laufender Server liest server.properties nicht neu und überschreibt sie beim Stoppen.
    if is_running() or session_exists():
        raise SystemExit("Server läuft. Erst in der Konsole 'stop' tippen.")
    world = root / name
    if world.exists():  # nie eine vorhandene Welt anfassen
        raise SystemExit(f"Welt '{name}' gibt es schon.")
    packs = world / "datapacks"
    packs.mkdir(parents=True)
    # Datapacks müssen vor dem ersten Start im Weltordner liegen, sonst ist die Welt ohne sie erzeugt.
    for pack in (root / "worldgen-packs").glob("*.zip"):
        (packs / pack.name).write_bytes(pack.read_bytes())
    set_properties(root / "server.properties", {"level-name": name, "level-seed": seed})
    return f"Welt '{name}' vorbereitet (Seed: {seed or 'zufällig'}). Alte Welten bleiben erhalten."


def demo() -> None:
    import tempfile
    import time

    global SESSION, JAR
    SESSION, JAR = f"demo-mc-py-{os.getpid()}", f"demo-server-py-{os.getpid()}.jar"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "srv"
        for sub in ("packs/extra", "worldgen-packs"):
            (root / sub).mkdir(parents=True)
        # Attrappe für java: bleibt unter dem Namen "java … <jar>" laufen, bis die Sitzung endet.
        fake = Path(tmp) / "bin" / "java"
        fake.parent.mkdir()
        fake.write_text('#!/bin/sh\nsleep 300 &\ntrap "kill $!" TERM HUP\nwait\n')
        fake.chmod(0o755)
        os.environ.update(SERVER_DIR=str(root), SERVER_IP="192.0.2.10", PATH=f"{fake.parent}:{os.environ['PATH']}")
        props = root / "server.properties"
        props.write_text("level-name=world\nlevel-seed=\nresource-pack=\nresource-pack-sha1=\nmotd=a=b\n")
        for path, files in [("packs/main.zip", {"pack.mcmeta": "main", "a.txt": "main"}),
                            ("packs/extra/x.zip", {"pack.mcmeta": "extra", "b.txt": "extra"}),
                            ("worldgen-packs/terrain.zip", {"data": "x"})]:
            with zipfile.ZipFile(root / path, "w") as z:
                for name, text in files.items():
                    z.writestr(name, text)
        try:
            assert start().startswith("Server gestartet.")
            assert session_exists()
            for _ in range(20):  # tmux startet den Befehl asynchron
                if is_running():
                    break
                time.sleep(0.1)
            lines = props.read_text().splitlines()
            assert "resource-pack=http\\://192.0.2.10\\:8080/pack.zip" in lines, lines
            assert f"resource-pack-sha1={hashlib.sha1((root / 'web/pack.zip').read_bytes()).hexdigest()}" in lines
            assert "motd=a=b" in lines and len(lines) == 5  # fremde Zeilen unverändert
            with zipfile.ZipFile(root / "web/pack.zip") as z:
                assert z.read("pack.mcmeta") == b"main" and z.read("b.txt") == b"extra"
                assert sorted(z.namelist()) == ["a.txt", "b.txt", "pack.mcmeta"]
            assert start().startswith("Server läuft schon.")
            try:
                new_world("other")
                raise AssertionError("newworld bei laufendem Server")
            except SystemExit as e:
                assert "läuft" in str(e)
        finally:
            subprocess.run(["tmux", "kill-session", "-t", SESSION], stderr=subprocess.DEVNULL)
        time.sleep(0.5)
        assert not is_running() and not session_exists()
        for bad in ("../x", "bad name"):
            try:
                new_world(bad)
                raise AssertionError("ungültiger Name angenommen")
            except SystemExit:
                pass
        for bad_seed in ("1\nop=x", "a b", "1\n"):
            try:
                new_world("world3", bad_seed)
                raise AssertionError("ungültiger Seed angenommen")
            except SystemExit:
                pass
        assert not (root / "world3").exists()
        assert "world2" in new_world("world2", "12345")
        assert (root / "world2/datapacks/terrain.zip").exists()
        lines = props.read_text().splitlines()
        assert "level-name=world2" in lines and "level-seed=12345" in lines
        try:
            new_world("world2")
            raise AssertionError("vorhandene Welt überschrieben")
        except SystemExit as e:
            assert "gibt es schon" in str(e)
    print("demo ok")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Spielserver in tmux starten")
    sub = parser.add_subparsers(dest="command")
    world = sub.add_parser("newworld", help="neue Welt vorbereiten")
    world.add_argument("name")
    world.add_argument("seed", nargs="?", default="")
    sub.add_parser("demo", help="Selbsttest")
    args = parser.parse_args()
    if args.command == "newworld":
        print(new_world(args.name, args.seed))
    elif args.command == "demo":
        demo()
    else:
        print(start())

#!/usr/bin/env python3
"""Hilfen für Lasttest-Messreihen: fester Sendetakt mit Aufholen und Störlast des Hosts messen

Wozu:      Zwei Bausteine rund um den WebSocket-Lasttest der eigenen Anwendung.
           (1) Ereignisse mit fester Rate erzeugen, auch wenn einzelne Sendungen kurz hängen.
           (2) Vor und während einer Messreihe prüfen, wie viel CPU fremde Programme auf dem Rechner
               verbrauchen (Browser, Editor). Messungen auf dem Laptop sind sonst nicht vergleichbar.
Ablauf:    Sendetakt:  1. Startzeit merken.  2. In einer Schleife ausrechnen, wie viele Sendungen bis
                          jetzt fällig wären (vergangene Zeit × Rate).  3. Die Differenz zum bisher
                          Gesendeten nachholen.  4. Kurz schlafen.
           Störlast:   1. CPU-Zeit aller Prozesse aus /proc lesen.  2. Warten.  3. Noch einmal lesen.
                       4. Differenz je Prozess; „eigene" Prozesse (Stack im Container, Messwerkzeuge)
                          abziehen.  5. Rest als Prozent der ganzen Maschine ausgeben.
Herkunft:  eigenes Projekt (privat): eigenes Projekt (privat)/ws-push.py, eigenes Projekt (privat)/host-noise.py, eigenes Projekt (privat)/ws-sessions.py
Braucht:   Python ≥ 3.10, Linux (/proc). Keine Pakete. Geprüft mit Python 3.13.
Starten:   python3 lasttest-websocket-und-profiling.py            (Demo mit Assertions)
           python3 lasttest-websocket-und-profiling.py noise 3    (Störlast über 3 s: "<prozent> <größte Fremde>")
Geprüft:   ja, am 2026-11-16 mit python3 lasttest-websocket-und-profiling.py

Nicht ausführbar enthalten, nur als Hinweis: Sessions für den Halter vorab anlegen. In Django schreibt man
dafür pro Testnutzer einen Eintrag in den Session-Speicher, genau wie es das Login täte, mit den drei
Schlüsseln SESSION_KEY (Nutzer-ID als Text), BACKEND_SESSION_KEY (Pfad des Auth-Backends) und
HASH_SESSION_KEY (user.get_session_auth_hash()), dann `session.create()` und `user_id,session_key`
ausgeben. Das spart tausende absichtlich teure Passwort-Prüfungen. So ein Skript gehört hinter eine
Abfrage, die nur im Lasttest-Modus der Entwicklungsumgebung wahr ist: es erzeugt gültige Anmeldungen.
"""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Callable


# ------------------------------------------------------------------ fester Sendetakt
def send_paced(rate: float, seconds: float, send: Callable[[int], None],
               clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep) -> int:
    """Ruft `send(i)` im Schnitt `rate`-mal pro Sekunde auf, `seconds` lang. Gibt die Anzahl zurück.

    Nicht `sleep(1 / rate)` zwischen zwei Sendungen: dann addiert sich jede Verzögerung (Sendedauer,
    ungenaues sleep) und die echte Rate liegt unter der gewünschten. Hier wird jedes Mal neu berechnet,
    wie viele Sendungen fällig wären; ein Hänger wird im nächsten Durchgang nachgeholt.
    Folge: nach einem langen Hänger kommt ein Schwall. Für eine Lastquelle ist das gewollt (die Last
    richtet sich nicht nach dem Tempo des Systems), für einen höflichen Client wäre es falsch.
    """
    start = clock()
    sent = 0
    while True:
        elapsed = min(clock() - start, seconds)
        due = int(elapsed * rate)
        while sent < due:
            send(sent)
            sent += 1
        if elapsed >= seconds:
            return sent
        sleep(0.002)


# ------------------------------------------------------------------ Störlast des Hosts
# Programme, die zur Messung selbst gehören und deshalb nicht als fremd zählen.
OWN_COMMANDS = frozenset({"dockerd", "containerd", "docker-proxy", "docker", "curl", "bash", "sh", "awk",
                          "python3", "sleep", "node", "tail", "grep", "sed", "cut", "date", "ps"})


def _cpu_ticks() -> dict[int, tuple[int, str]]:
    """pid -> (verbrauchte CPU-Ticks, Programmname) für alle Prozesse."""
    result = {}
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/stat") as f:
                stat = f.read()
        except OSError:
            continue                                # Prozess ist zwischen listdir und open geendet
        # Der Name steht in Klammern und darf selbst Leerzeichen und Klammern enthalten: an der
        # LETZTEN schließenden Klammer trennen, nicht einfach an Leerzeichen.
        comm = stat[stat.index("(") + 1:stat.rindex(")")]
        fields = stat[stat.rindex(")") + 2:].split()
        result[int(name)] = (int(fields[11]) + int(fields[12]), comm)   # utime + stime
    return result


def _is_own(pid: int, comm: str, own_commands: frozenset[str]) -> bool:
    if comm in own_commands or comm.startswith("containerd"):
        return True
    try:
        with open(f"/proc/{pid}/cmdline") as f:
            if not f.read():
                return True                         # Kernel-Thread (leere Kommandozeile), z. B. Speicherdruck durch den Stack
        with open(f"/proc/{pid}/cgroup") as f:
            cgroup = f.read()
    except OSError:
        return True                                 # inzwischen beendet
    # Alles, was in einem Container läuft, ist der Stack unter Test.
    return any(marker in cgroup for marker in ("docker", "containerd", "libpod"))


def host_noise(seconds: float, own_commands: frozenset[str] = OWN_COMMANDS) -> tuple[float, list[tuple[float, str, int]]]:
    """Misst `seconds` lang. Gibt (fremde CPU in % der ganzen Maschine, [(% eines Kerns, Name, pid), …]) zurück."""
    before = _cpu_ticks()
    time.sleep(seconds)
    after = _cpu_ticks()
    ticks_per_second = os.sysconf("SC_CLK_TCK")
    foreign = []
    for pid, (ticks, comm) in after.items():
        core_percent = (ticks - before.get(pid, (0, ""))[0]) / ticks_per_second / seconds * 100
        if core_percent >= 0.5 and not _is_own(pid, comm, own_commands):
            foreign.append((core_percent, comm, pid))
    foreign.sort(reverse=True)
    # Durch die Kernzahl teilen: 100 % eines Kerns sind auf 8 Kernen 12,5 % der Maschine.
    return sum(p for p, _, _ in foreign) / (os.cpu_count() or 1), foreign


# ------------------------------------------------------------------ Demo
def _demo() -> None:
    import subprocess

    # Sendetakt mit künstlicher Uhr: exakt prüfbar, ohne zu warten.
    now = [0.0]
    stamps: list[float] = []

    def fake_send(i: int) -> None:
        stamps.append(now[0])
        if i == 10:
            now[0] += 0.5                           # eine Sendung hängt eine halbe Sekunde

    def fake_sleep(duration: float) -> None:
        now[0] += duration

    count = send_paced(100, 2.0, fake_send, clock=lambda: now[0], sleep=fake_sleep)
    assert count == 200, count                      # trotz Hänger die volle Zahl
    assert len([s for s in stamps if s == stamps[11]]) > 40, "nach dem Hänger wird im Schwall aufgeholt"

    # Mit echter Uhr: Dauer und Anzahl stimmen.
    started = time.monotonic()
    assert send_paced(200, 0.5, lambda i: None) == 100
    assert 0.45 < time.monotonic() - started < 1.0

    # Störlast: ein Prozess, der einen Kern auslastet, muss als fremd auftauchen. Mit leerer Eigen-Liste,
    # weil der Störer hier selbst python3 heißt.
    busy = subprocess.Popen([sys.executable, "-c", "while True: pass"])
    try:
        percent, foreign = host_noise(1.0, own_commands=frozenset())
    finally:
        busy.kill()
        busy.wait()
    mine = [p for p, _, pid in foreign if pid == busy.pid]
    assert mine and mine[0] > 30, foreign[:3]
    assert percent > 0
    # Mit der Standardliste zählt derselbe Prozess als eigen.
    assert not _is_own(os.getpid(), "firefox", OWN_COMMANDS) or "docker" in open("/proc/self/cgroup").read()
    assert _is_own(os.getpid(), "python3", OWN_COMMANDS)
    print("ok")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "noise":
        total, top = host_noise(float(sys.argv[2]) if len(sys.argv) > 2 else 3)
        # Faustregel aus dem Projekt: eine Messreihe mit mehr als 10 % fremder CPU verwerfen.
        print(f"{total:.1f} " + ", ".join(f"{comm} {p:.0f}%" for p, comm, _ in top[:4]))
    else:
        _demo()

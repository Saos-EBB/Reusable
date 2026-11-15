"""
Rückwege ohne Import-Kreis: Kanäle (viele Abonnenten, fester Rang) und Plätze (eine Umsetzung)
Wozu:      Module sind geschichtet (unten Logik, oben UI). Manchmal muss unten etwas oben auslösen
           ("Gegner tot" -> Beute, Anzeige). Importiert unten dafür oben, entsteht ein Import-Kreis;
           in Python endet der als ImportError ("partially initialized module") oder AttributeError.
           Lösung: ein Modul OHNE eigene Projekt-Imports, über das alle Rückwege laufen.
Ablauf:    1. hooks-Modul ohne Imports anlegen: es ist fertig geladen, bevor irgendwer es benutzt.
           2. Kanal = Abonnenten mit Rang. on(fn, rank) sortiert stabil ein; der Auslöser ruft alle
              in Rang-Reihenfolge. Die Reihenfolge hängt am Rang, nicht an der Import-Reihenfolge.
           3. Platz = genau eine Umsetzung mit Ersatzwert. Bis jemand set() ruft, gilt der Ersatz
              (No-op), deshalb läuft die Logik auch ohne UI (Tests).
           4. Wer reagiert, meldet sich an; wer auslöst, ruft. Beide importieren nur hooks.
Herkunft:  AoeGrinder: src/hooks.ts, src/feedback.ts, src/ui/connect.ts, docs/architecture.md („Rückwege (E6)“)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 rueckwege-kanaele-und-plaetze.py
Geprüft:   ja, am 2026-11-15 mit python3 rueckwege-kanaele-und-plaetze.py

Die Abschnitte unten stehen für einzelne Dateien; im echten Projekt ist jeder ein eigenes Modul.
"""
import bisect
import math
from typing import Callable, Generic, TypeVar

F = TypeVar("F", bound=Callable)


# ===================== hooks.py (keine Projekt-Imports) =====================
class Channel(Generic[F]):
    def __init__(self) -> None:
        self._fns: list[F] = []
        self._ranks: list[float] = []

    def on(self, fn: F, rank: float = math.inf) -> F:
        """Kleiner Rang zuerst; ohne Rang hinten an. Gibt fn zurück, taugt also als Dekorator."""
        # bisect_right fügt HINTER gleichen Rängen ein: gleicher Rang bleibt in Anmelde-Reihenfolge.
        i = bisect.bisect_right(self._ranks, rank)
        self._fns.insert(i, fn)
        self._ranks.insert(i, rank)
        return fn

    def ranked(self, rank: float) -> Callable[[F], F]:
        """Dekorator-Form: @hooks.mob_death.ranked(30)"""
        return lambda fn: self.on(fn, rank)

    def fire(self, *args) -> None:
        # Kopie der Liste: ein Abonnent darf sich während des Aufrufs an- oder abmelden.
        for fn in list(self._fns):
            fn(*args)


class Slot(Generic[F]):
    def __init__(self, fallback: F) -> None:
        self.fn = fallback  # Aufrufer schreiben hooks.ui.fn(...) und lesen fn damit jedes Mal neu

    def set(self, fn: F) -> None:
        self.fn = fn


class hooks:  # als Namensraum benutzt; im echten Projekt sind das Modul-Variablen in hooks.py
    # Die vergebenen Ränge stehen als Kommentar am Kanal, die einzige Stelle mit Überblick.
    # mob_death, rank: 10 plague (braucht den Mob noch unverändert), 30 loot, 50 stats
    mob_death: Channel[Callable[[str], None]] = Channel()
    # Plätze: genau eine Umsetzung, Ersatz tut nichts
    show_result: Slot[Callable[[str], None]] = Slot(lambda text: None)  # ui setzt, run ruft
    loot_bonus: Slot[Callable[[str], int]] = Slot(lambda mob: 0)        # legends setzt, loot fragt


# ===================== mobs.py (unten; importiert nur hooks) =====================
log: list[str] = []


def kill_mob(mob: str) -> None:
    hooks.mob_death.fire(mob)  # kennt keinen Abonnenten


# ===================== stats.py, loot.py, plague.py (oben; importieren nur hooks) =====================
# Absichtlich in "falscher" Reihenfolge angemeldet, so wie Module zufällig geladen werden könnten.
@hooks.mob_death.ranked(50)
def _count(mob: str) -> None:
    log.append(f"stats:{mob}")


@hooks.mob_death.ranked(30)
def _drop(mob: str) -> None:
    log.append(f"loot:{mob}+{hooks.loot_bonus.fn(mob)}")


@hooks.mob_death.ranked(10)
def _spread(mob: str) -> None:
    log.append(f"plague:{mob}")


# Fallstrick wie bei jeder Registrierung per Dekorator: Sie läuft erst, wenn das Modul importiert wird.
# Der Einstiegspunkt muss alle Module mit Abonnenten einmal importieren.


# ===================== run.py (Logik; importiert nur hooks, kein UI-Modul) =====================
def end_run(kills: int) -> None:
    hooks.show_result.fn(f"{kills} Kills")


if __name__ == "__main__":
    end_run(3)  # ohne UI: der Ersatz greift, nichts wirft

    kill_mob("rat")
    assert log == ["plague:rat", "loot:rat+0", "stats:rat"], log  # Rang, nicht Anmelde-Reihenfolge

    order: list[str] = []
    ch: Channel[Callable[[], None]] = Channel()
    ch.on(lambda: order.append("b1"), 20)
    ch.on(lambda: order.append("a"), 10)
    ch.on(lambda: order.append("b2"), 20)
    ch.on(lambda: order.append("last"))
    ch.fire()
    assert order == ["a", "b1", "b2", "last"]  # stabil bei gleichem Rang

    # Der Einstiegspunkt setzt die echten Umsetzungen ein, als Erstes.
    shown: list[str] = []
    hooks.show_result.set(shown.append)
    hooks.loot_bonus.set(lambda mob: 5 if mob == "boss" else 0)
    end_run(7)
    log.clear()
    kill_mob("boss")
    assert shown == ["7 Kills"] and log[1] == "loot:boss+5"
    print(" -> ".join(log), "\nok")

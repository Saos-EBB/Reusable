"""
Zustandsautomat als Übergangstabelle
Wozu:      Ein Datensatz durchläuft feste Zustände (hier eine Herausforderung: beantragt, wartend,
           aktiv, beendet, abgelaufen). Statt if-Ketten in jedem Service stehen alle erlaubten
           Wechsel in EINER Tabelle; alles, was dort nicht steht, ist verboten.
Ablauf:    1. Tabelle Status -> Ereignis -> Folgestatus als verschachteltes dict.
           2. transition(status, event) schlägt nach und wirft bei unbekannter Kombination eine eigene Ausnahme.
           3. Der Service schreibt den neuen Status mit einem bedingten Update
              (UPDATE ... SET status = neu WHERE id = ? AND status = alt): trifft es 0 Zeilen, war
              jemand anderes schneller.
           4. Ein Zeitgeber (Cron) löst zeitgesteuerte Ereignisse aus (Ablauf, Auto-Abbruch nach 24 h).
Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/(intern), (intern);
           YourBrand: backend/src/modules/(intern)/(intern)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 zustandsautomat-als-uebergangstabelle.py
Geprüft:   ja, am 2026-11-15 mit python3 zustandsautomat-als-uebergangstabelle.py
"""
from dataclasses import dataclass, replace
from enum import Enum


class Status(Enum):
    PENDING = "pending"
    WAITING = "waiting"
    ACTIVE = "active"
    CLOSED = "closed"
    EXPIRED = "expired"


class Event(Enum):
    APPROVE = "approve"
    ACCEPT = "accept"
    EXPIRE = "expire"
    CLOSE = "close"


# Endzustände stehen mit {} da, damit sichtbar ist, dass sie bewusst keine Ausgänge haben.
TRANSITIONS: dict[Status, dict[Event, Status]] = {
    Status.PENDING: {Event.APPROVE: Status.WAITING},
    Status.WAITING: {Event.ACCEPT: Status.ACTIVE, Event.EXPIRE: Status.EXPIRED},
    Status.ACTIVE: {Event.CLOSE: Status.CLOSED},
    Status.CLOSED: {},
    Status.EXPIRED: {},
}
# TypeScript erzwingt mit Record<Status, …>, dass jeder Status eine Zeile hat. Python prüft das
# nicht; diese eine Zeile holt es beim Import nach, statt erst zur Laufzeit als KeyError.
assert set(TRANSITIONS) == set(Status), "Jeder Status braucht eine Zeile in TRANSITIONS"


class BadTransition(Exception):
    def __init__(self, status: Status, event: Event) -> None:
        super().__init__(f"Ungültiger Übergang: {status.value} + {event.value}")


class Conflict(Exception):
    pass


def transition(status: Status, event: Event) -> Status:
    """Rein: liefert den Folgestatus, ändert nichts."""
    try:
        return TRANSITIONS[status][event]
    except KeyError:
        raise BadTransition(status, event) from None


@dataclass
class Challenge:
    id: int
    status: Status
    created_at: float  # Sekunden
    ends_at: float


class ChallengeStore:
    """Steht für die Datenbank."""

    def __init__(self) -> None:
        self.rows: dict[int, Challenge] = {}

    def update_status_if(self, id: int, expected: Status, new: Status) -> bool:
        """Steht für: UPDATE challenges SET status = %s WHERE id = %s AND status = %s; rowcount == 1."""
        row = self.rows.get(id)
        if row is None or row.status is not expected:
            return False
        row.status = new
        return True


class ChallengeService:
    def __init__(self, store: ChallengeStore) -> None:
        self.store = store

    def apply(self, seen: Challenge, event: Event) -> Status:
        """`seen` ist der Stand, auf dem der Aufrufer entschieden hat.

        Fallstrick: Die Tabelle prüft nur die REGEL. Kommen zwei Anfragen gleichzeitig (Annehmen und
        Ablauf-Cron), lesen beide "waiting", beide Übergänge sind erlaubt, und der spätere Schreiber
        gewinnt still. Dem Original fehlte dieser Schutz. Das bedingte Update lässt nur den schreiben,
        der den erwarteten Status noch vorfindet.
        """
        new = transition(seen.status, event)  # 1. Regel prüfen
        if not self.store.update_status_if(seen.id, seen.status, new):  # 2. atomar schreiben
            raise Conflict(f"Status von {seen.id} hat sich inzwischen geändert")  # HTTP 409
        return new

    def tick(self, now: float) -> None:
        """Vom Cron aufgerufen. `now` wird hereingereicht, damit Tests die Zeit bestimmen."""
        day = 24 * 3600
        for row in list(self.store.rows.values()):
            if row.status is Status.ACTIVE and row.ends_at < now:
                event = Event.CLOSE
            elif row.status is Status.WAITING and row.created_at < now - day:
                event = Event.EXPIRE
            else:
                continue
            try:
                self.apply(replace(row), event)  # replace() = Kopie des Stands
            except Conflict:
                pass  # jemand war schneller; der nächste Lauf sieht den neuen Stand


def _raises(exc: type[Exception], fn) -> bool:
    try:
        fn()
    except exc:
        return True
    return False


if __name__ == "__main__":
    assert transition(Status.PENDING, Event.APPROVE) is Status.WAITING
    assert _raises(BadTransition, lambda: transition(Status.PENDING, Event.CLOSE))  # nicht in der Tabelle
    assert _raises(BadTransition, lambda: transition(Status.CLOSED, Event.APPROVE))  # Endzustand

    HOUR = 3600
    store = ChallengeStore()
    service = ChallengeService(store)
    store.rows[1] = Challenge(1, Status.WAITING, 0, 48 * HOUR)
    store.rows[2] = Challenge(2, Status.ACTIVE, 0, 2 * HOUR)
    store.rows[3] = Challenge(3, Status.WAITING, 20 * HOUR, 99 * HOUR)

    # Rennen: zwei Aufrufer haben denselben Stand "waiting" gelesen.
    seen_by_user, seen_by_cron = replace(store.rows[1]), replace(store.rows[1])
    assert service.apply(seen_by_user, Event.ACCEPT) is Status.ACTIVE  # der Erste gewinnt
    assert _raises(Conflict, lambda: service.apply(seen_by_cron, Event.EXPIRE))  # der Zweite: Konflikt
    assert store.rows[1].status is Status.ACTIVE  # nichts still überschrieben

    service.tick(3 * HOUR)
    assert store.rows[2].status is Status.CLOSED and store.rows[3].status is Status.WAITING
    service.tick(45 * HOUR)
    assert store.rows[3].status is Status.EXPIRED  # Auto-Abbruch nach 24 h
    service.tick(45 * HOUR)  # idempotent
    print(" ".join(f"{r.id}:{r.status.value}" for r in store.rows.values()), "\nok")

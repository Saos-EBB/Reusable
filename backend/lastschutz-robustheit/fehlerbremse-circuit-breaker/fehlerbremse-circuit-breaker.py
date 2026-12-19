"""
Fehlerbremse: nach N Fehlschlägen in Folge sofort scheitern

Wozu:      Ein Lauf ruft für hunderte Einträge denselben fremden Dienst auf. Sperrt der Dienst oder ist er
           weg, säße jeder weitere Aufruf seinen Timeout ab (300 × 30 s). Die Bremse merkt sich Fehler in
           Folge und lässt ab dem Limit alle weiteren Aufrufe sofort scheitern, ohne den Dienst zu berühren.
Ablauf:    1. failure_brake(fn, max_failures) gibt eine Funktion mit derselben Signatur zurück.
           2. Vor jedem Aufruf: Zähler >= Limit → sofort BrakeOpenError.
           3. Erfolg setzt den Zähler auf 0, ein Fehler erhöht ihn und wird unverändert weitergereicht.
Grenzen:   Bewusst minimal, kein voller Circuit Breaker: kein Half-Open, kein Zurücksetzen über Zeit.
           Die Bremse gilt für einen Lauf; neuer Lauf = neue Instanz = zurückgesetzt.
Herkunft:  eigenes Projekt (privat): lib/find-email.ts (mitFehlerBremse); hier nach Python übertragen
Braucht:   nichts (Python 3.12+ wegen der Typ-Parameter-Syntax)
Starten:   python fehlerbremse-circuit-breaker.py
Geprüft:   ja, am 2026-11-15 mit python3 fehlerbremse-circuit-breaker.py (Python 3.13)
"""

import asyncio
import functools
from collections.abc import Awaitable, Callable


class BrakeOpenError(RuntimeError):
    """Eigener Typ: Der Aufrufer kann "Bremse zu" von einem echten Fehlschlag unterscheiden."""

    def __init__(self, max_failures: int):
        super().__init__(f"Aufrufe ausgesetzt nach {max_failures} Fehlschlägen in Folge")


def failure_brake[**P, R](fn: Callable[P, Awaitable[R]], max_failures: int = 3) -> Callable[P, Awaitable[R]]:
    failures = 0  # lebt in der Closure: ein Zähler pro umwickelter Funktion

    @functools.wraps(fn)
    async def guarded(*args: P.args, **kwargs: P.kwargs) -> R:
        nonlocal failures
        if failures >= max_failures:
            raise BrakeOpenError(max_failures)
        try:
            result = await fn(*args, **kwargs)
        except asyncio.CancelledError:
            raise  # Abbruch von außen ist kein Fehlschlag des Dienstes (ist BaseException, hier nur zur Klarheit)
        except Exception:
            failures += 1
            raise
        failures = 0  # "in Folge": ein Erfolg beweist, dass der Dienst lebt
        return result

    return guarded


# Fallstrick beim Aufrufer: fn muss "gescheitert" (Exception) und "nichts gefunden" (None) sauber trennen.
# Fängt fn seine Fehler selbst und gibt None zurück, zählt die Bremse nie hoch. Und speichert der
# Aufrufer bei einer Exception "nichts gefunden", steht das dauerhaft falsch in den Daten und der Eintrag
# wird nie wieder versucht. Bei Fehler also: Ergebnis offen lassen.


async def _demo() -> None:
    calls = 0
    service_down = False

    async def lookup(company: str) -> str | None:
        nonlocal calls
        calls += 1
        if service_down:
            raise TimeoutError("Timeout")
        return None if company == "Unbekannt GmbH" else f"kontakt@{company.lower()}.example.com"

    async def fails_with(coro, error_type) -> bool:
        try:
            await coro
        except error_type:
            return True
        return False

    guarded = failure_brake(lookup, 3)
    assert await guarded("Acme") == "kontakt@acme.example.com"
    assert await guarded("Unbekannt GmbH") is None  # "nichts gefunden" ist kein Fehler

    service_down = True
    assert await fails_with(guarded("A"), TimeoutError)
    assert await fails_with(guarded("B"), TimeoutError)
    service_down = False
    assert await guarded("C")  # Erfolg dazwischen: Zähler wieder 0
    service_down = True
    for name in "DEF":
        assert await fails_with(guarded(name), TimeoutError)

    before = calls
    assert await fails_with(guarded("G"), BrakeOpenError)  # sofort, ohne Aufruf
    service_down = False
    assert await fails_with(guarded("H"), BrakeOpenError)  # bleibt zu, auch wenn der Dienst wieder da wäre
    assert calls == before

    # Die Schleife im Lauf: Fehler → Eintrag bleibt offen, nicht "keine Adresse".
    results: dict[str, str | None] = {}
    fresh = failure_brake(lookup, 3)  # neuer Lauf, neue Bremse
    for company in ("Acme", "Unbekannt GmbH"):
        try:
            results[company] = await fresh(company)
        except Exception:
            pass  # offen lassen, der nächste Lauf versucht es wieder
    assert results == {"Acme": "kontakt@acme.example.com", "Unbekannt GmbH": None}
    print("ok: nach 3 Fehlern in Folge wird nicht mehr aufgerufen")


if __name__ == "__main__":
    asyncio.run(_demo())

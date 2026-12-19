"""
Ein Scheduler für zwei gekoppelte Limits ohne Verhungern
Wozu:      Aufgaben laufen parallel, aber höchstens N insgesamt UND höchstens M von einer teuren Sorte
           (hier: "browser"). Zwei getrennte Semaphoren hintereinander lösen das nicht: eine Aufgabe hält dann
           den knappen Browser-Platz, während sie auf einen Gesamt-Platz wartet, und sperrt damit andere aus,
           die sofort laufen könnten.
Ablauf:    1. Alle Aufgaben starten sofort, jede betritt zuerst `async with scheduler.slot(is_browser)`.
           2. Unter einer asyncio.Condition werden BEIDE Limits geprüft; belegt wird nur, wenn beide frei sind.
           3. Geht es nicht: wait_for wartet und prüft nach jedem Wecken neu.
           4. Beim Verlassen (auch nach einem Fehler) wird freigegeben und mit notify_all geweckt.
           5. gather(return_exceptions=True) sammelt Erfolge und Fehler; ein Fehler stoppt die anderen nicht.
           6. Erst danach wird der Reihe nach dedupliziert.
Herkunft:  eigenes Projekt (privat): lib/scrape-runner.ts; eigenes Projekt (privat)/tools/scrape-to-mail: lib/scrape-runner.ts
           (dort TypeScript mit Promises)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 scheduler-mit-zwei-limits.py
Geprüft:   ja, am 2026-11-15 mit python3 scheduler-mit-zwei-limits.py
"""
import asyncio
from contextlib import asynccontextmanager


class TwoLimitScheduler:
    def __init__(self, max_concurrent: int, max_browsers: int) -> None:
        self._max_concurrent = max_concurrent
        self._max_browsers = max_browsers
        self._active = 0
        self._active_browsers = 0
        self._changed = asyncio.Condition()

    def _free(self, is_browser: bool) -> bool:
        return self._active < self._max_concurrent and not (is_browser and self._active_browsers >= self._max_browsers)

    @asynccontextmanager
    async def slot(self, is_browser: bool):
        async with self._changed:
            # wait_for ist die while-Schleife aus dem Lehrbuch: nach jedem Wecken wird die Bedingung neu
            # geprüft, denn ein anderer kann den Platz inzwischen genommen haben.
            await self._changed.wait_for(lambda: self._free(is_browser))
            self._active += 1
            self._active_browsers += is_browser
        try:
            yield
        finally:  # auch nach einem Fehler: sonst bleibt der Platz für immer belegt
            async with self._changed:
                self._active -= 1
                self._active_browsers -= is_browser
                # notify_all, nicht notify: der eine Geweckte könnte ein Browser-Auftrag sein, der wegen des
                # Browser-Limits nicht darf. Dann bliebe der freie Platz ungenutzt.
                self._changed.notify_all()


async def run_all(tasks, max_concurrent: int = 2, max_browsers: int = 1) -> list:
    """tasks: Liste aus (name, is_browser, coroutine_function). Ergebnis je Aufgabe: Wert oder Exception."""
    scheduler = TwoLimitScheduler(max_concurrent, max_browsers)

    async def guarded(is_browser, work):
        async with scheduler.slot(is_browser):
            return await work()

    # Ohne return_exceptions wirft gather beim ersten Fehler; die übrigen laufen dann unbeobachtet weiter.
    return await asyncio.gather(*(guarded(is_browser, work) for _, is_browser, work in tasks), return_exceptions=True)


# ---- Demo ----
async def main() -> None:
    state = {"running": 0, "browsers": 0, "peak": 0, "peak_browsers": 0}

    def source(name: str, is_browser: bool, ids: list[str], fail: bool = False):
        async def work() -> list[tuple[str, str]]:
            state["running"] += 1
            state["browsers"] += is_browser
            state["peak"] = max(state["peak"], state["running"])
            state["peak_browsers"] = max(state["peak_browsers"], state["browsers"])
            await asyncio.sleep(0.005)  # steht für die eigentliche Arbeit
            state["running"] -= 1
            state["browsers"] -= is_browser
            if fail:
                raise RuntimeError(f"{name} nicht erreichbar")
            return [(item_id, name) for item_id in ids]

        return (name, is_browser, work)

    tasks = [
        source("browser-a", True, ["1", "2"]),
        source("browser-b", True, ["2", "3"]),
        source("http-a", False, ["3", "4"]),
        source("http-b", False, [], fail=True),
        source("browser-c", True, ["5"]),
        source("http-c", False, ["1"]),
    ]
    results = await run_all(tasks, max_concurrent=2, max_browsers=1)

    assert state["peak"] == 2  # Gesamtlimit ausgenutzt, nie überschritten
    assert state["peak_browsers"] == 1  # nie zwei Browser gleichzeitig
    assert isinstance(results[3], RuntimeError)
    assert sum(not isinstance(r, BaseException) for r in results) == 5

    # Zusammenführen erst NACH allen Ergebnissen und der Reihe nach. Würde jede Aufgabe selbst speichern,
    # könnten zwei Quellen dieselbe ID gleichzeitig prüfen ("gibt es noch nicht") und beide schreiben.
    store: dict[str, str] = {}
    for result in results:
        if isinstance(result, BaseException):
            continue  # im echten Code: Fehler mit Quellennamen melden
        for item_id, name in result:
            store.setdefault(item_id, name)
    assert sorted(store) == ["1", "2", "3", "4", "5"]
    assert store["1"] == "browser-a"  # die erste Quelle in der Aufgabenliste gewinnt
    print("ok")


if __name__ == "__main__":
    asyncio.run(main())

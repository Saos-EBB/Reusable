"""
Threads ohne Locks: eigener Kontext pro Thread, Stopp-Signal, Auswertung nach join
Wozu:      Mehrere Threads erledigen dieselbe Art Arbeit und sollen sich nicht ausbremsen. Statt gemeinsame
           Daten mit einem Lock zu schützen, bekommt jeder Thread alles, was er anfasst, für sich allein.
Ablauf:    1. Der Hauptthread legt pro Thread einen WorkerContext an: Nummer, eigene Liste, eigener Zähler.
           2. Geteilt ist nur das Stopp-Signal (threading.Event).
           3. Jeder Thread arbeitet nur auf seinem Kontext.
           4. Der Hauptthread zeigt Fortschritt, indem er die Zähler der Kontexte zusammenzählt.
           5. Erst nach join() liest er die Messwerte aller Kontexte und wertet aus.
Herkunft:  eigenes Projekt (privat): engine/cpp/src/main.cpp, engine/cpp/src/worker.hpp (dort C++ mit std::thread)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 cpp-threads-ohne-locks.py
Geprüft:   ja, am 2026-11-15 mit python3 cpp-threads-ohne-locks.py

Unterschiede zu C++:
- Python hat kein Atomic. Ein gemeinsamer Zähler `total += 1` ist NICHT sicher (lesen, erhöhen, schreiben
  sind getrennte Schritte, dazwischen kann der Thread wechseln). Deshalb zählt hier jeder Thread in seinem
  eigenen Kontext, und der Hauptthread addiert. Der gelesene Stand kann einen Moment alt sein, aber nie falsch.
- Mit dem GIL rechnet immer nur ein Thread Python-Code. Threads lohnen sich für Warten (Netz, Dateien), nicht
  für Rechenarbeit; dafür multiprocessing nehmen. Das Muster "nichts teilen" gilt dort erst recht.
"""
import signal
import threading
import time
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Config:  # eingefroren: darf von allen gelesen werden
    threads: int = 4
    jobs_per_thread: int = 50


@dataclass
class WorkerContext:
    """Alles, was nur einem Thread gehört. Der Hauptthread liest samples erst nach join()."""
    index: int
    config: Config
    samples: list[tuple[int, float]] = field(default_factory=list)
    done: int = 0  # nur dieser Thread schreibt, andere dürfen lesen


stop = threading.Event()


def worker_loop(ctx: WorkerContext) -> None:
    for _ in range(ctx.config.jobs_per_thread):
        if stop.is_set():
            break
        begin = time.perf_counter()
        time.sleep(0.0002)  # steht für die eigentliche Arbeit
        ctx.samples.append((200, time.perf_counter() - begin))
        ctx.done += 1


def main() -> None:
    config = Config()
    # Signal-Handler laufen in Python immer im Hauptthread. Er setzt nur das Signal; die Threads sehen es in
    # ihrer Schleife. Ohne eigenen Handler würde Strg+C als KeyboardInterrupt irgendwo im Hauptthread landen.
    signal.signal(signal.SIGINT, lambda *_: stop.set())

    workers = [WorkerContext(i, config) for i in range(config.threads)]
    threads = [threading.Thread(target=worker_loop, args=(ctx,), name=f"worker-{ctx.index}") for ctx in workers]
    for thread in threads:
        thread.start()

    while any(thread.is_alive() for thread in threads):
        time.sleep(0.005)
        print(sum(ctx.done for ctx in workers), "fertig")
    for thread in threads:
        thread.join()

    samples = [sample for ctx in workers for sample in ctx.samples]

    expected = config.threads * config.jobs_per_thread
    assert len(samples) == expected
    assert sum(ctx.done for ctx in workers) == expected
    assert all(len(ctx.samples) == config.jobs_per_thread for ctx in workers)
    print("ok")


if __name__ == "__main__":
    main()

"""
Live-Ereignisse erst nach Commit senden, über einen dauerhaften Event-Loop pro Prozess (Django + Channels)

Wozu:      Synchroner Django-Code (View, Service) will nach einem Schreibvorgang ein Ereignis an WebSockets
           schicken. Zwei Fallen: (a) Sendet man innerhalb der Transaktion, sieht der Empfänger ein Ereignis zu
           Daten, die noch nicht sichtbar sind oder nach einem Rollback nie existieren. (b) Der Channel-Layer ist
           async. async_to_sync startet pro Aufruf einen neuen Event-Loop, und channels_redis hält seinen
           Verbindungspool pro Loop: Jeder Push öffnete eine neue Redis-Verbindung.
Ablauf:    1. push() hängt das Senden an transaction.on_commit: nach dem Commit, bei Rollback gar nicht.
           2. Ein Event-Loop läuft dauerhaft in einem Daemon-Thread, angelegt beim ersten Push im Prozess.
           3. Gesendet wird mit asyncio.run_coroutine_threadsafe auf diesem Loop; der Request wartet höchstens 1 s.
           4. Nach einem Fork (PID hat sich geändert) wird ein neuer Loop angelegt.
           5. Fehler und Timeout werden nur geloggt: Der Schreibvorgang war erfolgreich.
Herkunft:  eigenes Projekt (privat): backend/chat/live.py, backend/tests/test_live_loop.py
Braucht:   Django 6.1, channels 4.3 (pip install django channels). Demo mit InMemoryChannelLayer und SQLite im
           Speicher; im Betrieb channels_redis.
Starten:   python push-nach-commit-eigener-event-loop.py
Geprüft:   ja, am 2026-11-15 mit python push-nach-commit-eigener-event-loop.py (Python 3.13, Django 6.1.3,
           channels 4.3.2; mit InMemoryChannelLayer, nicht mit channels_redis)
"""

import asyncio
import json
import logging
import os
import threading
from concurrent.futures import TimeoutError as FutureTimeout

from channels.layers import get_channel_layer
from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction

logger = logging.getLogger("live")

PUSH_TIMEOUT = 1.0  # Sekunden; länger wartet ein Request nie auf seinen Push
_lock = threading.Lock()
_loop: asyncio.AbstractEventLoop | None = None
_loop_pid: int | None = None


def _push_loop() -> asyncio.AbstractEventLoop:
    """Der Push-Loop dieses Prozesses.

    Erst beim ersten Gebrauch anlegen, nicht beim Import: gunicorn importiert im Master und forkt danach.
    Threads überleben einen Fork nicht; das Kind hätte ein Loop-Objekt, das niemand mehr antreibt, und jeder
    Push liefe in den Timeout. Deshalb die PID vergleichen und im Kind einen neuen Loop starten.
    """
    global _loop, _loop_pid
    pid = os.getpid()
    if _loop is not None and _loop_pid == pid:
        return _loop  # schneller Weg ohne Lock
    with _lock:
        if _loop is None or _loop_pid != pid:  # nochmal prüfen: ein anderer Thread kann schneller gewesen sein
            loop = asyncio.new_event_loop()
            # daemon=True: Der Thread hält den Prozess beim Beenden nicht auf.
            threading.Thread(target=loop.run_forever, name="live-push", daemon=True).start()
            _loop, _loop_pid = loop, pid
    return _loop


def _send(group: str, event: str, data: dict) -> None:
    # Einmal durch den JSON-Encoder: Datums-, Decimal- und UUID-Werte werden zu Strings. Der Channel-Layer
    # serialisiert selbst (msgpack) und kann damit nichts anfangen; der Fehler käme sonst erst beim Senden.
    payload = json.loads(json.dumps(data, cls=DjangoJSONEncoder))
    message = {"type": "deliver", "event": event, "data": payload}  # "type" = Methodenname im Consumer
    future = None
    try:
        future = asyncio.run_coroutine_threadsafe(get_channel_layer().group_send(group, message), _push_loop())
        future.result(timeout=PUSH_TIMEOUT)
    except FutureTimeout:
        future.cancel()  # sonst läuft die Coroutine auf dem Loop weiter und hält eine Verbindung
        logger.warning("live event %s not delivered: timeout", event)
    except Exception as exc:
        # Hier ist die Transaktion schon bestätigt. Ein toter Layer darf daraus keinen 500er machen;
        # der Client holt den Stand beim nächsten Laden ohnehin über die normale API.
        logger.warning("live event %s not delivered: %s", event, type(exc).__name__)


def push(group: str, event: str, data: dict) -> None:
    """Ereignis an eine Gruppe, nach dem Commit der laufenden Transaktion.

    Ohne offene Transaktion (Autocommit) führt on_commit sofort aus. Bei Rollback wird der Aufruf verworfen.
    Achtung in Tests: Djangos TestCase rollt jede Transaktion zurück, on_commit läuft dort nur mit
    captureOnCommitCallbacks(execute=True).
    """
    transaction.on_commit(lambda: _send(group, event, data))


# ---------- Demo ----------

def demo() -> None:
    import datetime

    import django
    from django.conf import settings

    settings.configure(
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
        CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}},
    )
    django.setup()
    layer = get_channel_layer()
    logging.disable(logging.CRITICAL)  # die erwarteten Warnungen nicht ausgeben

    def on_push_loop(coro):
        # Die Warteschlangen des In-Memory-Layers gehören zu dem Loop, auf dem sie angelegt wurden.
        return asyncio.run_coroutine_threadsafe(coro, _push_loop()).result(timeout=2)

    async def pending(channel):
        try:
            return await asyncio.wait_for(layer.receive(channel), 0.05)
        except asyncio.TimeoutError:
            return None

    channel = on_push_loop(layer.new_channel())
    on_push_loop(layer.group_add("user_7", channel))

    # 1) Innerhalb der Transaktion ist noch nichts gesendet, nach dem Commit schon.
    with transaction.atomic():
        push("user_7", "message.new", {"text": "hallo", "at": datetime.date(2026, 1, 1)})
        assert on_push_loop(pending(channel)) is None
    message = on_push_loop(pending(channel))
    assert message == {"type": "deliver", "event": "message.new", "data": {"text": "hallo", "at": "2026-01-01"}}

    # 2) Rollback: Das Ereignis wird nie gesendet.
    try:
        with transaction.atomic():
            push("user_7", "message.new", {"text": "verworfen"})
            raise RuntimeError("abort")
    except RuntimeError:
        pass
    assert on_push_loop(pending(channel)) is None

    # 3) Alle Pushes laufen auf demselben, laufenden Loop.
    seen = []

    async def record(group, message):
        seen.append(asyncio.get_running_loop())

    original_send = layer.group_send
    layer.group_send = record
    _send("a", "x", {})
    _send("b", "x", {})
    assert seen[0] is seen[1] is _push_loop() and seen[0].is_running()

    # 4) Hängender oder kaputter Layer: _send kehrt zurück, statt zu werfen.
    async def hang(group, message):
        await asyncio.sleep(10)

    async def broken(group, message):
        raise ConnectionError("redis down")

    global PUSH_TIMEOUT
    PUSH_TIMEOUT = 0.1
    layer.group_send = hang
    _send("a", "x", {})
    layer.group_send = broken
    _send("a", "x", {})
    layer.group_send = original_send

    # 5) „Fork“: andere PID -> neuer Loop, der wirklich läuft.
    global _loop_pid
    before = _push_loop()
    _loop_pid = os.getpid() + 1  # so sieht es im Kindprozess aus: gemerkte PID passt nicht mehr
    after = _push_loop()
    assert after is not before and _push_loop() is after
    assert on_push_loop(asyncio.sleep(0, "ran")) == "ran"

    print("ok")


if __name__ == "__main__":
    demo()

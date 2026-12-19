"""
Ein Redis-Verbindungspool pro Prozess statt pro Thread/Task (Django-Cache)

Wozu:      Django hält pro Thread und pro async-Kontext ein eigenes Cache-Objekt, und jedes RedisCache-Objekt
           baut sich einen eigenen Verbindungspool. In einem WebSocket-Dienst ist jede Consumer-Task ein eigener
           Kontext: 10 000 offene Sockets hielten 10 000 Redis-Verbindungen offen, obwohl fast alle untätig waren.
Ablauf:    1. Eine Unterklasse von redis.ConnectionPool überschreibt from_url (darüber baut Django den Pool).
           2. Sie merkt sich Pools in einem Dict auf Modulebene, Schlüssel = URL + Optionen.
           3. Für dieselbe URL bekommt jedes Cache-Objekt denselben Pool zurück.
           4. In den Settings: CACHES[...]["OPTIONS"]["pool_class"] = "<modul>.SharedConnectionPool".
Herkunft:  eigenes Projekt (privat): backend/config/redis_pool.py, backend/config/settings.py (pool_class),
           backend/tests/test_redis_pool.py
Braucht:   Django 6.1, redis-py 8.1 (pip install django redis), ein laufendes Redis 7.
Starten:   REDIS_URL=redis://127.0.0.1:6379/0 python redis-pool-pro-prozess-teilen.py
Geprüft:   ja, am 2026-11-15 mit dem Befehl oben (Python 3.13, Django 6.1.3, redis-py 8.1.0, redis-server 7)
"""

import asyncio
import os
import threading

import redis

_lock = threading.Lock()
_pools: dict = {}


class SharedConnectionPool(redis.ConnectionPool):
    """Gibt für dieselbe URL und dieselben Optionen immer denselben Pool zurück.

    Warum das gefahrlos ist: Der Pool von redis-py ist threadsicher (Lock um das Ausleihen), und er merkt
    sich die PID und setzt sich nach einem Fork selbst zurück. Ein Kindprozess (gunicorn-Worker) benutzt
    also nicht versehentlich die Sockets des Elternprozesses.
    """

    @classmethod
    def from_url(cls, url, **kwargs):
        # Optionen gehören in den Schlüssel: Zwei Cache-Einträge mit gleicher URL, aber anderem Timeout
        # dürfen sich keinen Pool teilen. repr(sorted(...)) macht das Dict hashbar und reihenfolgefest.
        key = (url, repr(sorted(kwargs.items())))
        # Lock, weil zwei Threads gleichzeitig den ersten Zugriff machen können; sonst entstünden zwei Pools
        # und einer bliebe mit offenen Verbindungen liegen.
        with _lock:
            if key not in _pools:
                _pools[key] = super().from_url(url, **kwargs)
            return _pools[key]


# Fallstrick Obergrenze: Ein geteilter Pool braucht ein max_connections, das zur Zahl gleichzeitig
# arbeitender Threads passt (Standard bei redis-py: praktisch unbegrenzt). Wer es knapp setzt, bekommt unter
# Last "Too many connections" statt zu warten; dafür gibt es redis.BlockingConnectionPool.
# Dazu passend im Betrieb: das Limit offener Dateien für Redis hochsetzen (Compose: ulimits nofile), denn
# jede Verbindung ist ein Dateideskriptor.


# ---------- Demo ----------

def demo() -> None:
    import django
    from django.conf import settings

    url = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/0")

    def cache_config(shared: bool) -> dict:
        options = {"socket_connect_timeout": 1, "socket_timeout": 1}
        if shared:
            # Im Projekt steht hier der Modulpfad, z. B. "config.redis_pool.SharedConnectionPool".
            options["pool_class"] = f"{__name__}.SharedConnectionPool"
        return {"BACKEND": "django.core.cache.backends.redis.RedisCache", "LOCATION": url, "OPTIONS": options}

    settings.configure(CACHES={"default": cache_config(shared=True), "unshared": cache_config(shared=False)})
    django.setup()
    from django.core.cache import caches

    def pool_of(cache):
        # Interner Zugriff, nur für die Demo: der Pool, den dieses Cache-Objekt benutzt.
        return cache._cache._get_connection_pool(write=True)

    # Zwei frische Cache-Objekte, wie Django sie pro Thread/Kontext anlegt.
    a, b = caches.create_connection("default"), caches.create_connection("default")
    assert a is not b and pool_of(a) is pool_of(b)

    c, d = caches.create_connection("unshared"), caches.create_connection("unshared")
    assert pool_of(c) is not pool_of(d)  # das Standardverhalten: ein Pool pro Objekt

    # Wie viele Verbindungen sieht Redis? 30 „Kontexte“ machen je einen Zugriff.
    admin = redis.Redis.from_url(url)
    clients = lambda: admin.info("clients")["connected_clients"]

    base = clients()
    unshared = [caches.create_connection("unshared") for _ in range(30)]
    for cache in unshared:
        cache.set("pool-demo", 1, 5)
    assert clients() - base == 30  # jede bleibt offen, solange das Objekt lebt

    base = clients()
    shared = [caches.create_connection("default") for _ in range(30)]
    for cache in shared:
        cache.set("pool-demo", 1, 5)
    assert clients() - base <= 1  # alle über dieselbe Verbindung (die Zugriffe liefen nacheinander)

    # Auch async-Tasks (jede ein eigener Kontext) landen beim selben Pool.
    async def in_task():
        return pool_of(caches["default"])

    async def two_tasks():
        return await asyncio.gather(in_task(), in_task())

    one, two = asyncio.run(two_tasks())
    assert one is two is pool_of(a)

    assert caches["default"].get("pool-demo") == 1
    caches["default"].delete("pool-demo")
    print("ok")


if __name__ == "__main__":
    demo()

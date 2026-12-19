"""Rate-Limit mit festem Zeitfenster in Redis, je Route fail-open oder fail-closed (Django)

Wozu:      Ein Limit, das über alle Prozesse und Instanzen gilt, braucht einen gemeinsamen Zähler. Hier:
           ein Redis-Zähler pro Schlüssel und Zeitfenster. Fällt Redis aus, entscheidet die Route selbst:
           Lese-Routen lassen durch (fail-open), Login und Registrierung verweigern (fail-closed, lieber
           kurz gesperrt als ungeschützt gegen Passwort-Raten).
Ablauf:    1. Fensternummer = int(jetzt // Fensterlänge); sie steht im Schlüssel `rl:<key>:<fenster>`.
              Dadurch beginnt jedes Fenster von selbst bei 0, niemand muss Zähler zurücksetzen.
           2. INCR + EXPIRE in einer Pipeline (ein Roundtrip). Die TTL räumt alte Fenster ab.
           3. Zähler > Limit -> 429 mit retry_after = Rest des Fensters in Sekunden.
           4. Redis-Fehler -> je nach `fail_open` durchlassen oder 429.
Herkunft:  eigenes Projekt (privat): backend/config/ratelimit.py, backend/tests/test_ratelimit.py, backend/tests/test_login_lock.py
Braucht:   Django 6.1, redis-py 8 (pip install django redis), redis-server 7 im PATH
           (die Demo startet einen eigenen auf Port 6392 und beendet ihn wieder).
Starten:   python rate-limit-mit-redis.django.py
Geprüft:   ja, am 2026-11-15 mit `python rate-limit-mit-redis.django.py` (Django 6.1.3, redis-py 8.1.0, redis-server 7)

Abweichung vom Original: Dort lief der Zähler über Djangos Cache (`cache.incr`, bei fehlendem Schlüssel
`cache.add`). Djangos Redis-Backend macht aus `incr` aber zwei Befehle (EXISTS, dann INCR); läuft der
Schlüssel genau dazwischen ab, legt INCR ihn OHNE Ablaufzeit neu an. Mit redis-py direkt und einer
Pipeline passiert das nicht.

Grenze des Musters: Ein festes Fenster lässt an der Fenstergrenze kurz das Doppelte durch (Limit am Ende
von Fenster 1 + Limit am Anfang von Fenster 2). Für Missbrauchsschutz reicht das; wer es genau braucht,
nimmt ein gleitendes Fenster.
"""

import functools
import time

import redis
from django.conf import settings
from django.http import JsonResponse

now = time.time  # Uhr als Modulvariable: Tests ersetzen sie, statt zu schlafen

_client = None


def client() -> redis.Redis:
    """Ein Client pro Prozess (hat intern einen Verbindungspool). Kurze Timeouts: ein hängender Redis
    darf keinen Request aufhalten, sondern muss schnell als Fehler zählen."""
    global _client
    if _client is None:
        _client = redis.Redis.from_url(settings.RATELIMIT_REDIS_URL, socket_timeout=0.5, socket_connect_timeout=0.5)
    return _client


class RateLimited(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


def hit(key: str, limit: int, window_s: int, *, fail_open: bool = False) -> None:
    """Zählt einen Treffer für `key`; über dem Limit -> RateLimited(retry_after)."""
    t = now()
    window = int(t // window_s)
    # Rest des laufenden Fensters; mindestens 1, damit kein Client mit "0 Sekunden" sofort wieder anklopft.
    retry_after = max(1, int((window + 1) * window_s - t))
    try:
        pipe = client().pipeline()  # MULTI/EXEC: beide Befehle oder keiner
        pipe.incr(f"rl:{key}:{window}")
        pipe.expire(f"rl:{key}:{window}", window_s)
        count = pipe.execute()[0]
    except redis.RedisError:
        if fail_open:
            return
        # Ohne Redis kennt niemand den Rest des Fensters; die ganze Fensterlänge ist die sichere Angabe.
        raise RateLimited(window_s) from None
    if count > limit:
        raise RateLimited(retry_after)


def client_ip(request) -> str:
    """Hinter einem Reverse-Proxy steht in REMOTE_ADDR die Adresse des Proxys. Dann den Header nehmen,
    den der EIGENE Proxy setzt (z. B. X-Real-IP), nie ungeprüft X-Forwarded-For vom Client."""
    return request.META.get("REMOTE_ADDR", "")


def rate_limit(name: str, limit: int, window_s: int, *, fail_open: bool = False):
    """View-Decorator: Limit pro Route und IP. Der Name gehört in den Schlüssel, sonst teilen sich
    alle Routen einen Zähler."""

    def decorator(view):
        @functools.wraps(view)
        def wrapper(request, *args, **kwargs):
            try:
                hit(f"{name}:{client_ip(request)}", limit, window_s, fail_open=fail_open)
            except RateLimited as exc:
                response = JsonResponse({"error": "rate_limited", "retry_after": exc.retry_after}, status=429)
                response["Retry-After"] = str(exc.retry_after)
                return response
            return view(request, *args, **kwargs)

        return wrapper

    return decorator


# --- Verwendung -----------------------------------------------------------------------------------
@rate_limit("search", limit=3, window_s=60, fail_open=True)  # Lesen: Ausfall von Redis darf die Seite nicht kippen
def search(request):
    return JsonResponse({"results": []})


@rate_limit("login", limit=2, window_s=900)  # Login: fail-closed
def login(request):
    return JsonResponse({"ok": True})


# ---------------------------------------------------------------------------------------------
# Demo
# ---------------------------------------------------------------------------------------------
if __name__ == "__main__":
    import subprocess
    import sys

    PORT = 6392
    settings.configure(RATELIMIT_REDIS_URL=f"redis://127.0.0.1:{PORT}/0", ALLOWED_HOSTS=["*"])
    from django.test import RequestFactory

    server = subprocess.Popen(
        ["redis-server", "--port", str(PORT), "--save", "", "--appendonly", "no"],
        stdout=subprocess.DEVNULL,
    )
    try:
        time.sleep(0.5)
        get = RequestFactory().get
        clock = [1_080_000.0]  # Vielfaches von 60 und 900: Anfang eines Fensters
        now = lambda: clock[0]  # noqa: E731  (Modulvariable ersetzen, `hit` liest sie bei jedem Aufruf)

        # Limit 3 pro Minute: der vierte bekommt 429 mit dem Rest des Fensters
        clock[0] += 10
        assert [search(get("/search")).status_code for _ in range(4)] == [200, 200, 200, 429]
        blocked = search(get("/search"))
        assert blocked["Retry-After"] == "50", blocked["Retry-After"]

        # Andere IP, anderer Zähler
        assert search(get("/search", REMOTE_ADDR="203.0.113.7")).status_code == 200

        # Nächstes Fenster: Zähler beginnt von selbst bei 0
        clock[0] += 60
        assert search(get("/search")).status_code == 200

        # Die Schlüssel haben eine Ablaufzeit (sonst füllt sich Redis mit alten Fenstern)
        keys = client().keys("rl:*")
        assert keys and all(0 < client().ttl(k) <= 900 for k in keys)

        # Redis fällt aus
        server.kill()
        server.wait()
        assert search(get("/search")).status_code == 200  # fail-open: Lesen geht weiter
        refused = login(get("/login"))  # fail-closed: Login verweigert
        assert refused.status_code == 429 and refused["Retry-After"] == "900"
        print("ok: Limit, Fensterwechsel, TTL, fail-open und fail-closed")
    finally:
        server.kill()
    sys.exit(0)

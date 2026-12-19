"""
Sessions in DB + Cache, die bei Redis-Ausfall aus der DB weiterlaufen (Django)

Wozu:      Djangos Session-Backend "cached_db" liest Sessions aus dem Cache und schreibt sie zusätzlich in die DB.
           Die DB ist also die Wahrheit, der Cache nur Beschleuniger. Trotzdem bricht ein toter Cache Requests:
           Nach dem Lesen aus der DB will Django den Cache nachfüllen, und beim Logout löscht es dort. Beides
           wirft, wenn Redis weg ist, und der Nutzer sieht einen 500er, obwohl seine Session in der DB steht.
Ablauf:    1. Eigene SessionStore-Klasse erbt von cached_db.SessionStore.
           2. Im Konstruktor wird self._cache durch einen Wrapper ersetzt.
           3. Der Wrapper fängt Fehler bei set, delete und "key in cache" ab und loggt nur.
           4. Alles andere reicht __getattr__ unverändert an den echten Cache durch.
           5. Settings: SESSION_ENGINE = "<modul mit der Klasse SessionStore>".
Herkunft:  eigenes Projekt (privat): backend/config/sessions.py, backend/config/settings.py (SESSION_ENGINE)
Braucht:   Django 6.1, redis-py 8.1 (pip install django redis). Kein laufendes Redis: Die Demo zeigt gerade
           den Ausfall und richtet den Cache auf einen toten Port.
Starten:   python session-store-redis-tolerant.py
Geprüft:   ja, am 2026-11-15 mit python session-store-redis-tolerant.py (Python 3.13, Django 6.1.3, SQLite im Speicher)
"""

import logging

from django.contrib.sessions.backends import cached_db

logger = logging.getLogger("django.contrib.sessions")


class _Tolerant:
    """Cache-Wrapper: Fehler bei den Zugriffen, die Django selbst nicht absichert, werden verschluckt.

    Was Django (Stand 6.1) schon selbst verträgt: ein fehlgeschlagenes Lesen aus dem Cache (dann wird aus der
    DB gelesen) und das Durchschreiben beim Speichern. Was fehlt, steht hier. Vor dem Übernehmen in eine
    andere Django-Version in cached_db.py nachsehen, welche Zugriffe dort ungeschützt sind.
    """

    def __init__(self, cache):
        self._real = cache

    # Nur für Namen, die es hier NICHT gibt (get, aget, ...): unverändert durchreichen.
    def __getattr__(self, name):
        return getattr(self._real, name)

    # Nachfüllen nach einem DB-Lesen. Schlägt es fehl, ist nur der nächste Zugriff wieder langsam.
    def set(self, *args, **kwargs):
        try:
            return self._real.set(*args, **kwargs)
        except Exception:
            logger.warning("session cache unavailable (set)")

    # Logout / Schlüsselwechsel. Die Session ist in der DB gelöscht; ein übrig gebliebener Cache-Eintrag
    # ist die offene Flanke dieses Musters: Kommt Redis mit altem Inhalt zurück, gilt die Session bis zum
    # Ablauf des Eintrags weiter. Wer das nicht tragen kann, leert nach einem Ausfall den Session-Cache.
    def delete(self, *args, **kwargs):
        try:
            return self._real.delete(*args, **kwargs)
        except Exception:
            logger.warning("session cache unavailable (delete)")

    # "key in cache" (exists): Bei Fehler "nicht im Cache" antworten, dann fragt Django die DB.
    def __contains__(self, key):
        try:
            return key in self._real
        except Exception:
            return False


class SessionStore(cached_db.SessionStore):
    # Django sucht in dem Modul aus SESSION_ENGINE genau diesen Klassennamen.
    def __init__(self, session_key=None):
        super().__init__(session_key)
        self._cache = _Tolerant(self._cache)


# Die async-Methoden (aset, adelete, ...) laufen über __getattr__ ungeschützt durch. Wer Sessions in
# async-Views benutzt, ergänzt sie nach demselben Schema.
# Dazu gehören kurze Timeouts am Cache (socket_connect_timeout, socket_timeout ~1 s), sonst wartet jeder
# Request bei hängendem Redis lange, bevor der Fehler überhaupt kommt.


# ---------- Demo ----------

def demo() -> None:
    import django
    from django.conf import settings
    from django.core.management import call_command

    settings.configure(
        INSTALLED_APPS=["django.contrib.sessions"],
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
        # Im Projekt: SESSION_ENGINE = "config.sessions" (Modulpfad, nicht Klassenpfad).
        SESSION_ENGINE=__name__,
        CACHES={
            "default": {
                "BACKEND": "django.core.cache.backends.redis.RedisCache",
                "LOCATION": "redis://127.0.0.1:1/0",  # hier lauscht nichts: jeder Zugriff wirft
                "OPTIONS": {"socket_connect_timeout": 1, "socket_timeout": 1},
            }
        },
        SECRET_KEY="demo-only-not-a-real-key",  # Sessions werden signiert
        USE_TZ=True,
    )
    django.setup()
    call_command("migrate", verbosity=0)
    logging.disable(logging.CRITICAL)  # die erwarteten Warnungen nicht ausgeben

    # Anlegen und Speichern klappt auch mit dem Standard-Backend (Django sichert das selbst ab).
    session = SessionStore()
    session["user_id"] = 7
    session.save()
    key = session.session_key

    # Standard-Backend: Lesen holt den Wert aus der DB und scheitert dann beim Nachfüllen des Caches.
    stock = cached_db.SessionStore(key)
    try:
        stock["user_id"]
        raise AssertionError("das Standard-Backend hätte beim Nachfüllen werfen müssen")
    except AssertionError:
        raise
    except Exception as exc:
        stock_error = type(exc).__name__

    # Mit dem Wrapper: gleiche Lage, aber der Request läuft weiter.
    assert SessionStore(key)["user_id"] == 7
    assert SessionStore(key).exists(key)

    # Logout: Löschen in der DB gelingt, der Fehler beim Cache-Löschen wird verschluckt.
    SessionStore(key).delete()
    assert not SessionStore(key).exists(key)
    assert SessionStore(key).get("user_id") is None

    print(f"ok (Standard-Backend scheiterte mit {stock_error})")


if __name__ == "__main__":
    demo()

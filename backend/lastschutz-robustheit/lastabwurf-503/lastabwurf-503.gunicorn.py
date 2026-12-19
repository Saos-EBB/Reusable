"""Lastabwurf im gunicorn-Worker: 503 direkt aus der Hauptschleife statt Warteschlange

Wozu:      Der gthread-Worker von gunicorn gibt jede lesbare Verbindung an einen ThreadPoolExecutor mit
           unbegrenzter Warteschlange. Bei Überlast warten Requests dort Sekunden bis Minuten, obwohl der
           Client längst aufgegeben hat. Eine Django-/WSGI-Middleware sieht den Request erst, wenn er die
           Warteschlange VERLÄSST, kann also nicht abwerfen. Diese Worker-Klasse zählt Requests pro Prozess
           (laufend + wartend) und schreibt über der Grenze eine fertige 503-Antwort direkt auf den Socket:
           kein Thread, kein Framework.
Ablauf:    1. gunicorn ruft `enqueue_req(conn)` im Hauptthread auf, sobald eine Verbindung Daten hat.
           2. Grenze erreicht und kein Health-Check -> vorgefertigte 503-Bytes senden, Verbindung schließen.
           3. Sonst Zähler +1 und normal einreihen; `finish_request` (auch Hauptthread) zählt wieder herunter.
Herkunft:  eigenes Projekt (privat): backend/config/loadshed.py, docker-compose.yml (--worker-class), backend/tests/test_loadshed.py
Braucht:   gunicorn (geprüft mit 27.0.1, Python 3.13). Achtung: `enqueue_req`/`finish_request`/`nr_conns`
           sind Interna des gthread-Workers; nach einem gunicorn-Update diese Datei erneut prüfen.
Starten:   Im Projekt als `loadshed.py` ablegen (Modulname ohne Bindestrich), dann:
             LOADSHED_MAX_INFLIGHT=8 gunicorn app:application --worker-class loadshed.LoadShedWorker --threads 4
           Selbsttest ohne Server:  python lastabwurf-503.gunicorn.py
Geprüft:   ja, am 2026-11-15 mit `python lastabwurf-503.gunicorn.py` und einem echten gunicorn-Lauf
           (Grenze 2, fünf gleichzeitige Requests an eine 0,5-s-Route: 2x 200, 3x 503, /health 200)

Wichtig: In dieser Datei kein Django/App-Import. gunicorn lädt die Worker-Klasse, BEVOR die Anwendung
geladen ist; ein App-Import hier würde Settings zu früh oder doppelt initialisieren.
"""

import json
import os
import socket

RETRY_AFTER_S = 1
_BODY = json.dumps({"error": "overloaded", "retry_after": RETRY_AFTER_S}).encode()
# Die Antwort wird einmal beim Import gebaut. Unter Überlast soll das Abwerfen so billig wie möglich sein.
RESPONSE = (
    b"HTTP/1.1 503 Service Unavailable\r\n"
    b"Content-Type: application/json\r\n"
    b"Retry-After: " + str(RETRY_AFTER_S).encode() + b"\r\n"
    b"Content-Length: " + str(len(_BODY)).encode() + b"\r\n"
    b"Connection: close\r\n\r\n" + _BODY
)
# Anfang der Request-Zeile der Health-Route. Mit Leerzeichen am Ende, damit "/healthz" nicht mit durchrutscht.
NEVER_SHED = (b"GET /health ", b"HEAD /health ")


def max_inflight() -> int:
    """Grenze aus der Umgebung; fehlt sie oder ist sie 0/kaputt, ist der Abwurf aus (normaler gthread)."""
    try:
        return max(0, int(os.environ.get("LOADSHED_MAX_INFLIGHT", "0")))
    except ValueError:
        return 0


def exempt(sock: socket.socket) -> bool:
    """True = nicht abwerfen. Schaut mit MSG_PEEK in den Puffer, OHNE Bytes zu verbrauchen;
    gunicorn parst den Request danach ganz normal.
    Ist die Request-Zeile noch nicht da, lässt sich nicht sagen, was es ist -> im Zweifel durchlassen."""
    try:
        head = sock.recv(32, socket.MSG_PEEK | socket.MSG_DONTWAIT)
    except (BlockingIOError, InterruptedError):
        return True
    except OSError:
        return False  # Socket ist kaputt, der Abwurf räumt ihn ab
    return not head or head.startswith(NEVER_SHED)


class LoadShedMixin:
    """Die Logik als Mixin, damit der Selbsttest unten ohne gunicorn läuft.
    `enqueue_req` und `finish_request` laufen beide im Hauptthread des Workers: ein einfacher
    Zähler ohne Lock reicht. Gezählt wird pro Prozess; Gesamtgrenze = Grenze x Anzahl Worker."""

    def init_process(self):
        self.max_inflight = max_inflight()
        self.inflight = 0
        self.shed = 0
        super().init_process()  # blockiert bis zum Ende des Workers, darum zuletzt

    def enqueue_req(self, conn):
        if self.max_inflight and self.inflight >= self.max_inflight and not exempt(conn.sock):
            self.reject(conn)
            return
        self.inflight += 1
        super().enqueue_req(conn)

    def finish_request(self, conn, fs):
        self.inflight -= 1
        super().finish_request(conn, fs)

    def reject(self, conn):
        self.shed += 1
        try:
            # Kurz blockierend senden, mit Timeout: ein Client, der nicht liest, darf die Hauptschleife nicht aufhalten.
            conn.sock.setblocking(True)
            conn.sock.settimeout(1)
            conn.sock.sendall(RESPONSE)
        except OSError:
            pass
        finally:
            # gunicorn zählt offene Verbindungen selbst mit; ohne das Herunterzählen nimmt der Worker
            # irgendwann keine neuen Verbindungen mehr an.
            self.nr_conns -= 1
            conn.close()


try:
    from gunicorn.workers.gthread import ThreadWorker

    class LoadShedWorker(LoadShedMixin, ThreadWorker):
        """Das ist die Klasse für --worker-class."""
except ImportError:  # nur für den Selbsttest ohne installiertes gunicorn
    ThreadWorker = None


# ---------------------------------------------------------------------------------------------
# Selbsttest: Mixin über einem nachgebauten Basis-Worker, echte Sockets per socketpair.
# ---------------------------------------------------------------------------------------------
if __name__ == "__main__":

    class FakeBase:
        def __init__(self):
            self.nr_conns = 0
            self.queued = []

        def init_process(self):
            pass

        def enqueue_req(self, conn):
            self.queued.append(conn)

        def finish_request(self, conn, fs):
            pass

    class FakeConn:
        def __init__(self, request: bytes):
            self.client, self.sock = socket.socketpair()
            self.client.sendall(request)

        def close(self):
            self.sock.close()

    class Worker(LoadShedMixin, FakeBase):
        pass

    os.environ["LOADSHED_MAX_INFLIGHT"] = "2"
    w = Worker()
    w.init_process()
    w.nr_conns = 4

    a, b = FakeConn(b"GET /work HTTP/1.1\r\n\r\n"), FakeConn(b"GET /work HTTP/1.1\r\n\r\n")
    w.enqueue_req(a)
    w.enqueue_req(b)
    assert w.inflight == 2 and len(w.queued) == 2

    # Dritter Request: Grenze erreicht -> 503 direkt auf dem Socket, nicht eingereiht
    c = FakeConn(b"GET /work HTTP/1.1\r\n\r\n")
    w.enqueue_req(c)
    answer = c.client.recv(4096)
    assert answer.startswith(b"HTTP/1.1 503") and b"Retry-After: 1" in answer
    assert w.shed == 1 and w.inflight == 2 and len(w.queued) == 2 and w.nr_conns == 3

    # Health kommt trotzdem durch, und der Peek hat nichts verbraucht
    h = FakeConn(b"GET /health HTTP/1.1\r\n\r\n")
    w.enqueue_req(h)
    assert w.inflight == 3 and h.sock.recv(64).startswith(b"GET /health ")

    # "/healthz" ist keine Ausnahme
    assert not exempt(FakeConn(b"GET /healthz HTTP/1.1\r\n\r\n").sock)
    # Noch keine Bytes da -> im Zweifel durchlassen
    assert exempt(FakeConn(b"").sock)

    # Fertige Requests geben Plätze frei
    w.finish_request(a, None)
    w.finish_request(b, None)
    d = FakeConn(b"GET /work HTTP/1.1\r\n\r\n")
    w.enqueue_req(d)
    assert w.inflight == 2 and d in w.queued

    # Grenze 0 = aus
    os.environ["LOADSHED_MAX_INFLIGHT"] = "0"
    assert max_inflight() == 0
    print("ok: 503 über der Grenze, Health frei, Zähler stimmt")

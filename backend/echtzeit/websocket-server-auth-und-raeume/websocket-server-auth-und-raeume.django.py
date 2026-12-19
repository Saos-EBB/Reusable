"""
WebSocket-Server mit Auth im Handshake und Zustellung pro User (Variante Django Channels)

Wozu:      Live-Zustellung (Chat, Benachrichtigungen) ohne eigenes Token-System: Der Socket nutzt das
           Session-Cookie des normalen Logins. Jeder eingeloggte User hat einen Socket in der Gruppe
           `user_<id>`. Der Socket geht nur Server → Client; schreiben läuft weiter über HTTP, wo
           Validierung, CSRF und Rate-Limits schon vorhanden sind.
Ablauf:    1. ASGI-Einstieg: HTTP → Django, WebSocket → Origin-Prüfung → Session/Auth → Consumer.
           2. connect: anonym → schließen mit eigenem Code 4401; sonst Gruppe `user_<id>` betreten.
           3. Der Client darf nur `{"type": "ping"}` senden und ein Thema abonnieren (mit Rechteprüfung,
              höchstens MAX_TOPICS pro Socket). topic_visible() ist ein Platzhalter und MUSS ersetzt werden.
           4. Irgendein Code ruft `push_to_user(id, event, data)` bzw. `push_to_topic(...)`; der Channel-Layer
              ruft `deliver` im Consumer.
           5. `deliver` liest vor JEDER Zustellung die Session neu. Ist sie beendet (Logout, Passwortwechsel,
              gesperrtes Konto), wird der Socket geschlossen statt zugestellt. Bei Themen prüft `deliver`
              auch das Leserecht neu; ist es weg, verlässt der Socket die Gruppe.
           6. disconnect: Gruppen verlassen, höchstens DISCARD_SLOTS gleichzeitig.
Herkunft:  eigenes Projekt (privat): backend/chat/consumers.py, backend/config/asgi.py,
           backend/tests/asgi_helpers.py, backend/tests/test_chat_live.py, backend/tests/test_ws_disconnect.py
Braucht:   Django 6.1, channels 4.3 (Produktion zusätzlich channels-redis und uvicorn). Die Demo nimmt den
           InMemoryChannelLayer und eine SQLite-Datei im Temp-Ordner.
Starten:   pip install django channels && python websocket-server-auth-und-raeume.django.py
Geprüft:   ja, am 2026-11-15 mit python websocket-server-auth-und-raeume.django.py (Python 3.13, Django 6.1.3, channels 4.3.2);
           die Themen-Neuprüfung und MAX_TOPICS (2026-11-22) nur mit py_compile, kein Django in der Prüfumgebung.
"""

import asyncio
import json
import logging
import os
import secrets
import tempfile
import weakref
from importlib import import_module

import django
from django.conf import settings

# --- Nur für die Ein-Datei-Demo; im Projekt steht das in settings.py -------------------------------
if not settings.configured:
    settings.configure(
        SECRET_KEY=secrets.token_urlsafe(50),  # Demo: bei jedem Start neu; im Projekt aus der Umgebung
        ALLOWED_HOSTS=["localhost"],
        INSTALLED_APPS=[
            "django.contrib.auth", "django.contrib.contenttypes", "django.contrib.sessions", "channels",
        ],
        DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3",
                               "NAME": os.path.join(tempfile.mkdtemp(), "demo.sqlite3")}},
        # Produktion: channels_redis.core.RedisChannelLayer, sonst sehen sich mehrere Prozesse nicht.
        CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}},
    )
    django.setup()

# Reihenfolge im echten asgi.py: ERST `django_asgi_app = get_asgi_application()` (lädt die Apps),
# DANN alles importieren, was Modelle anfasst (channels.auth, eigene Consumer). Andersherum:
# "AppRegistryNotReady: Apps aren't loaded yet".
from channels.auth import AuthMiddlewareStack  # noqa: E402
from channels.db import database_sync_to_async  # noqa: E402
from channels.generic.websocket import AsyncJsonWebsocketConsumer  # noqa: E402
from channels.layers import get_channel_layer  # noqa: E402
from channels.routing import ProtocolTypeRouter, URLRouter  # noqa: E402
from channels.security.websocket import AllowedHostsOriginValidator  # noqa: E402
from django.contrib.auth import HASH_SESSION_KEY, SESSION_KEY, get_user_model  # noqa: E402
from django.core.asgi import get_asgi_application  # noqa: E402
from django.urls import path  # noqa: E402
from django.utils.crypto import constant_time_compare  # noqa: E402

logger = logging.getLogger("live")

# Eigener Close-Code (4000-4999 sind frei für Anwendungen). Der Client erkennt daran "nicht (mehr)
# eingeloggt" und geht zum Login, statt wie bei einem Netzabbruch endlos neu zu verbinden.
CLOSE_NOT_ALLOWED = 4401

# Brechen tausende Sockets zugleich ab (Deploy, Neustart des Proxys), verlässt jeder im selben Moment
# seine Gruppen und der Verbindungs-Pool des Redis-Channel-Layers läuft über. Darum höchstens so viele
# gleichzeitig pro Prozess. Ein asyncio.Semaphore gehört zu einem Event-Loop, deshalb einer pro Loop.
DISCARD_SLOTS = 200
# Jedes Abo ist ein Gruppeneintrag im Channel-Layer. Ohne Obergrenze füllt ein Client Redis mit Abos.
MAX_TOPICS = 50
_discard_gates: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore]" = weakref.WeakKeyDictionary()


def _discard_gate() -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    gate = _discard_gates.get(loop)
    if gate is None:
        gate = _discard_gates[loop] = asyncio.Semaphore(DISCARD_SLOTS)
    return gate


def group_name(user_id: int) -> str:
    return f"user_{user_id}"  # Gruppennamen: nur ASCII-Buchstaben, Ziffern, "-", "_", "."


@database_sync_to_async
def session_still_valid(session_key: str | None) -> bool:
    """Session und User frisch lesen. scope["user"] stammt vom Verbindungsaufbau und ist bei einem
    Socket, der stundenlang offen ist, veraltet."""
    if not session_key:
        return False
    session = import_module(settings.SESSION_ENGINE).SessionStore(session_key)
    user_id = session.get(SESSION_KEY)  # nach Logout ist die Session gelöscht → None
    if user_id is None:
        return False
    user = get_user_model().objects.filter(pk=user_id, is_active=True).first()
    # Der Session-Hash hängt am Passwort-Hash: Nach einem Passwortwechsel passt er nicht mehr,
    # und auch die Sockets der anderen Geräte enden.
    return user is not None and constant_time_compare(
        session.get(HASH_SESSION_KEY, ""), user.get_session_auth_hash()
    )


@database_sync_to_async
def topic_visible(user, topic_id: int) -> bool:
    """MUSS ERSETZT WERDEN: echte Rechteprüfung (darf dieser User dieses Thema sehen?), z. B.
    Topic.objects.filter(pk=topic_id, members=user).exists(). Bewusst kein Standardwert, damit ein
    vergessener Platzhalter nicht still alles freigibt."""
    raise NotImplementedError("topic_visible() durch die echte Rechteprüfung ersetzen")


class LiveConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        user = self.scope.get("user")
        if user is None or not user.is_authenticated:
            await self.close(code=CLOSE_NOT_ALLOWED)  # close vor accept = Handshake abgelehnt
            return
        self.session_key = self.scope["session"].session_key
        self.group = group_name(user.pk)
        self.topics: set[str] = set()
        await self.channel_layer.group_add(self.group, self.channel_name)
        await self.accept()

    async def disconnect(self, code):
        # getattr: disconnect läuft auch für Sockets, die connect nie durchlaufen haben.
        groups = [g for g in [getattr(self, "group", None), *getattr(self, "topics", set())] if g]
        async with _discard_gate():
            for group in groups:
                try:
                    await self.channel_layer.group_discard(group, self.channel_name)
                except Exception as exc:  # Socket ist ohnehin weg; der Eintrag läuft mit group_expiry ab
                    logger.warning("group_discard %s failed: %s", group, type(exc).__name__)

    async def receive_json(self, content, **kwargs):
        if not isinstance(content, dict):
            return
        if content.get("type") == "ping":
            await self.send_json({"type": "pong"})
        elif content.get("subscribe") == "topic" and type(content.get("id")) is int:  # bool ist auch int
            if len(self.topics) >= MAX_TOPICS:
                return
            if await topic_visible(self.scope["user"], content["id"]):
                group = f"topic_{content['id']}"
                self.topics.add(group)
                await self.channel_layer.group_add(group, self.channel_name)
                await self.send_json({"type": "subscribed", "data": {"topic": content["id"]}})
        # Alles andere wird still ignoriert: Der Socket ist kein Schreibweg.

    async def deliver(self, event):
        """Handler für group_send(..., {"type": "deliver", ...}). Kostet pro Zustellung einen
        Session-Lesezugriff und eine User-Abfrage; dafür bekommt ein ausgeloggter Tab nichts mehr."""
        if not await session_still_valid(self.session_key):
            await self.close(code=CLOSE_NOT_ALLOWED)
            return
        topic_id = event.get("topic")
        if topic_id is not None and not await topic_visible(self.scope["user"], topic_id):
            # Recht entzogen (aus dem Thema entfernt, Thema privat): Gruppe verlassen statt zustellen.
            group = f"topic_{topic_id}"
            self.topics.discard(group)
            await self.channel_layer.group_discard(group, self.channel_name)
            return
        await self.send_json({"type": event["event"], "data": event["data"]})


async def push_to_user(user_id: int, event: str, data: dict) -> None:
    """Aus Views/Services aufrufen (synchron: async_to_sync(push_to_user)(...)). Am besten in
    transaction.on_commit, sonst sieht der Empfänger etwas, das nach einem Rollback nie existiert hat."""
    await get_channel_layer().group_send(group_name(user_id), {"type": "deliver", "event": event, "data": data})


async def push_to_topic(topic_id: int, event: str, data: dict) -> None:
    """An alle Abonnenten eines Themas; `deliver` prüft das Leserecht pro Empfänger erneut."""
    await get_channel_layer().group_send(
        f"topic_{topic_id}", {"type": "deliver", "topic": topic_id, "event": event, "data": data}
    )


def build_application():
    return ProtocolTypeRouter({
        "http": get_asgi_application(),
        # Origin-Prüfung AUSSEN um den Auth-Stack: Browser schicken Cookies auch bei WebSockets von
        # fremden Seiten mit, und für WebSockets gibt es kein CORS. Ohne die Prüfung öffnet jede
        # fremde Seite einen eingeloggten Socket (Cross-Site WebSocket Hijacking).
        "websocket": AllowedHostsOriginValidator(
            AuthMiddlewareStack(URLRouter([path("ws", LiveConsumer.as_asgi())]))
        ),
    })


# ---------------------------------------------------------------------------------------------- Demo
if __name__ == "__main__":
    from asgiref.testing import ApplicationCommunicator
    from django.contrib.auth import BACKEND_SESSION_KEY
    from django.core.management import call_command

    # Nur Demo: Platzhalter ersetzen. Themen unter 100 sind sichtbar, Thema 7 nur bis zum Entzug.
    revoked: set[int] = set()

    @database_sync_to_async
    def topic_visible(user, topic_id: int) -> bool:  # noqa: F811 - ersetzt den Platzhalter im Modul
        return topic_id < 100 and topic_id not in revoked

    call_command("migrate", verbosity=0)
    User = get_user_model()
    user = User.objects.create_user("alice", password="erstes-passwort")

    def login_session(u) -> str:
        """Das, was django.contrib.auth.login() in die Session schreibt."""
        store = import_module(settings.SESSION_ENGINE).SessionStore()
        store[SESSION_KEY] = str(u.pk)
        store[BACKEND_SESSION_KEY] = "django.contrib.auth.backends.ModelBackend"
        store[HASH_SESSION_KEY] = u.get_session_auth_hash()
        store.save()
        return store.session_key

    application = build_application()

    class Client(ApplicationCommunicator):
        """Kleiner WebSocket-Testclient direkt auf asgiref (channels.testing verlangt daphne)."""

        def __init__(self, session_key=None, origin=b"http://localhost"):
            headers = [(b"origin", origin)]
            if session_key:
                headers.append((b"cookie", f"sessionid={session_key}".encode()))
            super().__init__(application, {
                "type": "websocket", "path": "/ws", "headers": headers, "subprotocols": [],
                "query_string": b"", "client": ("127.0.0.1", 50000), "server": ("localhost", 80),
            })

        async def open(self):
            await self.send_input({"type": "websocket.connect"})
            return await self.receive_output(2)

        async def send(self, data):
            await self.send_input({"type": "websocket.receive", "text": json.dumps(data)})

        async def recv(self):
            out = await self.receive_output(2)
            return json.loads(out["text"]) if out["type"] == "websocket.send" else out

    async def scenario():
        anon = Client()
        assert await anon.open() == {"type": "websocket.close", "code": CLOSE_NOT_ALLOWED}

        foreign = Client(session_key, origin=b"https://evil.example.com")
        assert (await foreign.open())["type"] == "websocket.close"  # Origin nicht in ALLOWED_HOSTS

        ws = Client(session_key)
        assert (await ws.open())["type"] == "websocket.accept"
        await ws.send({"type": "ping"})
        assert await ws.recv() == {"type": "pong"}
        await ws.send({"subscribe": "topic", "id": 7})
        assert await ws.recv() == {"type": "subscribed", "data": {"topic": 7}}
        await ws.send({"subscribe": "topic", "id": 500})  # nicht sichtbar → keine Antwort
        await ws.send({"type": "message", "text": "ignoriert"})

        await push_to_user(user.pk, "notification", {"text": "hallo"})
        assert await ws.recv() == {"type": "notification", "data": {"text": "hallo"}}

        await push_to_topic(7, "post", {"n": 1})
        assert await ws.recv() == {"type": "post", "data": {"n": 1}}
        revoked.add(7)  # Leserecht entzogen: nichts mehr zustellen, Gruppe verlassen
        await push_to_topic(7, "post", {"n": 2})
        await push_to_user(user.pk, "notification", {"text": "nach entzug"})
        assert await ws.recv() == {"type": "notification", "data": {"text": "nach entzug"}}

        # Passwortwechsel auf einem anderen Gerät: die nächste Zustellung schließt den Socket.
        await database_sync_to_async(change_password)()
        await push_to_user(user.pk, "notification", {"text": "geheim"})
        assert await ws.recv() == {"type": "websocket.close", "code": CLOSE_NOT_ALLOWED}
        await ws.send_input({"type": "websocket.disconnect", "code": 1006})
        await ws.wait(2)

    def change_password():
        user.set_password("zweites-passwort")
        user.save()

    session_key = login_session(user)
    asyncio.run(scenario())
    print("ok: Handshake-Auth, Zustellung pro User, Session-Prüfung pro Zustellung")

"""
Zentrale Liste von Fehlercodes; jede Antwort hat dieselbe Form

Wozu:      Wenn jede Route ihre Fehler selbst formuliert, bekommt das Frontend mal {"detail": "..."},
           mal {"message": [...]}, mal eine HTML-Seite, und übersetzen lässt sich nichts. Hier steht jeder
           Fehler als Code in EINER Tabelle; das Backend liefert nur Codes, das Frontend die Texte.
Ablauf:    1. Tabelle CODES: code → (HTTP-Status, Bedeutung für Entwickler).
           2. Fachcode wirft ApiError("code", detail); ein unbekannter Code scheitert sofort (Tippfehler).
           3. Exception-Handler der API machen aus ALLEM dieselbe Form {"error": code, "detail": {...}}:
              ApiError, Validierungsfehler (Feld → Liste von Fehlercodes), 404, Framework-HttpError
              und als Letztes jede unbekannte Ausnahme (loggen, "server_error" ohne Details).
           4. Eine Middleware fängt 404/405, die nie bei einem Handler ankommen (unbekannte Route).
           5. Ein Kommando erzeugt die Doku-Tabelle aus CODES; sie kann nicht veralten.
Herkunft:  eigenes Projekt (privat): backend/config/errors.py, backend/config/api.py (Exception-Handler),
           backend/accounts/management/commands/list_error_codes.py, docs/error-codes.md,
           backend/tests/test_errors.py
Braucht:   Django 6.1, django-ninja 1.8 (zieht pydantic 2)
Starten:   pip install django django-ninja && python zentrale-fehlercodes.py
Geprüft:   ja, am 2026-11-15 mit python zentrale-fehlercodes.py (Python 3.13, Django 6.1.3, django-ninja 1.8.0)
"""

import logging

import django
from django.conf import settings

if not settings.configured:  # nur für die Ein-Datei-Demo
    settings.configure(
        SECRET_KEY="demo-secret-nur-fuer-das-beispiel",
        ROOT_URLCONF=__name__,
        ALLOWED_HOSTS=["testserver"],
        MIDDLEWARE=[f"{__name__}.api_error_middleware"],
    )
    django.setup()

from django.http import Http404, JsonResponse  # noqa: E402
from django.urls import path  # noqa: E402
from ninja import NinjaAPI, Schema  # noqa: E402
from ninja.errors import HttpError, ValidationError  # noqa: E402
from pydantic import Field  # noqa: E402

API_PREFIX = "/api/v1/"

# ------------------------------------------------------------------------------- die Tabelle
# code → (HTTP-Status, Bedeutung). Die Bedeutung ist für Entwickler; Nutzer sehen den Text des Frontends.
CODES: dict[str, tuple[int, str]] = {
    "validation_failed": (422, "Eingabe ungültig; detail.fields = Feld → Liste von Fehlercodes"),
    "bad_request": (400, "Anfrage nicht lesbar (z. B. Body kein gültiges JSON)"),
    "not_authenticated": (401, "Nicht eingeloggt"),
    "forbidden": (403, "Eingeloggt, aber keine Berechtigung"),
    "not_found": (404, "Ressource oder Route existiert nicht"),
    "method_not_allowed": (405, "HTTP-Methode für diese Route nicht erlaubt"),
    "conflict": (409, "Zustand passt nicht (z. B. doppelt angelegt)"),
    "rate_limited": (429, "Zu viele Anfragen; detail.retry_after (Sekunden)"),
    "server_error": (500, "Unerwarteter Fehler; Details nur im Log"),
    # Login: IMMER derselbe Code, egal ob die Adresse unbekannt oder das Passwort falsch ist.
    # Zwei Codes würden verraten, welche Adressen ein Konto haben.
    "invalid_credentials": (400, "E-Mail oder Passwort falsch (immer gleich)"),
    "nickname_taken": (409, "Nickname schon vergeben"),
}


class ApiError(Exception):
    """Der einzige Weg, aus Fachcode einen Fehler zu melden."""

    def __init__(self, code: str, detail: dict | None = None):
        if code not in CODES:
            # Scheitert beim ersten Testlauf statt als unübersetzter Code beim Nutzer.
            raise ValueError(f"unknown error code: {code}")
        super().__init__(code)
        self.code = code
        self.status = CODES[code][0]
        self.detail = detail or {}


def error_response(code: str, detail: dict | None = None) -> JsonResponse:
    # "detail" ist immer da (notfalls leer): Das Frontend muss nie prüfen, ob der Schlüssel existiert.
    return JsonResponse({"error": code, "detail": detail or {}}, status=CODES[code][0])


# ------------------------------------------------------------------------------- Exception-Handler
api = NinjaAPI()


@api.exception_handler(ApiError)
def _api_error(request, exc: ApiError):
    return error_response(exc.code, exc.detail)


@api.exception_handler(ValidationError)
def _validation_error(request, exc: ValidationError):
    fields: dict[str, list[str]] = {}
    for err in exc.errors:
        # loc = (Quelle, *Pfad), z. B. ("body", "payload", "name") → "name"; ohne Pfad → "__all__".
        # err["type"] ist der stabile pydantic-Code ("string_too_short"), err["msg"] nur englischer Text.
        key = ".".join(str(p) for p in err["loc"][2:]) or "__all__"
        fields.setdefault(key, []).append(err["type"])
    return error_response("validation_failed", {"fields": fields})


@api.exception_handler(Http404)
def _not_found(request, exc):
    return error_response("not_found")


# Fehler, die das Framework selbst wirft (Auth, kaputter Body), auf eigene Codes abbilden.
_HTTP_ERROR_CODES = {400: "bad_request", 401: "not_authenticated", 403: "forbidden", 404: "not_found"}


@api.exception_handler(HttpError)
def _http_error(request, exc: HttpError):
    code = _HTTP_ERROR_CODES.get(exc.status_code)
    return error_response(code) if code else _server_error(request, exc)


@api.exception_handler(Exception)
def _server_error(request, exc):
    # Loggen mit Traceback, nach außen nichts: Meldungen unbekannter Fehler enthalten SQL, Pfade, Daten.
    # "django.request" speist auch Djangos Fehler-Mails an ADMINS.
    logging.getLogger("django.request").error(
        "Internal Server Error: %s", request.path, exc_info=exc, extra={"status_code": 500, "request": request}
    )
    return error_response("server_error")


def api_error_middleware(get_response):
    """404/405, die nie einen Handler erreichen (unbekannte Route), kämen sonst als Djangos HTML-Seite."""

    def middleware(request):
        response = get_response(request)
        if not request.path.startswith(API_PREFIX) or response.get("Content-Type", "").startswith("application/json"):
            return response
        if response.status_code == 404:
            return error_response("not_found")
        if response.status_code == 405:
            return error_response("method_not_allowed")
        return response

    return middleware


# ------------------------------------------------------------------------------- Doku aus der Tabelle
def render_error_docs() -> str:
    """Im Projekt ein Management-Kommando: `python manage.py list_error_codes > docs/error-codes.md`."""
    lines = [
        "# Fehler-Codes",
        "",
        "Erzeugt aus CODES. Nicht von Hand bearbeiten.",
        "",
        'Format jeder Fehlerantwort: `{"error": "<code>", "detail": {...}}`.',
        "",
        "| Code | HTTP | Bedeutung |",
        "|------|------|-----------|",
    ]
    lines += [f"| `{code}` | {status} | {text} |" for code, (status, text) in CODES.items()]
    return "\n".join(lines)


# ------------------------------------------------------------------------------- Beispielrouten
class SignupIn(Schema):
    nickname: str = Field(min_length=3)
    age: int


@api.post("/signup")
def signup(request, payload: SignupIn):
    if payload.nickname.lower() == "admin":
        raise ApiError("nickname_taken", {"suggestion": f"{payload.nickname}2"})
    return {"ok": True}


@api.get("/items/{item_id}")
def item(request, item_id: int):
    if item_id == 0:
        raise ZeroDivisionError("interner Rechenfehler mit geheimen Details")
    raise Http404


urlpatterns = [path("api/v1/", api.urls)]

# ------------------------------------------------------------------------------------------- Demo
if __name__ == "__main__":
    from django.test import Client

    logging.getLogger("django.request").disabled = True  # die absichtliche 500 nicht ausgeben
    client = Client(raise_request_exception=False)

    def call(method, url, body=None):
        r = getattr(client, method)(url, data=body, content_type="application/json")
        return r.status_code, r.json()

    assert call("post", "/api/v1/signup", {"nickname": "admin", "age": 30}) == (
        409, {"error": "nickname_taken", "detail": {"suggestion": "admin2"}})
    assert call("post", "/api/v1/signup", {"nickname": "ab", "age": "x"}) == (
        422, {"error": "validation_failed", "detail": {"fields": {"nickname": ["string_too_short"], "age": ["int_parsing"]}}})
    assert call("post", "/api/v1/signup", "{kaputt") == (400, {"error": "bad_request", "detail": {}})
    assert call("get", "/api/v1/items/5") == (404, {"error": "not_found", "detail": {}})
    assert call("get", "/api/v1/gibt-es-nicht") == (404, {"error": "not_found", "detail": {}})
    assert call("get", "/api/v1/signup") == (405, {"error": "method_not_allowed", "detail": {}})
    assert call("get", "/api/v1/items/0") == (500, {"error": "server_error", "detail": {}})  # nichts Internes

    try:
        ApiError("nickname_takn")
        raise AssertionError("Tippfehler im Code muss auffallen")
    except ValueError:
        pass

    docs = render_error_docs()
    assert "| `nickname_taken` | 409 | Nickname schon vergeben |" in docs
    assert docs.count("\n| `") == len(CODES)
    print("ok: alle Fehler haben die Form {error, detail}; Doku kommt aus der Tabelle")

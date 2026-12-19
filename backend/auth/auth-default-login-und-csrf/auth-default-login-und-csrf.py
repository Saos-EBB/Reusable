"""
API-Auth als Standard "eingeloggt", offene Routen ausdrücklich, Rollen mit Rangfolge

Wozu:      Vergisst man bei einer neuen Route die Auth-Angabe, soll sie geschützt sein und nicht offen.
           Deshalb verlangt die API für JEDE Operation eine Session; wer eine offene Route will, muss das
           hinschreiben (`auth=None` für Lesen, `auth=require_csrf` für Schreiben ohne Login).
Ablauf:    1. `NinjaAPI(auth=session_auth)` setzt den Standard für alle Routen.
           2. Jede Auth-Funktion prüft zuerst CSRF selbst (Ninja nimmt seine Views von Djangos
              CSRF-Middleware aus und prüft nur bei seiner eigenen Cookie-Auth-Klasse).
           3. Ist `request.user` anonym, steht aber noch ein User in der Session (gesperrt/gelöscht),
              wird die Session an dieser Stelle beendet.
           4. Lese-Requests zählen gegen ein Limit pro Konto, Schreib-Requests verlangen die aktuelle
              Einwilligung (AGB-Version).
           5. Einwilligungs-Routen nehmen eine Variante ohne Schritt 4, sonst käme man nie wieder hinein.
           6. `require_role("moderator")` ist eine Klasse mit `__call__`: gleiche Prüfungen plus Rangvergleich.
Nicht enthalten: Drosselung der Login-Route. `auth=require_csrf` (Login/Registrierung) hat kein Limit; das
           gezeigte Limit zählt nur Lese-Requests eingeloggter Konten. Ohne eigene Drosselung ist
           Passwort-Durchprobieren ungebremst. Muster dafür: backend/lastschutz-robustheit/rate-limit-mit-redis.
Herkunft:  eigenes Projekt (privat): backend/accounts/auth.py, backend/config/api.py, backend/tests/test_require_role.py
Braucht:   Django 6.1, django-ninja 1.8 (geprüft mit Python 3.13). Keine Dienste: SQLite im Speicher, LocMem-Cache.
Starten:   python auth-default-login-und-csrf.py
Geprüft:   ja, am 2026-11-15 mit `python auth-default-login-und-csrf.py` (Django 6.1.3, django-ninja 1.8.0)
"""

import django
from django.conf import settings

# Eine Datei statt eines Projekts: Einstellungen direkt setzen. In einem echten Projekt steht das in settings.py.
settings.configure(
    SECRET_KEY="nur-fuer-die-demo",
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
    INSTALLED_APPS=["django.contrib.contenttypes", "django.contrib.auth", "django.contrib.sessions"],
    MIDDLEWARE=[
        "django.contrib.sessions.middleware.SessionMiddleware",
        "django.middleware.csrf.CsrfViewMiddleware",  # muss bleiben: check_csrf() benutzt sie
        "django.contrib.auth.middleware.AuthenticationMiddleware",
    ],
    AUTHENTICATION_BACKENDS=["__main__.Backend"],
    ROOT_URLCONF="__main__",
    ALLOWED_HOSTS=["testserver"],
    USE_TZ=True,
)
django.setup()

from django.contrib.auth import SESSION_KEY, authenticate, get_user_model, login  # noqa: E402
from django.contrib.auth.backends import ModelBackend  # noqa: E402
from django.core.cache import cache  # noqa: E402
from django.db import models  # noqa: E402
from django.http import JsonResponse  # noqa: E402
from django.middleware.csrf import get_token  # noqa: E402
from django.urls import path  # noqa: E402
from ninja import NinjaAPI, Schema  # noqa: E402
from ninja.utils import check_csrf  # noqa: E402

User = get_user_model()

ROLES = ("user", "moderator", "admin", "owner")  # Reihenfolge = Rang
ROLE_RANK = {role: rank for rank, role in enumerate(ROLES)}
CURRENT_TERMS_VERSION = 2
READS_PER_MINUTE = 3  # für die Demo klein
SAFE_METHODS = ("GET", "HEAD", "OPTIONS")


class Account(models.Model):
    """Rolle, Sperre und Einwilligung. Im Projekt sind das Felder des eigenen User-Modells;
    hier ein Anhang an Djangos User, damit die Datei ohne eigene App läuft."""

    user = models.OneToOneField(User, primary_key=True, on_delete=models.CASCADE)
    role = models.CharField(max_length=20, default="user")
    blocked = models.BooleanField(default=False)
    terms_version = models.IntegerField(default=0)

    class Meta:
        app_label = "auth"


class Backend(ModelBackend):
    def get_user(self, user_id):
        # Läuft bei jedem Request. Gesperrte gelten hier schon als "kein User": so braucht die
        # Auth-Funktion unten keine zusätzliche Query, um die Sperre zu bemerken.
        user = User.objects.select_related("account").filter(pk=user_id).first()
        return user if user is not None and not user.account.blocked else None


class ApiError(Exception):
    STATUS = {"csrf_failed": 403, "forbidden": 403, "rate_limited": 429, "consent_required": 403,
              "invalid_credentials": 401}

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


# --- die Auth-Funktionen -------------------------------------------------------------------------------


def _enforce_csrf(request) -> None:
    # check_csrf gibt None zurück, wenn alles passt, sonst eine fertige 403-Antwort.
    if request.method not in SAFE_METHODS and check_csrf(request) is not None:
        raise ApiError("csrf_failed")


def require_csrf(request):
    """Offene Schreib-Route (Login, Registrierung): kein Login nötig, darf aber nicht von einer
    fremden Seite aus auslösbar sein. Rückgabe True = "Auth bestanden"."""
    _enforce_csrf(request)
    return True


def _logged_in_user(request):
    _enforce_csrf(request)
    if request.user.is_authenticated:
        return request.user
    if SESSION_KEY in request.session:
        # Session zeigt auf einen User, den das Backend nicht mehr herausgibt: Session wegwerfen,
        # sonst trägt der Browser sie bis zum Ablauf weiter mit.
        request.session.flush()
    return None  # None → Ninja antwortet 401


def _hit(key: str, limit: int, window_s: int) -> None:
    """Fester Zeitraum-Zähler im Cache. Fällt der Cache aus, lassen wir Lese-Requests durch
    (fail-open): lieber kurz ohne Limit als die ganze API tot."""
    try:
        if cache.add(key, 1, window_s):
            return
        count = cache.incr(key)
    except Exception:
        return
    if count > limit:
        raise ApiError("rate_limited")


def session_auth(request):
    """Der Standard für alle Routen."""
    user = _logged_in_user(request)
    if user is None:
        return None
    if request.method in SAFE_METHODS:
        _hit(f"read:{user.pk}", READS_PER_MINUTE, 60)
    elif user.account.terms_version < CURRENT_TERMS_VERSION:
        raise ApiError("consent_required")
    return user


def session_auth_consent_exempt(request):
    """Eingeloggt, ohne Einwilligungs-Prüfung: genau für die Routen, mit denen man einwilligt,
    widerruft oder das Konto löscht. Ohne diese Variante sperrt eine neue AGB-Version alle aus."""
    return _logged_in_user(request)


class require_role:  # noqa: N801 – wird wie eine Funktion benutzt: auth=require_role("moderator")
    """Eingeloggt (alles aus session_auth) und mindestens min_role.
    Klasse mit __call__ statt Funktion-in-Funktion: der Parameter wird beim Import geprüft
    (Tippfehler fällt beim Start auf, nicht erst im Request) und __repr__ macht Routenlisten lesbar."""

    def __init__(self, min_role: str):
        if min_role not in ROLE_RANK:
            raise ValueError(f"unknown role {min_role!r}")
        self.min_role = min_role

    def __call__(self, request):
        user = session_auth(request)
        if user is None:
            return None  # nicht eingeloggt → 401
        if ROLE_RANK[user.account.role] < ROLE_RANK[self.min_role]:
            raise ApiError("forbidden")  # eingeloggt, aber Rang zu niedrig → 403
        return user

    def __repr__(self) -> str:
        return f"require_role({self.min_role!r})"


# --- die API -------------------------------------------------------------------------------------------

api = NinjaAPI(auth=session_auth)  # <- die eine Zeile, um die es geht


@api.exception_handler(ApiError)
def _api_error(request, exc: ApiError):
    return JsonResponse({"error": exc.code}, status=ApiError.STATUS[exc.code])


class LoginIn(Schema):
    username: str
    password: str


@api.get("/csrf", auth=None)  # offen und lesend: ausdrücklich auth=None
def csrf(request):
    return {"token": get_token(request)}  # setzt auch das csrftoken-Cookie


@api.post("/login", auth=require_csrf)  # offen und schreibend: CSRF-Prüfung bleibt
def do_login(request, data: LoginIn):
    user = authenticate(request, username=data.username, password=data.password)
    if user is None or user.account.blocked:
        raise ApiError("invalid_credentials")
    login(request, user)
    return {"ok": True}


@api.get("/me")  # keine Angabe → Standard greift
def me(request):
    return {"name": request.auth.username, "role": request.auth.account.role}


@api.post("/posts")
def create_post(request):
    return {"created": True}


@api.post("/consent", auth=session_auth_consent_exempt)
def accept_terms(request):
    Account.objects.filter(pk=request.auth.pk).update(terms_version=CURRENT_TERMS_VERSION)
    return {"ok": True}


@api.get("/reports", auth=require_role("moderator"))
def reports(request):
    return {"reports": []}


urlpatterns = [path("api/", api.urls)]


# --- Demo ----------------------------------------------------------------------------------------------

if __name__ == "__main__":
    from django.core.management import call_command
    from django.db import connection
    from django.test import Client

    call_command("migrate", verbosity=0)
    with connection.schema_editor() as editor:
        editor.create_model(Account)

    def make(name, role):
        user = User.objects.create_user(name, password="pw-" + name)
        Account.objects.create(user=user, role=role)
        return user

    anna, mod = make("anna", "user"), make("mod", "moderator")

    def client_for(name):
        c = Client(enforce_csrf_checks=True)  # der Test-Client schaltet CSRF sonst ab
        token = c.get("/api/csrf").json()["token"]
        post = lambda url, data=None: c.post(url, data or {}, content_type="application/json",  # noqa: E731
                                             headers={"X-CSRFToken": token})
        if name:
            assert post("/api/login", {"username": name, "password": "pw-" + name}).status_code == 200
            # login() tauscht das CSRF-Token aus (rotate_token): neu holen, sonst 403 beim nächsten POST.
            token = c.get("/api/csrf").json()["token"]
        return c, post

    # 1. Ohne Login: Standard greift → 401. Offene Route geht.
    guest, guest_post = client_for(None)
    assert guest.get("/api/me").status_code == 401
    assert guest.get("/api/csrf").status_code == 200

    # 2. Schreiben ohne CSRF-Token wird abgelehnt, auch auf der offenen Login-Route.
    r = guest.post("/api/login", {"username": "anna", "password": "pw-anna"}, content_type="application/json")
    assert (r.status_code, r.json()["error"]) == (403, "csrf_failed")

    # 3. Eingeloggt lesen geht; schreiben erst nach der Einwilligung.
    c, post = client_for("anna")
    assert c.get("/api/me").json() == {"name": "anna", "role": "user"}
    assert post("/api/posts").json() == {"error": "consent_required"}
    assert post("/api/consent").status_code == 200  # Variante ohne Einwilligungs-Prüfung
    assert post("/api/posts").json() == {"created": True}

    # 4. Rollen: user < moderator. Nicht eingeloggt = 401, Rang zu niedrig = 403.
    assert guest.get("/api/reports").status_code == 401
    assert c.get("/api/reports").status_code == 403
    m, _ = client_for("mod")
    assert m.get("/api/reports").status_code == 200
    try:
        require_role("superadmin")
        raise AssertionError("unbekannte Rolle muss sofort auffallen")
    except ValueError:
        pass

    # 5. Lese-Limit pro Konto (3 pro Minute in der Demo; /me und /reports zählten schon).
    assert c.get("/api/me").status_code == 200
    assert c.get("/api/me").status_code == 429

    # 6. Sperre: der nächste Request beendet die Session.
    cache.clear()
    Account.objects.filter(pk=mod.pk).update(blocked=True)
    assert m.get("/api/me").status_code == 401
    from django.contrib.sessions.models import Session

    assert all(str(mod.pk) != s.get_decoded().get(SESSION_KEY) for s in Session.objects.all())

    print("ok: Standard-Login, CSRF, Einwilligung, Rollen, Limit, Sperre")

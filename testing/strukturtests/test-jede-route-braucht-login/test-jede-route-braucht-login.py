"""
Strukturtest: jede API-Route braucht Login, außer sie steht mit Grund auf einer Liste

Wozu:      Eine vergessene Auth-Angabe an einer neuen Route fällt in keinem Fachtest auf: die Route
           funktioniert ja. Dieser Test läuft über ALLE registrierten Operationen der API und schaut
           sich ihre Auth-Callbacks an. Offene Routen müssen in einer Tabelle stehen, mit Art und
           Begründung. Eine neue offene Route ohne Eintrag lässt den Test scheitern.
Ablauf:    1. `operations(api)` liest die echte Router-Struktur aus (Methode, voller Pfad, Auth-Callbacks).
           2. `kind()` ordnet die Callbacks einer bekannten Art zu: open, csrf, login, role.
              Alles andere ist "unexpected" und damit ein Fehler (unbekannter Schutz = ungeprüfter Schutz).
           3. open/csrf nur, wenn (Methode, Pfad) in OPEN_ROUTES steht und die Art dort stimmt.
           4. Einträge in OPEN_ROUTES, die es nicht mehr gibt, sind ebenfalls ein Fehler.
           5. Zusätzlich per HTTP: jede Rollen-Route antwortet ohne Login mit 401, als normaler Nutzer mit 403.
Herkunft:  eigenes Projekt (privat): backend/tests/test_route_auth.py
Braucht:   Django, django-ninja, pytest (geprüft mit Django 6.1, django-ninja 1.8, pytest 9.2, Python 3.13).
           Keine Datenbank.
Starten:   pytest test-jede-route-braucht-login.py
Geprüft:   ja, am 2026-11-16 mit `pytest -q test-jede-route-braucht-login.py`

Fallstricke:
- Geprüft wird, was der Router wirklich registriert hat, nicht eine handgepflegte Routenliste.
  Die Liste gibt es nur für die AUSNAHMEN, und sie enthält den Grund als Text. Das zwingt zum Begründen
  und macht jede neue offene Route im Review sichtbar.
- `api._get_bound_routers()` ist eine interne Funktion von django-ninja (Unterstrich). Nach einem
  Versions-Update kann sie anders heißen. `test_inventory_is_not_empty` fängt den Fall ab, dass die
  Schleife dann still über nichts läuft und alles grün bleibt.
- Anlass im Original war ein Fehler in einem Rollen-Guard. Deshalb reicht die Strukturprüfung allein
  nicht: Schritt 5 ruft die Rollen-Routen wirklich auf.
"""

import re

import django
from django.conf import settings

# Nur für das eigenständige Beispiel: Django ohne Projekt konfigurieren. Im Projekt entfällt der Block.
if not settings.configured:
    settings.configure(SECRET_KEY="example-only", ROOT_URLCONF=__name__, ALLOWED_HOSTS=["*"], DEBUG=False)
    django.setup()

from django.test import Client  # noqa: E402
from django.urls import path  # noqa: E402
from ninja import NinjaAPI, Router  # noqa: E402
from ninja.errors import HttpError  # noqa: E402

# ── Die Anwendung (im Projekt: accounts/auth.py und config/api.py) ──────────


def session_auth(request):
    """Login nötig. Demo-Ersatz für die echte Sitzung: der Nutzer kommt aus einem Header."""
    return request.headers.get("X-Demo-User") or None  # None → django-ninja antwortet 401


def require_csrf(request):
    """Kein Login, aber nur mit CSRF-Schutz (Login, Registrierung). Hier vereinfacht."""
    return "anonymous"


class require_role:
    """Login UND Rolle. Als Klasse, damit der Test per isinstance erkennt, dass es dieser Guard ist."""

    def __init__(self, role):
        self.role = role

    def __call__(self, request):
        user = session_auth(request)
        if user is None:
            return None  # 401
        if request.headers.get("X-Demo-Role") != self.role:
            raise HttpError(403, "forbidden")
        return user


api = NinjaAPI(auth=session_auth, urls_namespace="main")  # Standard für alles: Login

accounts = Router()
items = Router()
admin = Router(auth=require_role("admin"))


@api.get("/health", auth=None)
def health(request):
    return {"ok": True}


@accounts.post("/login", auth=require_csrf)
def login(request):
    return {"ok": True}


@items.get("/")
def list_items(request):
    return []


@items.get("/{item_id}")
def get_item(request, item_id: int):
    return {"id": item_id}


@admin.delete("/items/{item_id}")
def delete_item(request, item_id: int):
    return {"deleted": item_id}


api.add_router("/accounts", accounts)
api.add_router("/items", items)
api.add_router("/admin", admin)

urlpatterns = [path("api/v1/", api.urls)]

# ── Der Strukturtest ────────────────────────────────────────────────────────

# (Methode, Pfad) → (Art, Grund). Art: "open" = auth=None, "csrf" = auth=require_csrf.
OPEN_ROUTES = {
    ("GET", "/api/v1/health"): ("open", "Monitoring muss ohne Login funktionieren."),
    ("POST", "/api/v1/accounts/login"): ("csrf", "Mit dem Login beginnt die Sitzung erst."),
}


def operations(ninja_api, base="/api/v1/"):
    """Alle registrierten Operationen als (Methode, voller Pfad, Auth-Callbacks)."""
    for bound in ninja_api._get_bound_routers():
        prefix = bound.prefix.strip("/")
        for route, view in bound.path_operations.items():
            full = base + "/".join(part for part in (prefix, route.strip("/")) if part)
            for operation in view.operations:
                for method in operation.methods:
                    yield method, full, list(operation.auth_callbacks)


def kind(callbacks):
    if callbacks == []:
        return "open"
    if callbacks == [require_csrf]:
        return "csrf"
    if callbacks == [session_auth]:
        return "login"
    if len(callbacks) == 1 and isinstance(callbacks[0], require_role):
        return "role"
    return f"unexpected {callbacks!r}"


def audit(ninja_api, open_routes):
    """Liefert (Probleme, veraltete Listeneinträge). Beides muss leer sein."""
    problems, seen = [], set()
    for method, route, callbacks in operations(ninja_api):
        found = kind(callbacks)
        if found.startswith("unexpected"):
            problems.append(f"{method} {route}: {found}")
        elif found in ("open", "csrf"):
            seen.add((method, route))
            listed = open_routes.get((method, route))
            if listed is None:
                problems.append(f"{method} {route}: offen ({found}), steht aber nicht in OPEN_ROUTES")
            elif listed[0] != found:
                problems.append(f"{method} {route}: ist {found}, OPEN_ROUTES sagt {listed[0]}")
    stale = sorted(f"{method} {route}" for method, route in open_routes.keys() - seen)
    return problems, stale


def test_every_operation_has_an_allowed_auth():
    problems, stale = audit(api, OPEN_ROUTES)
    assert problems == [] and stale == [], (problems, f"veraltet in OPEN_ROUTES: {stale}")


def test_inventory_is_not_empty():
    # Schutz gegen den stillen Ausfall: findet die Schleife nichts, wären alle Tests oben grün.
    kinds = {}
    for method, route, callbacks in operations(api):
        kinds.setdefault(kind(callbacks), []).append(f"{method} {route}")
    assert set(kinds) == {"open", "csrf", "login", "role"}
    assert kinds["login"] == ["GET /api/v1/items", "GET /api/v1/items/{item_id}"]
    assert len(kinds["open"]) + len(kinds["csrf"]) == len(OPEN_ROUTES)


def test_role_routes_refuse_plain_users():
    routes = [(m, r) for m, r, callbacks in operations(api) if kind(callbacks) == "role"]
    assert routes, "ohne Rollen-Routen prüft dieser Test nichts"
    for method, route in routes:
        url = re.sub(r"\{[^}]+\}", "1", route)  # Platzhalter durch einen Beispielwert ersetzen
        assert Client().generic(method, url).status_code == 401, f"{method} {route} ohne Login"
        as_user = Client().generic(method, url, headers={"X-Demo-User": "plain"})
        assert as_user.status_code == 403, f"{method} {route} als normaler Nutzer"
        as_admin = Client().generic(method, url, headers={"X-Demo-User": "boss", "X-Demo-Role": "admin"})
        assert as_admin.status_code == 200


# ── Gegenprobe: der Test schlägt wirklich an ────────────────────────────────


def test_audit_reports_new_open_route_wrong_kind_unknown_guard_and_stale_entry():
    other = NinjaAPI(auth=session_auth, urls_namespace="other")

    @other.get("/export", auth=None)  # neu und offen, nicht eingetragen
    def export(request):
        return []

    @other.post("/accounts/login", auth=None)  # eingetragen als "csrf", ist aber ganz offen
    def open_login(request):
        return {}

    @other.get("/reports", auth=lambda request: True)  # selbstgebauter Guard, den der Test nicht kennt
    def reports(request):
        return []

    problems, stale = audit(other, OPEN_ROUTES)
    assert len(problems) == 3
    assert problems[0] == "GET /api/v1/export: offen (open), steht aber nicht in OPEN_ROUTES"
    assert problems[1] == "POST /api/v1/accounts/login: ist open, OPEN_ROUTES sagt csrf"
    assert problems[2].startswith("GET /api/v1/reports: unexpected")
    assert stale == ["GET /api/v1/health"]

"""
Konfiguration beim Start validieren und laut scheitern
(Variante Django: Pydantic-Modell, Module als Apps mit is_core und requires)

Wozu:      Eine Codebasis, mehrere Mandanten: `tenants/<slug>/tenant.json` nennt Marke, öffentliche URL,
           aktive Module und überschreibt einzelne Zahlen (Limits, Preise, Fristen). Alles, was die Datei
           nicht nennt, hat einen Default im Modell. Ist die Datei falsch, startet der Prozess nicht und
           sagt in einem Satz, was fehlt, statt mit einem Traceback aus der Tiefe.
Ablauf:    1. Pydantic-Modelle mit Defaults für jede Zahl; `extra="forbid"` gegen Tippfehler in Schlüsseln.
           2. Jede App erklärt selbst, ob sie Kern ist (`is_core`) und welche Module sie braucht (`requires`).
           3. Ein model_validator prüft die Modul-Liste dagegen: unbekannt, Kern-App genannt, Abhängigkeit fehlt.
           4. load_tenant(): TENANT aus der Umgebung, Datei lesen, Slug mit Ordner vergleichen, validieren,
              außerhalb von DEBUG https verlangen. Jeder Fehler endet in sys.exit("klare Meldung").
           5. Nur Router aktiver Module werden gemountet; nur ausgewählte Felder gehen an das Frontend.
Herkunft:  eigenes Projekt (privat): backend/config/tenant.py, backend/*/apps.py, backend/config/api.py (_ROUTERS,
           _build_api), docs/tenant-config.md, backend/tests/test_tenant.py, backend/tests/test_apps.py
Braucht:   pydantic 2. Im Original Django + django-ninja; hier steht eine kleine Tabelle für die AppConfigs,
           damit die Datei ohne Django-Projekt läuft (siehe Kommentar bei APPS).
Starten:   pip install pydantic && python konfigdatei-beim-start-validieren.django.py
Geprüft:   ja, am 2026-11-15 mit python3 konfigdatei-beim-start-validieren.django.py (Python 3.13, pydantic 2.13)
"""

from __future__ import annotations

import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError, field_validator, model_validator


# ------------------------------------------------------------------------------- Apps und ihre Abhängigkeiten
@dataclass(frozen=True)
class AppInfo:
    is_core: bool
    requires: tuple[str, ...] = ()


# In Django steht das an jeder App selbst, damit ein neues Modul nur seine eigene Datei anfasst:
#
#     class ShopConfig(AppConfig):
#         name = "shop"
#         is_core = False
#         requires = ["coins"]
#
# und wird so eingesammelt:
#     {c.name: c for c in apps.get_app_configs() if getattr(c, "is_core", None) is not None}
# (`is not None`, weil fremde Apps wie django.contrib.auth das Attribut gar nicht haben.)
APPS: dict[str, AppInfo] = {
    "accounts": AppInfo(is_core=True),
    "profiles": AppInfo(is_core=True),
    "chat": AppInfo(is_core=False),
    "coins": AppInfo(is_core=False),
    "shop": AppInfo(is_core=False, requires=("coins",)),
    "gifts": AppInfo(is_core=False, requires=("coins", "chat")),
}
CORE = frozenset(n for n, a in APPS.items() if a.is_core)
OPTIONAL = frozenset(n for n, a in APPS.items() if not a.is_core)


# ------------------------------------------------------------------------------- Modelle
class Strict(BaseModel):
    # Ohne extra="forbid" ignoriert pydantic unbekannte Schlüssel: "swipes_per_dya": 5 hätte keine
    # Wirkung und niemand merkt es. (Im Original fehlte das.)
    model_config = ConfigDict(extra="forbid")


class Brand(Strict):
    name: str = "Example"
    logo: str = "logo.svg"

    @field_validator("logo")
    @classmethod
    def _filename_only(cls, v: str) -> str:
        if "/" in v or "\\" in v or v.startswith("."):
            raise ValueError("must be a filename, not a path")  # wird später an den Mandanten-Ordner gehängt
        return v


class Limits(Strict):
    swipes_per_day: int = 50
    login_per_account_per_min: int = 5


class Coins(Strict):
    start: int = 100
    comment_reward: int = 5


class Settings(Strict):
    # Jede Zahl hat hier ihren Default. Eine tenant.json mit nur {"slug": "..."} ist gültig; der Code
    # liest überall tenant().settings.limits.swipes_per_day und nie eine nackte Konstante.
    limits: Limits = Limits()
    coins: Coins = Coins()


class TenantConfig(Strict):
    slug: str
    public_url: str = "http://localhost:8000"  # Basis für Links in Mails
    brand: Brand = Brand()
    theme: Literal["light", "dark"] = "dark"
    modules: list[str] = []
    settings: Settings = Settings()

    @field_validator("slug")
    @classmethod
    def _slug(cls, v: str) -> str:
        if not re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?", v):
            raise ValueError("slug must be lowercase alphanumeric with hyphens only")
        return v

    @field_validator("public_url")
    @classmethod
    def _no_trailing_slash(cls, v: str) -> str:
        return v.rstrip("/")  # sonst entstehen Links mit "//"

    @model_validator(mode="after")
    def _modules(self) -> TenantConfig:
        errors: list[str] = []
        enabled = set(self.modules)
        for name in self.modules:
            if name in CORE:
                errors.append(f"'{name}' is a core app and must not be listed in modules")
            elif name not in OPTIONAL:
                errors.append(f"'{name}' is not a known module")
            else:
                errors += [f"{name} requires {dep}" for dep in APPS[name].requires if dep not in enabled and dep not in CORE]
        if errors:
            raise ValueError("; ".join(errors))  # alle auf einmal
        return self


# ------------------------------------------------------------------------------- Laden
def load_tenant(debug: bool) -> TenantConfig:
    """sys.exit(text) schreibt den Text nach stderr und endet mit Code 1: eine lesbare Zeile im
    Container-Log statt 40 Zeilen Traceback, in denen der Grund am Ende steht."""
    slug = os.environ.get("TENANT")
    if not slug:
        sys.exit("Missing required environment variable: TENANT")
    path = Path(os.environ.get("TENANT_DIR", "/tenants")) / slug / "tenant.json"
    if not path.is_file():
        sys.exit(f"Tenant config not found: {path}")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        sys.exit(f"Invalid JSON in {path}: {exc}")
    # Ordnername und Slug müssen übereinstimmen: Ein kopierter Ordner mit altem Slug würde sonst
    # unter falscher Identität laufen (Cache-Präfixe, Mail-Absender).
    if not isinstance(raw, dict) or raw.get("slug") != slug:
        sys.exit(f"slug in {path} is {raw.get('slug')!r}, expected {slug!r}" if isinstance(raw, dict) else f"{path} must contain a JSON object")
    try:
        cfg = TenantConfig.model_validate(raw)
    except ValidationError as exc:
        lines = [f"  - {'.'.join(str(p) for p in e['loc']) or 'config'}: {e['msg']}" for e in exc.errors()]
        sys.exit(f"Tenant config errors in {path}:\n" + "\n".join(lines))
    # Umgebungsabhängige Regel, deshalb hier und nicht im Modell: Links in Mails dürfen online nie http sein.
    if not debug and not cfg.public_url.startswith("https://"):
        sys.exit(f"public_url in {path} must start with https:// when DEBUG is off")
    return cfg


_loaded: TenantConfig | None = None


def tenant() -> TenantConfig:
    """Einmal pro Prozess. Der erste Aufruf gehört in den Start (settings.py / AppConfig.ready), damit
    ein Fehler den Start abbricht und nicht erst der erste Request."""
    global _loaded
    if _loaded is None:
        _loaded = load_tenant(debug=os.environ.get("DEBUG") == "1")
    return _loaded


def module_enabled(name: str) -> bool:
    return name in CORE or name in tenant().modules


def mounted_routers() -> list[str]:
    """Im Original: for name, mod_path, is_core in _ROUTERS: if is_core or module_enabled(name):
    api.add_router(f"/{name}/", import_module(mod_path).router). Ein abgeschaltetes Modul hat keine Routen."""
    return [name for name in APPS if module_enabled(name)]


def public_tenant() -> dict:
    """Für das Frontend eine ausdrückliche Auswahl, kein model_dump(): Neue Felder sind damit
    erst einmal NICHT öffentlich."""
    cfg = tenant()
    return {
        "slug": cfg.slug, "brand": cfg.brand.model_dump(), "theme": cfg.theme, "modules": sorted(cfg.modules),
        "settings": {"limits": {"swipes_per_day": cfg.settings.limits.swipes_per_day}},
    }


# ------------------------------------------------------------------------------------------- Demo
if __name__ == "__main__":
    import contextlib
    import io
    import tempfile

    def start(raw, slug="acme", debug=True) -> tuple[TenantConfig | None, str]:
        """Schreibt die Datei und lädt wie beim Prozessstart. Liefert (config, '') oder (None, Exit-Meldung)."""
        (Path(os.environ["TENANT_DIR"]) / slug).mkdir(exist_ok=True)
        (Path(os.environ["TENANT_DIR"]) / slug / "tenant.json").write_text(raw if isinstance(raw, str) else json.dumps(raw))
        os.environ["TENANT"] = slug
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                return load_tenant(debug), ""
        except SystemExit as exc:
            return None, str(exc.code)

    with tempfile.TemporaryDirectory() as tmp:
        os.environ["TENANT_DIR"] = tmp

        cfg, _ = start({"slug": "acme"})  # Minimaldatei: alles andere sind Defaults
        assert cfg.settings.limits.swipes_per_day == 50 and cfg.modules == [] and cfg.theme == "dark"

        cfg, _ = start({"slug": "acme", "public_url": "https://acme.example.com/", "modules": ["coins", "shop"],
                        "settings": {"limits": {"swipes_per_day": 10}}}, debug=False)
        assert cfg.public_url == "https://acme.example.com"
        assert cfg.settings.limits.swipes_per_day == 10 and cfg.settings.limits.login_per_account_per_min == 5

        _loaded = cfg
        assert mounted_routers() == ["accounts", "profiles", "coins", "shop"]  # chat und gifts fehlen
        assert public_tenant()["settings"] == {"limits": {"swipes_per_day": 10}}  # coins-Zahlen bleiben intern

        _, msg = start({"slug": "acme", "modules": ["shop", "gifts", "accounts", "blog"]})
        for part in ("shop requires coins", "gifts requires coins", "gifts requires chat",
                     "'accounts' is a core app", "'blog' is not a known module"):
            assert part in msg, msg

        _, msg = start({"slug": "acme", "settings": {"limits": {"swipes_per_dya": 5}}, "brand": {"logo": "../x.svg"}})
        assert "settings.limits.swipes_per_dya: Extra inputs are not permitted" in msg and "brand.logo" in msg

        assert "is 'other', expected 'acme'" in start({"slug": "other"})[1]
        assert "Invalid JSON" in start("{ kaputt")[1]
        assert "must contain a JSON object" in start("[]")[1]
        assert "must start with https://" in start({"slug": "acme"}, debug=False)[1]  # Default-URL ist http

        os.environ["TENANT"] = "missing"
        try:
            load_tenant(debug=True)
        except SystemExit as exc:
            assert "Tenant config not found" in str(exc.code)
        del os.environ["TENANT"]
        try:
            load_tenant(debug=True)
        except SystemExit as exc:
            assert "TENANT" in str(exc.code)
    print("ok: Defaults im Modell, Modul-Abhängigkeiten, klare Exit-Meldungen, öffentliche Auswahl")

"""
Live verstellbare Werte dauerhaft speichern: Defaults im Code, JSON in XDG-Konfig, Werte einzeln prüfen

Wozu:      Ein Programm hat Stellwerte (Größe, Farbe, Tempo), die man im Betrieb verstellt und die den
           Neustart überleben sollen. Die Werkseinstellung steht als Konstanten im Code; was der Nutzer
           verstellt hat, liegt in einer kleinen JSON-Datei und hat Vorrang. Die Datei kann von Hand
           bearbeitet, veraltet oder kaputt sein: Sie darf das Programm nie am Starten hindern.
Ablauf:    1. CONFIG-Block: Konstanten oben in der Datei (Werkseinstellung).
           2. SPANS/CYCLES beschreiben pro Wert den gültigen Bereich bzw. die erlaubten Namen.
           3. Config.__init__ nimmt die Konstanten und überlagert sie mit der Datei
              `$XDG_CONFIG_HOME/<app>/settings.json` (sonst `~/.config/<app>/settings.json`).
           4. Beim Laden geht JEDER Wert einzeln durch sanitize(): Zahlen in den Bereich ziehen,
              Unbrauchbares (None) überspringen. Ein kaputter Wert kostet nur diesen einen Wert.
           5. Speichern: Temp-Datei schreiben, dann umbenennen (atomar).
           6. Datei löschen = zurück auf die Werkseinstellung.
Herkunft:  eigenes Projekt (privat): tools/eigenes Projekt (privat)/oskalizer.py (Config), tools/eigenes Projekt (privat)/devpanel.py (sanitize, Panel)
Braucht:   nichts (Standardbibliothek, Python 3.10+)
Starten:   python python-einstellungen-mit-sanitize.py
Geprüft:   ja, am 2026-11-15 mit python3 python-einstellungen-mit-sanitize.py (Python 3.13)
"""

import json
import math
import os
import sys
from pathlib import Path

# --- CONFIG (Werkseinstellung) ---------------------------------------------
STYLE = "soft"
COUNT = 12       # Teilchen pro Eingabe
SIZE = 1.0       # Größenfaktor
LIFE = 2.5       # Sekunden
# --- Ende CONFIG -----------------------------------------------------------

APP_NAME = "demo-app"

# Zahlen: (kleinster, größter, Schrittweite im Panel). Der Typ der Untergrenze legt fest, ob int oder float.
SPANS = {
    "count": (1, 60, 1),
    "size": (0.3, 3.0, 0.1),
    "life": (0.5, 8.0, 0.25),
}
# Auswahlwerte: nur diese Namen sind gültig.
CYCLES = {
    "style": ("soft", "sharp", "glow"),
}


def settings_path() -> Path:
    """Als Funktion, nicht als Modulkonstante: So wirkt eine geänderte Umgebung (Tests) sofort.
    XDG_CONFIG_HOME beachten; `or` statt Default-Argument, weil die Variable auch leer gesetzt sein kann."""
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / APP_NAME / "settings.json"


def sanitize(attr: str, value):
    """Wert auf den gültigen Bereich ziehen. None = unbrauchbar, ignorieren.
    Dieselbe Funktion für das Laden der Datei UND für die Live-Bedienung, damit beide gleich urteilen."""
    span = SPANS.get(attr)
    if span is None:
        return value if value in CYCLES.get(attr, ()) else None
    low, high, _step = span
    if isinstance(value, bool):  # bool ist in Python ein int: True würde sonst zu 1
        return None
    try:
        value = int(value) if isinstance(low, int) else float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(value):  # NaN übersteht min/max unbemerkt (fehlte im Original)
        return None
    return min(high, max(low, value))  # klemmen statt verwerfen: 9999 wird zum Maximum


class Config:
    """Die verstellbaren Werte. Vorrang: Datei vor CONFIG-Block."""

    # Nur diese Namen werden gelesen und geschrieben. Unbekannte Schlüssel in der Datei (aus einer
    # älteren oder neueren Version) werden ignoriert, statt als Attribut im Objekt zu landen.
    TUNABLE = ("style", "count", "size", "life")

    def __init__(self):
        self.style = STYLE
        self.count = COUNT
        self.size = SIZE
        self.life = LIFE
        self.load()

    def load(self) -> None:
        path = settings_path()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return  # Normalfall beim ersten Start, keine Meldung
        except (OSError, ValueError) as exc:  # nicht lesbar oder kein JSON (JSONDecodeError ist ein ValueError)
            print(f"Gespeicherte Einstellungen unlesbar, nehme die Werkseinstellung: {exc}", file=sys.stderr)
            return
        if not isinstance(data, dict):
            return
        for attr in self.TUNABLE:
            if attr in data:
                value = sanitize(attr, data[attr])
                if value is not None:  # Müll einzeln überspringen, den Rest trotzdem nehmen
                    setattr(self, attr, value)

    def save(self) -> bool:
        path = settings_path()
        data = {attr: getattr(self, attr) for attr in self.TUNABLE}
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temp = path.with_suffix(".tmp")  # im selben Ordner, sonst ist replace nicht atomar
            temp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            temp.replace(path)  # Absturz mittendrin hinterlässt die alte Datei, nie eine halbe
        except OSError as exc:
            # Speichern ist Komfort: Scheitert es (Platte voll, nur lesbar), läuft das Programm weiter.
            print(f"Einstellungen nicht speicherbar: {exc}", file=sys.stderr)
            return False
        return True

    def adjust(self, attr: str, steps: int) -> None:
        """Live-Bedienung (Pfeiltasten im Panel): Zahl um Schritte ändern bzw. Auswahl weiterschalten."""
        if attr in SPANS:
            step = SPANS[attr][2]
            value = sanitize(attr, round(getattr(self, attr) + steps * step, 6))  # round gegen 0.30000000000000004
        else:
            names = CYCLES[attr]
            value = names[(names.index(getattr(self, attr)) + steps) % len(names)]
        if value is not None:
            setattr(self, attr, value)

    def as_config_block(self) -> str:
        """Aktuelle Werte so ausgeben, dass man sie in den CONFIG-Block oben kopieren kann:
        So wird aus einer ausprobierten Einstellung die neue Werkseinstellung."""
        return "\n".join(f"{attr.upper():<6} = {getattr(self, attr)!r}" for attr in self.TUNABLE)


# ------------------------------------------------------------------------------------------- Demo
if __name__ == "__main__":
    import contextlib
    import io
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        os.environ["XDG_CONFIG_HOME"] = tmp
        path = settings_path()
        assert path == Path(tmp) / APP_NAME / "settings.json"

        cfg = Config()  # keine Datei: Werkseinstellung
        assert (cfg.style, cfg.count, cfg.size, cfg.life) == ("soft", 12, 1.0, 2.5)

        cfg.adjust("count", +3)
        cfg.adjust("size", +2)
        cfg.adjust("style", -1)  # rückwärts über den Rand → letzter Name
        cfg.adjust("life", -100)  # weit unter das Minimum → geklemmt
        assert (cfg.style, cfg.count, cfg.size, cfg.life) == ("glow", 15, 1.2, 0.5)
        assert cfg.save()
        assert [p.name for p in path.parent.iterdir()] == ["settings.json"]  # keine .tmp übrig

        assert vars(Config()) == vars(cfg)  # überlebt den "Neustart"
        assert "COUNT  = 15" in cfg.as_config_block() and "STYLE  = 'glow'" in cfg.as_config_block()

        # Von Hand verhunzte Datei: jeder Wert wird einzeln beurteilt.
        path.write_text(json.dumps({
            "style": "neon",        # unbekannter Name → Werkseinstellung bleibt
            "count": 9999,          # zu groß → Maximum
            "size": "1.5",          # Zahl als Text → wird gelesen
            "life": True,           # bool ist keine Zahl → übersprungen
            "max_blobs": 10**9,     # nicht in TUNABLE → ignoriert
        }))
        mixed = Config()
        assert (mixed.style, mixed.count, mixed.size, mixed.life) == ("soft", 60, 1.5, 2.5)
        assert not hasattr(mixed, "max_blobs")
        assert sanitize("size", float("nan")) is None and sanitize("count", None) is None

        for broken in ("{ kein json", "[1, 2, 3]"):
            path.write_text(broken)
            with contextlib.redirect_stderr(io.StringIO()) as err:
                fallback = Config()
            assert fallback.count == COUNT
        assert "unlesbar" not in err.getvalue()  # die Liste ist gültiges JSON, nur die falsche Form

        path.unlink()  # Datei löschen = zurück auf die Werkseinstellung
        assert Config().style == STYLE
    print("ok: Defaults, Überlagerung aus der Datei, Müll einzeln übersprungen, atomar gespeichert")

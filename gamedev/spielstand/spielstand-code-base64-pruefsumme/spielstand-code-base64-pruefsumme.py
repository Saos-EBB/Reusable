"""
Spielstand als kopierbarer Code: kompaktes JSON, Base64, Prüfsumme, Versionsfeld

Wozu:      Ein Spiel ohne Server soll den Stand als Text mitgeben können (kopieren, verschicken, abtippen).
           Die Prüfsumme fängt Tippfehler und abgeschnittene Codes ab, das Versionsfeld Codes aus einem anderen Format.
           Ausdrücklich KEIN Schutz gegen Schummeln: jeder kann den Code dekodieren.
Ablauf:    Export: 1. Stand mit kurzen Feldnamen als JSON ohne Leerzeichen schreiben (Version als Feld "v").
                   2. JSON -> UTF-8-Bytes -> Base64.
                   3. Prüfsumme über den Base64-Text als 4 Hex-Zeichen anhängen.
           Import: 1. Leerraum entfernen. 2. Prüfsumme abtrennen und vergleichen. 3. Base64 -> JSON, Version prüfen.
                   4. Erst prüfen (check_code), dann Rückfrage, dann ersetzen. 5. Daten wie einen geladenen Stand säubern.
Herkunft:  AoeGrinder: src/ui/saveCode.ts, src/ui/confirm.ts (TypeScript; hier nach Python übertragen)
Braucht:   nichts (Standardbibliothek). Geprüft mit Python 3.13.
Starten:   python3 spielstand-code-base64-pruefsumme.py
Geprüft:   ja, am 2026-11-16 mit python3 spielstand-code-base64-pruefsumme.py (Demo mit Assertions)
"""

import base64
import binascii
import json
from collections.abc import Callable
from dataclasses import dataclass, field

VERSION = 1
CHECK_LEN = 4


@dataclass
class Item:
    kind: str
    rarity: int


@dataclass
class Save:
    dust: int = 0
    unlocked: list[str] = field(default_factory=list)
    items: list[Item] = field(default_factory=list)
    name: str = ""


class CodeError(ValueError):
    """Der Code ist nicht lesbar; die Meldung ist für den Spieler gedacht."""


def checksum(text: str) -> str:
    # Polynom-Hash modulo 65521 (größte Primzahl unter 2^16) = genau 4 Hex-Zeichen.
    # Über den Base64-Text gerechnet, damit man prüfen kann, bevor irgendetwas dekodiert wird.
    # Dieselbe Rechnung wie in der TypeScript-Fassung: Codes sind zwischen beiden austauschbar.
    h = 7
    for ch in text:
        h = (h * 31 + ord(ch)) % 65521
    return f"{h:0{CHECK_LEN}x}"


def export_code(save: Save) -> str:
    data = {"v": VERSION, "d": save.dust, "u": save.unlocked,
            "i": [[it.kind, it.rarity] for it in save.items], "n": save.name}
    # separators ohne Leerzeichen: json.dumps schreibt sonst ", " und ": " und der Code wird unnötig lang.
    # ensure_ascii=False: Umlaute als UTF-8 statt ö (kürzer; Base64 verträgt beliebige Bytes).
    raw = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    b64 = base64.b64encode(raw).decode("ascii")
    return b64 + checksum(b64)


def check_code(code: str) -> Save:
    """Prüft und liest den Code, verändert nichts. Wirft CodeError mit einer Meldung für den Spieler."""
    s = "".join(code.split())                      # jeder Leerraum weg, auch Zeilenumbrüche mitten im Code
    if len(s) <= CHECK_LEN:
        raise CodeError("Code zu kurz")
    b64, check = s[:-CHECK_LEN], s[-CHECK_LEN:].lower()
    if checksum(b64) != check:
        raise CodeError("Prüfsumme stimmt nicht (Tippfehler oder unvollständig kopiert)")
    try:
        # validate=True: ohne das überspringt b64decode fremde Zeichen stillschweigend.
        data = json.loads(base64.b64decode(b64, validate=True).decode("utf-8"))
    except (binascii.Error, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise CodeError("Code ist beschädigt") from exc
    version = data.get("v") if isinstance(data, dict) else None
    if version != VERSION:
        raise CodeError(f"Code hat Version {version if version is not None else '?'}, erwartet {VERSION}")
    return _sanitize(data)


def _count(value: object) -> int:
    # bool ist in Python eine Unterklasse von int: True würde sonst als 1 durchgehen.
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value or value in (float("inf"), float("-inf")):
        return 0
    return max(0, int(value))


def _sanitize(data: dict) -> Save:
    # Daten von außen: jedes Feld prüfen. Im echten Spiel ist das dieselbe Säuberung wie beim Laden aus dem Speicher.
    items = []
    for raw in data.get("i") if isinstance(data.get("i"), list) else []:
        # Zwei Formate: neu als Liste [kind, rarity], älter als Objekt {"k", "r"}. Alte Codes bleiben so gültig.
        kind, rarity = (raw + [None, None])[:2] if isinstance(raw, list) else (raw.get("k"), raw.get("r")) if isinstance(raw, dict) else (None, None)
        if isinstance(kind, str):
            items.append(Item(kind, _count(rarity)))
    unlocked = data.get("u")
    name = data.get("n")
    return Save(dust=_count(data.get("d")),
                unlocked=[x for x in unlocked if isinstance(x, str)] if isinstance(unlocked, list) else [],
                items=items,
                name=name if isinstance(name, str) else "")


def import_code(code: str, current: Save, confirm: Callable[[], bool]) -> bool:
    """Ersetzt `current` nur nach Rückfrage. True = ersetzt. Ungültiger Code wirft CodeError, bevor gefragt wird."""
    loaded = check_code(code)
    if not confirm():
        return False
    current.__dict__.update(loaded.__dict__)        # dasselbe Objekt behalten: andere Stellen halten Verweise darauf
    return True


if __name__ == "__main__":
    save = Save(dust=1234, unlocked=["frost", "fire"], items=[Item("staff", 3)], name="Jörg ❄ €")
    code = export_code(save)
    assert check_code(code) == save

    # Derselbe Stand aus der TypeScript-Fassung ergibt denselben Code: die Formate sind austauschbar.
    assert code == ("eyJ2IjoxLCJkIjoxMjM0LCJ1IjpbImZyb3N0IiwiZmlyZSJdLCJpIjpbWyJzdGFmZiIsM11dLCJuIjoiSsO2cmcg4p2EIOKCrCJ9"
                    "96c7"), code
    assert checksum("SGVsbG8=") == "ac4f"

    # Leerraum und Großschreibung der Prüfsumme stören nicht.
    assert check_code(code[:20] + "\n  " + code[20:-4] + " " + code[-4:].upper()) == save

    def error_of(text: str) -> str:
        try:
            check_code(text)
        except CodeError as exc:
            return str(exc)
        raise AssertionError("kein Fehler")

    typo = code[:5] + ("B" if code[5] == "A" else "A") + code[6:]
    assert error_of(typo).startswith("Prüfsumme")
    assert error_of("ab") == "Code zu kurz"

    def with_check(payload: dict) -> str:
        b64 = base64.b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
        return b64 + checksum(b64)

    assert "Version 2" in error_of(with_check({"v": 2}))
    # Altes Format: Items als Objekte, Feld u fehlt.
    assert check_code(with_check({"v": 1, "d": 5, "i": [{"k": "wand", "r": 2}]})) == Save(5, [], [Item("wand", 2)], "")
    # Unsinnige Werte fallen auf Standard, statt das Spiel später abstürzen zu lassen.
    assert check_code(with_check({"v": 1, "d": -3, "u": "x", "i": [[1, 2], ["ok", True]]})) == Save(0, [], [Item("ok", 0)], "")

    current = Save(dust=1, name="alt")
    assert import_code(code, current, lambda: False) is False and current.name == "alt"
    assert import_code(code, current, lambda: True) is True and current == save

    print(f"demo ok: Code mit {len(code)} Zeichen, Prüfsumme {code[-4:]}")

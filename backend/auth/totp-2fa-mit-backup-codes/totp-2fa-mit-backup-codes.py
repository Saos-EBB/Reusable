"""
Zwei-Faktor-Login mit TOTP, Replay-Schutz und einmaligen Backup-Codes

Wozu:      Zweiter Faktor per Authenticator-App (TOTP, RFC 6238), ohne eigene Krypto. Drei Dinge machen aus
           "pyotp.verify()" eine brauchbare Lösung: ein Code gilt nur EINMAL (auch bei zwei gleichzeitigen
           Requests), das Gerät zählt erst nach dem ersten gültigen Code, und es gibt Backup-Codes für den
           Fall, dass das Handy weg ist.
Ablauf:    1. setup(): Secret erzeugen, als UNBESTÄTIGTES Gerät speichern, otpauth://-URI zurückgeben
              (das Frontend zeichnet daraus den QR-Code; der Server rendert kein Bild).
           2. confirm(code): erster gültiger Code bestätigt das Gerät und liefert 10 Backup-Codes,
              die nur dieses eine Mal im Klartext zu sehen sind. Gespeichert werden ihre HMACs.
           3. Login mit 2FA: check_code() sucht den Zeitschritt (±1), zu dem der Code passt, und verlangt,
              dass er NEUER ist als der zuletzt benutzte. Das Merken geschieht als bedingtes UPDATE.
           4. Ohne Handy: use_backup_code() prüft und entfernt den Code im selben UPDATE.
           5. Abschalten nur mit Passwort + Code, und für Rollen ab Moderator gar nicht.
Herkunft:  eigenes Projekt (privat): backend/accounts/totp.py, backend/accounts/migrations/0002_totpdevice.py,
           backend/accounts/auth.py (require_role verlangt bestätigtes Gerät), backend/tests/test_totp.py
Braucht:   Django 6.1, pyotp 2.11, psycopg 3, PostgreSQL 16 (ArrayField und array_remove; geprüft mit Python 3.13).
Starten:   createdb ref_totp_demo && DEMO_DB=ref_totp_demo python totp-2fa-mit-backup-codes.py
Geprüft:   ja, am 2026-11-15 mit dem Befehl oben gegen PostgreSQL 16 (Django 6.1.3, pyotp 2.11.2)

Nicht in dieser Datei, aber nötig:
- Versuche begrenzen (im Projekt 5 pro 5 Minuten und User, für Code und Backup-Code getrennt). Ein
  6-stelliger Code hat nur eine Million Möglichkeiten.
- Das Secret verschlüsselt speichern (im Projekt ein EncryptedTextField, siehe Eintrag
  feldverschluesselung-mit-such-hash). Hier steht es als Text, damit das Beispiel klein bleibt.
- Die Rollenprüfung muss für Moderator aufwärts ein bestätigtes Gerät verlangen, sonst ist die Pflicht nur Text.
"""

import hashlib
import hmac
import os
import secrets
import time
from datetime import UTC, datetime

import django
import pyotp
from django.conf import settings

settings.configure(
    DATABASES={"default": {"ENGINE": "django.db.backends.postgresql", "NAME": os.environ.get("DEMO_DB", "ref_totp_demo")}},
    INSTALLED_APPS=[],
    HMAC_KEY=b"demo-key-nur-fuer-dieses-beispiel",
    USE_TZ=True,
)
django.setup()

from django.contrib.postgres.fields import ArrayField  # noqa: E402
from django.db import connection, models  # noqa: E402
from django.db.models import F, Func, Value  # noqa: E402
from django.utils import timezone  # noqa: E402

TOLERANCE_STEPS = 1  # ±30 s: Uhr des Handys geht leicht falsch oder der Code wird knapp vor dem Wechsel getippt
BACKUP_CODES = 10
BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # ohne 0/o und 1/l/i: wird von Papier abgetippt
BACKUP_LENGTH = 10  # 31^10 ≈ 8·10^14 Möglichkeiten
STAFF_ROLES = ("moderator", "admin", "owner")

now = time.time  # Tests stellen die Uhr, indem sie diesen Namen ersetzen


class TotpError(Exception):
    pass


class TotpDevice(models.Model):
    user_id = models.BigIntegerField(primary_key=True)  # im Projekt OneToOneField auf den User
    secret = models.TextField()
    confirmed_at = models.DateTimeField(null=True)  # NULL = eingerichtet, aber noch nie ein Code geprüft
    backup_codes = ArrayField(models.TextField(), default=list)  # HMACs als Hex, nie Klartext
    last_used_step = models.BigIntegerField(null=True)  # Zeitschritt (Unixzeit // 30) des letzten akzeptierten Codes

    class Meta:
        app_label = "demo"
        db_table = "demo_totp_devices"


def _matching_step(secret: str, code: str) -> int | None:
    """Zeitschritt, dessen Code gleich `code` ist (innerhalb der Toleranz), sonst None.
    pyotp.verify(valid_window=1) sagt nur ja/nein; für den Replay-Schutz brauchen wir den Schritt."""
    otp = pyotp.TOTP(secret)  # Standard: 30 s, 6 Ziffern, SHA1 – das, was alle Apps können
    t = now()
    for offset in range(-TOLERANCE_STEPS, TOLERANCE_STEPS + 1):
        at = t + offset * otp.interval
        if hmac.compare_digest(otp.at(at), str(code)):
            return otp.timecode(datetime.fromtimestamp(at, tz=UTC))
    return None


def check_code(device: TotpDevice, code: str) -> bool:
    """Gültig UND neuer als der zuletzt benutzte Schritt. Merkt sich den Schritt."""
    step = _matching_step(device.secret, code)
    if step is None or (device.last_used_step is not None and step <= device.last_used_step):
        return False
    # Bedingtes UPDATE statt device.save(): Zwei Requests mit demselben Code haben beide das Gerät
    # mit dem alten Stand geladen und kämen beide durch die Prüfung oben. Die DB lässt nur einen gewinnen:
    #   UPDATE … SET last_used_step = <step> WHERE user_id = … AND NOT (last_used_step >= <step>)
    # exclude() statt filter(lt): so zählt auch NULL (noch nie benutzt) als "älter".
    newer = TotpDevice.objects.filter(user_id=device.user_id).exclude(last_used_step__gte=step)
    if not newer.update(last_used_step=step):
        return False
    device.last_used_step = step
    return True


def _hash_backup(code: str) -> str:
    # HMAC mit Server-Schlüssel statt langsamem Passwort-Hash: die Codes sind zufällig und lang genug,
    # und ein fester Hash erlaubt die Suche im Array.
    return hmac.new(settings.HMAC_KEY, code.strip().lower().encode(), hashlib.sha256).hexdigest()


def new_backup_codes(device: TotpDevice) -> list[str]:
    """Frische Codes; die alten gelten ab sofort nicht mehr. Rückgabe ist die einzige Gelegenheit,
    sie im Klartext zu zeigen."""
    codes = ["".join(secrets.choice(BACKUP_ALPHABET) for _ in range(BACKUP_LENGTH)) for _ in range(BACKUP_CODES)]
    device.backup_codes = [_hash_backup(c) for c in codes]
    device.save(update_fields=["backup_codes"])
    return codes


def use_backup_code(user_id: int, code: str) -> bool:
    """Einmalig: dasselbe UPDATE prüft (WHERE backup_codes @> ARRAY[hash]) und entfernt (array_remove).
    Erst lesen, dann schreiben würde denselben Code in zwei gleichzeitigen Requests zweimal gelten lassen."""
    hashed = _hash_backup(code)
    return bool(
        TotpDevice.objects.filter(
            user_id=user_id, confirmed_at__isnull=False, backup_codes__contains=[hashed]
        ).update(backup_codes=Func(F("backup_codes"), Value(hashed), function="array_remove"))
    )


def confirmed_device(user_id: int) -> TotpDevice | None:
    return TotpDevice.objects.filter(user_id=user_id, confirmed_at__isnull=False).first()


def setup(user_id: int, account_name: str, issuer: str = "Example App") -> str:
    """Neues Secret, unbestätigt. Ein zweiter Aufruf vor der Bestätigung ersetzt es einfach
    (QR-Code nicht gescannt, Seite neu geladen). Ist 2FA schon aktiv, wird nichts überschrieben."""
    if confirmed_device(user_id) is not None:
        raise TotpError("totp_already_enabled")
    secret = pyotp.random_base32()
    TotpDevice.objects.update_or_create(
        user_id=user_id,
        defaults={"secret": secret, "confirmed_at": None, "backup_codes": [], "last_used_step": None},
    )
    return pyotp.TOTP(secret).provisioning_uri(name=account_name, issuer_name=issuer)


def confirm(user_id: int, code: str) -> list[str]:
    """Erst jetzt ist 2FA an. Ohne diesen Schritt sperrt sich aus, wer den QR-Code nie gescannt hat."""
    device = TotpDevice.objects.filter(user_id=user_id, confirmed_at__isnull=True).first()
    if device is None:
        raise TotpError("totp_not_set_up")
    if not check_code(device, code):
        raise TotpError("totp_invalid")
    device.confirmed_at = timezone.now()
    device.save(update_fields=["confirmed_at"])
    return new_backup_codes(device)


def second_factor_ok(user_id: int, code: str) -> bool:
    """Schritt zwei des Logins: TOTP-Code oder Backup-Code."""
    device = confirmed_device(user_id)
    if device is None:
        return False
    return check_code(device, code) or use_backup_code(user_id, code)


def disable(user_id: int, role: str, password_ok: bool, code: str) -> None:
    """Abschalten braucht Passwort UND Code (eine offene Sitzung allein reicht nicht).
    Für Team-Rollen ist 2FA Pflicht, dort gibt es kein Abschalten."""
    if role in STAFF_ROLES:
        raise TotpError("totp_required_for_role")
    device = confirmed_device(user_id)
    if device is None:
        raise TotpError("totp_not_set_up")
    if not password_ok:
        raise TotpError("invalid_credentials")
    if not check_code(device, code):
        raise TotpError("totp_invalid")
    device.delete()


# --- Demo ----------------------------------------------------------------------------------------------

if __name__ == "__main__":
    with connection.cursor() as cur:
        cur.execute("DROP TABLE IF EXISTS demo_totp_devices")
    with connection.schema_editor() as editor:
        editor.create_model(TotpDevice)

    clock = [1_800_000_000.0]
    now = lambda: clock[0]  # noqa: E731 – die Uhr des Moduls ersetzen

    def code_now(secret):  # das, was die App auf dem Handy anzeigt
        return pyotp.TOTP(secret).at(clock[0])

    def fails(fn, *args, reason):
        try:
            fn(*args)
        except TotpError as exc:
            return str(exc) == reason
        return False

    try:
        USER = 7
        uri = setup(USER, "anna@example.com")
        assert uri.startswith("otpauth://totp/") and "issuer=Example%20App" in uri
        secret = pyotp.parse_uri(uri).secret

        # Unbestätigt zählt nicht als zweiter Faktor.
        assert confirmed_device(USER) is None
        assert second_factor_ok(USER, code_now(secret)) is False
        assert fails(confirm, USER, "000000", reason="totp_invalid")

        # Bestätigen liefert 10 verschiedene Backup-Codes; in der DB stehen nur Hashes.
        backup = confirm(USER, code_now(secret))
        assert len(backup) == 10 == len(set(backup)) and all(len(c) == 10 for c in backup)
        stored = TotpDevice.objects.get(user_id=USER).backup_codes
        assert all(c not in stored for c in backup) and all(len(h) == 64 for h in stored)
        assert fails(setup, USER, "anna@example.com", reason="totp_already_enabled")

        # Replay: der Code vom Bestätigen gilt kein zweites Mal, obwohl er zeitlich noch passt.
        assert second_factor_ok(USER, code_now(secret)) is False
        clock[0] += 30
        fresh = code_now(secret)
        # Zwei gleichzeitige Requests: beide haben das Gerät mit dem alten Stand geladen.
        request_a, request_b = confirmed_device(USER), confirmed_device(USER)
        assert check_code(request_a, fresh) is True
        assert check_code(request_b, fresh) is False  # scheitert erst am bedingten UPDATE

        # Toleranz: ein Code aus dem vorigen Schritt geht noch, einer von vor zwei Schritten nicht.
        clock[0] += 60
        previous = pyotp.TOTP(secret).at(clock[0] - 30)
        too_old = pyotp.TOTP(secret).at(clock[0] - 90)
        assert check_code(confirmed_device(USER), too_old) is False
        assert check_code(confirmed_device(USER), previous) is True
        # Derselbe Schritt gilt danach nicht mehr, der aktuelle (neuere) schon.
        assert check_code(confirmed_device(USER), previous) is False
        assert check_code(confirmed_device(USER), code_now(secret)) is True

        # Backup-Code: Groß/Klein und Leerzeichen egal, genau einmal benutzbar.
        assert second_factor_ok(USER, f"  {backup[0].upper()} ") is True
        assert second_factor_ok(USER, backup[0]) is False
        assert len(TotpDevice.objects.get(user_id=USER).backup_codes) == 9
        assert use_backup_code(USER, "nicht-vorhanden") is False
        # Neue Codes machen die alten ungültig.
        renewed = new_backup_codes(confirmed_device(USER))
        assert use_backup_code(USER, backup[1]) is False and use_backup_code(USER, renewed[0]) is True

        # Abschalten: nicht für Team-Rollen, nicht ohne Passwort, sonst mit frischem Code.
        clock[0] += 30
        assert fails(disable, USER, "moderator", True, code_now(secret), reason="totp_required_for_role")
        assert fails(disable, USER, "user", False, code_now(secret), reason="invalid_credentials")
        disable(USER, "user", True, code_now(secret))
        assert confirmed_device(USER) is None

        print("ok: Einrichten, Bestätigen, Replay-Schutz, Toleranz, Backup-Codes, Abschalten")
    finally:
        with connection.cursor() as cur:
            cur.execute("DROP TABLE IF EXISTS demo_totp_devices")

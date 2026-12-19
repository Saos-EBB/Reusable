"""
Zustandslose Mail-Tokens mit eigener Laufzeit auf Basis von Djangos Token-Generator

Wozu:      Links in Mails ("Passwort zurücksetzen", "E-Mail bestätigen") brauchen ein Token, das nicht zu
           erraten ist, abläuft und nur einmal gilt. Dafür muss man weder eine Token-Tabelle anlegen noch
           eigene Krypto schreiben: Djangos PasswordResetTokenGenerator signiert einen Zeitstempel zusammen
           mit ein paar Feldern des Users. Ändert sich eines dieser Felder, ist das Token tot.
Ablauf:    1. Unterklasse je Token-Art mit eigenem `key_salt` (macht die Arten untereinander ungültig)
              und eigenem `max_age`.
           2. `_make_hash_value()` bestimmt, WODURCH ein Token ungültig wird: alles, was dort steht und
              sich bei der Benutzung ändert, macht es einmalig.
           3. `check_token()`: erst Djangos Prüfung (Signatur, globales Timeout), dann das eigene Alter aus
              dem Zeitstempel im Token.
           4. Link bauen mit uid + token, beim Aufruf User laden und check_token(user, token) fragen.
Herkunft:  eigenes Projekt (privat): backend/accounts/tokens.py
Braucht:   Django 6.1 (geprüft mit Python 3.13). Keine Datenbank.
Starten:   python zeitlich-begrenzte-tokens-ohne-tabelle.py
Geprüft:   ja, am 2026-11-15 mit `python zeitlich-begrenzte-tokens-ohne-tabelle.py` (Django 6.1.3)

Grenzen: Ein noch nicht benutztes Token lässt sich nicht einzeln widerrufen (nur indirekt, indem sich ein
Feld aus _make_hash_value ändert). SECRET_KEY wechseln macht alle offenen Tokens ungültig.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

import django
from django.conf import settings

settings.configure(
    SECRET_KEY="nur-fuer-die-demo",
    # Django selbst kennt nur dieses EINE Timeout für alle Token-Arten. Es muss mindestens so groß sein
    # wie die längste eigene Laufzeit, sonst schneidet es die langen Tokens vorher ab.
    PASSWORD_RESET_TIMEOUT=3 * 24 * 60 * 60,
)
django.setup()

from django.contrib.auth.tokens import PasswordResetTokenGenerator  # noqa: E402
from django.utils.http import base36_to_int  # noqa: E402


class _TimedTokens(PasswordResetTokenGenerator):
    max_age: int  # Sekunden

    def check_token(self, user, token):
        if not super().check_token(user, token):
            return False
        # Token-Format: "<zeitstempel base36>-<signatur>". Der Zeitstempel sind Sekunden seit 2001-01-01
        # (nicht Unixzeit), deshalb mit Djangos eigenen Helfern _num_seconds/_now vergleichen.
        # Er ist mitsigniert, lässt sich also nicht verjüngen. Das Format hat super() schon geprüft.
        timestamp = base36_to_int(token.split("-")[0])
        return self._num_seconds(self._now()) - timestamp <= self.max_age


class PasswordResetTokens(_TimedTokens):
    """Djangos Standard-Hashwert: pk + Passwort-Hash + last_login + Zeitstempel + E-Mail.
    → ungültig nach Passwortänderung (also nach der Benutzung) UND nach einem neuen Login."""

    # Eigenes Salt pro Art: ohne das wäre ein Token dieser Klasse auch bei jeder anderen Unterklasse mit
    # gleichem Hashwert gültig. Der Wert ist beliebig, er muss nur eindeutig sein und darf sich nie ändern.
    key_salt = "example.accounts.PasswordResetTokens"
    max_age = 60 * 60


class EmailVerificationTokens(_TimedTokens):
    """Einmalig über email_verified_at: nach dem Bestätigen ist das Feld gesetzt, der Hashwert ein anderer.
    Bewusst OHNE last_login: man loggt sich typischerweise ein, bevor man die Bestätigungsmail öffnet,
    und das darf den Link nicht entwerten."""

    key_salt = "example.accounts.EmailVerificationTokens"
    max_age = 3 * 24 * 60 * 60

    def _make_hash_value(self, user, timestamp):
        # Die E-Mail gehört hinein: ändert jemand die Adresse, gilt der Link zur alten nicht mehr.
        return f"{user.pk}{user.email}{user.email_verified_at}{timestamp}"


password_reset_tokens = PasswordResetTokens()
email_verification_tokens = EmailVerificationTokens()


# --- Demo ----------------------------------------------------------------------------------------------

if __name__ == "__main__":

    @dataclass
    class User:  # Ersatz für das User-Modell: der Generator liest nur diese Felder
        pk: int
        email: str
        password: str = "argon2$hash-alt"
        last_login: datetime | None = None
        email_verified_at: datetime | None = None

        def get_email_field_name(self):
            return "email"

    def later(generator, **delta):
        """Uhr des Generators verstellen (im Test: monkeypatch auf _now)."""
        moment = datetime.now() + timedelta(**delta)
        generator._now = lambda: moment

    def link(user, generator):
        # So sieht der Link in der Mail aus. Die uid sagt, WELCHER User; das Token beweist, dass der
        # Link von uns stammt. (Im Projekt eine öffentliche UUID statt der fortlaufenden ID.)
        return f"https://example.com/reset?uid={user.pk}&token={generator.make_token(user)}"

    anna, ben = User(1, "anna@example.com"), User(2, "ben@example.com")

    # Passwort-Reset: gültig für den User, für den es ausgestellt wurde, und nur für diese Art.
    reset = password_reset_tokens.make_token(anna)
    assert password_reset_tokens.check_token(anna, reset)
    assert not password_reset_tokens.check_token(ben, reset)
    assert not email_verification_tokens.check_token(anna, reset), "anderes key_salt, andere Art"
    assert not password_reset_tokens.check_token(anna, reset[:-1] + ("a" if reset[-1] != "a" else "b"))
    assert not password_reset_tokens.check_token(anna, "kein-token") and not password_reset_tokens.check_token(anna, "")

    # Eigene Laufzeit: nach 59 Minuten ja, nach 61 nicht mehr, obwohl Djangos globales Timeout 3 Tage erlaubt.
    later(password_reset_tokens, minutes=59)
    assert password_reset_tokens.check_token(anna, reset)
    later(password_reset_tokens, minutes=61)
    assert not password_reset_tokens.check_token(anna, reset)
    later(password_reset_tokens)

    # Einmalig: nach dem Setzen des neuen Passworts ist das Token verbraucht. Ein Login entwertet es auch.
    anna.password = "argon2$hash-neu"
    assert not password_reset_tokens.check_token(anna, reset)
    reset2 = password_reset_tokens.make_token(anna)
    anna.last_login = datetime.now()
    assert not password_reset_tokens.check_token(anna, reset2)

    # E-Mail-Bestätigung: übersteht Login und Passwortänderung, gilt 3 Tage, einmalig über email_verified_at.
    verify = email_verification_tokens.make_token(ben)
    ben.last_login, ben.password = datetime.now(), "argon2$anderes"
    assert email_verification_tokens.check_token(ben, verify)
    later(email_verification_tokens, days=2, hours=23)
    assert email_verification_tokens.check_token(ben, verify)
    later(email_verification_tokens, days=3, minutes=1)
    assert not email_verification_tokens.check_token(ben, verify)
    later(email_verification_tokens)
    ben.email_verified_at = datetime.now()  # das tut die Bestätigungs-Route
    assert not email_verification_tokens.check_token(ben, verify)
    # Adresse geändert → alter Link tot.
    carl = User(3, "carl@example.com")
    old_link_token = email_verification_tokens.make_token(carl)
    carl.email = "carl.new@example.com"
    assert not email_verification_tokens.check_token(carl, old_link_token)

    print("ok: zwei Token-Arten, eigene Laufzeiten, einmalig ohne Tabelle; Beispiel:", link(carl, email_verification_tokens))
